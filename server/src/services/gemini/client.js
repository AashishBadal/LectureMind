import { GoogleGenerativeAI } from '@google/generative-ai';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { handleGeminiError, GeminiServiceError } from './geminiErrors.js';

let genAIInstance = null;

/**
 * Initializes and returns the singleton Google Generative AI client
 * @returns {GoogleGenerativeAI}
 */
export const getGeminiClient = () => {
  if (!config.geminiApiKey || !config.geminiApiKey.trim()) {
    throw new GeminiServiceError(
      'Google Gemini API key is missing from server configuration.',
      'MISSING_API_KEY',
      503
    );
  }

  if (!genAIInstance) {
    genAIInstance = new GoogleGenerativeAI(config.geminiApiKey.trim());
  }

  return genAIInstance;
};

/**
 * Returns a configured Generative Model instance
 * @param {object} options
 * @param {string} [options.modelName]
 * @param {boolean} [options.jsonMode=true]
 * @param {string} [options.systemInstruction]
 * @param {number} [options.temperature=0.2]
 */
export const getGenerativeModel = ({
  modelName = config.geminiTextModel,
  jsonMode = true,
  systemInstruction = undefined,
  temperature = 0.2,
  maxOutputTokens = undefined,
  timeout = 600000 // 10 minutes default to support long audio files
} = {}) => {
  const client = getGeminiClient();

  const generationConfig = {
    temperature,
    ...(maxOutputTokens && { maxOutputTokens }),
    ...(jsonMode && { responseMimeType: 'application/json' })
  };

  return client.getGenerativeModel(
    {
      model: modelName,
      generationConfig,
      ...(systemInstruction && { systemInstruction })
    },
    {
      timeout
    }
  );
};

/**
 * Extracts a plain text prompt from Gemini content if the request is text-only.
 * Returns null if the content includes binary/file parts (e.g. audio transcription).
 * @param {string|Array} content
 * @returns {string|null}
 */
function extractTextPrompt(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const hasBinaryOrFile = content.some(
      (part) => part && typeof part === 'object' && (part.fileData || part.inlineData)
    );
    if (hasBinaryOrFile) return null;
    const text = content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n');
    return text || null;
  }
  return null;
}

/**
 * Calls OpenRouter Chat Completions API using the configured free model router
 * and returns a Gemini-compatible response object `{ response: { text() } }`.
 * @param {object} options
 * @returns {Promise<any>}
 */
async function callOpenRouter({
  promptText,
  systemInstruction,
  jsonMode = true,
  temperature = 0.2,
  timeout = 120000
}) {
  const apiKey = config.openRouterApiKey?.trim();
  if (!apiKey) {
    throw new Error('OPEN_ROUTER_API_KEY is not configured.');
  }

  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({ role: 'user', content: promptText });

  const model = config.openRouterModel || 'openrouter/free';

  const executeRequest = async (useJsonFormat) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeout || 120000, 120000));

    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': config.clientUrl || 'http://localhost:5173',
          'X-Title': 'LectureMind'
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: temperature ?? 0.2,
          ...(useJsonFormat && { response_format: { type: 'json_object' } })
        }),
        signal: controller.signal
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `OpenRouter HTTP ${res.status}`;
        const error = new Error(msg);
        error.status = res.status;
        throw error;
      }

      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new Error('OpenRouter returned an empty response.');
      }

      logger.info(`OpenRouter fallback succeeded using model: ${data?.model || model}`);
      return {
        response: {
          text: () => content
        },
        provider: 'openrouter',
        model: data?.model || model
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await executeRequest(jsonMode);
  } catch (err) {
    // Some free models reject response_format: { type: 'json_object' }; retry without it
    if (jsonMode && err?.status === 400) {
      logger.warn(`OpenRouter rejected json_object format (${err.message}). Retrying without response_format...`);
      return await executeRequest(false);
    }
    throw err;
  }
}

/**
 * Calls Groq Chat Completions API (OpenAI-compatible) using fast free-tier models
 * and returns a Gemini-compatible response object `{ response: { text() } }`.
 */
async function callGroq({
  promptText,
  systemInstruction,
  jsonMode = true,
  temperature = 0.2,
  maxOutputTokens = undefined,
  timeout = 60000
}) {
  const apiKey = config.groqApiKey?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({ role: 'user', content: promptText });

  const candidateModels = [
    config.groqTextModel || 'openai/gpt-oss-120b',
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b'
  ];
  const uniqueModels = [...new Set(candidateModels)];

  let lastErr = null;
  for (const model of uniqueModels) {
    const executeRequest = async (useJsonFormat) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(timeout || 60000, 60000));

      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: temperature ?? 0.2,
            ...(model.includes('gpt-oss') && { reasoning_effort: 'low' }),
            ...(model.includes('qwen')
              ? { max_tokens: Math.min(maxOutputTokens || 950, 950) }
              : maxOutputTokens
              ? { max_tokens: Math.max(maxOutputTokens, 4096) }
              : {}),
            ...(useJsonFormat && { response_format: { type: 'json_object' } })
          }),
          signal: controller.signal
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data?.error?.message || `Groq HTTP ${res.status}`;
          const error = new Error(msg);
          error.status = res.status;
          throw error;
        }

        const content = data?.choices?.[0]?.message?.content;
        if (!content || typeof content !== 'string') {
          throw new Error('Groq returned an empty response.');
        }

        logger.info(`Groq LLM succeeded using model: ${data?.model || model}`);
        return {
          response: {
            text: () => content
          },
          provider: 'groq',
          model: data?.model || model
        };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      return await executeRequest(jsonMode);
    } catch (err) {
      if (jsonMode && err?.status === 400) {
        try {
          return await executeRequest(false);
        } catch (retryErr) {
          lastErr = retryErr;
        }
      } else {
        lastErr = err;
      }
      logger.warn(`Groq model ${model} failed (${lastErr.message}). Trying next Groq model...`);
    }
  }

  throw lastErr || new Error('All Groq LLM models failed.');
}

let bedrockRuntimeClient = null;
let bedrockRuntimeRegion = null;

function getBedrockClient() {
  const region = config.bedrockRegion || 'ap-southeast-2';
  if (!bedrockRuntimeClient || bedrockRuntimeRegion !== region) {
    bedrockRuntimeClient = new BedrockRuntimeClient({ region });
    bedrockRuntimeRegion = region;
  }
  return bedrockRuntimeClient;
}

/**
 * Calls Amazon Bedrock Runtime Converse API using @aws-sdk/client-bedrock-runtime
 * and AWS_BEARER_TOKEN_BEDROCK, returning a Gemini-compatible response `{ response: { text() } }`.
 */
async function callBedrock({
  promptText,
  systemInstruction,
  jsonMode = true,
  temperature = 0.2,
  maxOutputTokens = 4096,
  timeout = 60000
}) {
  const token = config.bedrockBearerToken?.trim();
  if (!token) {
    throw new Error('AWS_BEARER_TOKEN_BEDROCK is not configured.');
  }

  const region = config.bedrockRegion || 'ap-southeast-2';
  const modelId = config.bedrockModel || 'openai.gpt-oss-120b-1:0';
  const client = getBedrockClient();

  const userText =
    jsonMode && !promptText.toLowerCase().includes('json')
      ? `${promptText}\n\nRespond strictly with valid JSON.`
      : promptText;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeout || 60000, 60000));

  try {
    const command = new ConverseCommand({
      modelId,
      messages: [
        {
          role: 'user',
          content: [{ text: userText }]
        }
      ],
      ...(systemInstruction && {
        system: [{ text: systemInstruction }]
      }),
      inferenceConfig: {
        temperature: temperature ?? 0.2,
        maxTokens: Math.min(maxOutputTokens || 4096, 8192)
      }
    });

    const data = await client.send(command, { abortSignal: controller.signal });

    const contentParts = data?.output?.message?.content;
    const text = Array.isArray(contentParts)
      ? contentParts
          .filter((p) => typeof p?.text === 'string')
          .map((p) => p.text)
          .join('')
          .trim()
      : '';

    if (!text) {
      throw new Error('Amazon Bedrock returned an empty response.');
    }

    logger.info(`Amazon Bedrock succeeded using model: ${modelId} (${region})`);
    return {
      response: {
        text: () => text
      },
      provider: 'bedrock',
      model: modelId
    };
  } catch (err) {
    logger.warn(`Bedrock model ${modelId} failed (${err.message}).`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls Amazon Bedrock Mantle (OpenAI-compatible endpoint) using OPENAI_API_KEY / OPENAI_BASE_URL
 * and returns a Gemini-compatible response object `{ response: { text() } }`.
 */
async function callBedrockMantle({
  promptText,
  systemInstruction,
  jsonMode = true,
  temperature = 0.2,
  maxOutputTokens = 4096,
  timeout = 60000
}) {
  const apiKey = config.bedrockMantleApiKey?.trim();
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY (Bedrock Mantle) is not configured.');
  }

  const baseUrl = (config.bedrockMantleBaseUrl || 'https://bedrock-mantle.ap-southeast-2.api.aws/v1').replace(/\/+$/, '');
  const model = config.bedrockMantleModel || 'openai.gpt-oss-120b';

  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({ role: 'user', content: promptText });

  const executeRequest = async (useJsonFormat) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeout || 60000, 60000));

    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: temperature ?? 0.2,
          reasoning_effort: 'low',
          max_tokens: Math.max(maxOutputTokens || 4096, 4096),
          ...(useJsonFormat && { response_format: { type: 'json_object' } })
        }),
        signal: controller.signal
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || data?.message || `Bedrock Mantle HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }

      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new Error('Bedrock Mantle returned an empty response.');
      }

      logger.info(`Amazon Bedrock Mantle succeeded using model: ${data?.model || model}`);
      return {
        response: {
          text: () => content
        },
        provider: 'bedrock-mantle',
        model: data?.model || model
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await executeRequest(jsonMode);
  } catch (err) {
    if (jsonMode && err?.status === 400) {
      return await executeRequest(false);
    }
    throw err;
  }
}

/**
 * Generates content using ONLY Amazon Bedrock (Bedrock Mantle first if configured, else Bedrock Converse).
 * All other text AI providers (Groq LLM, OpenRouter, Gemini) are disabled.
 * @param {object} modelOptions
 * @param {string|Array} content
 * @returns {Promise<any>}
 */
export const generateWithRetry = async (modelOptions, content) => {
  const promptText = extractTextPrompt(content);

  // Multimodal audio requests (e.g. Gemini File API fallback when Groq Whisper hits quota)
  if (!promptText) {
    const model = getGenerativeModel({
      ...modelOptions,
      modelName: modelOptions.modelName || config.geminiAudioModel || 'gemini-flash-latest'
    });
    return await model.generateContent(content);
  }

  if (config.bedrockMantleApiKey?.trim()) {
    return await callBedrockMantle({
      promptText,
      systemInstruction: modelOptions.systemInstruction,
      jsonMode: modelOptions.jsonMode !== false,
      temperature: modelOptions.temperature ?? 0.2,
      maxOutputTokens: modelOptions.maxOutputTokens,
      timeout: modelOptions.timeout
    });
  }

  return await callBedrock({
    promptText,
    systemInstruction: modelOptions.systemInstruction,
    jsonMode: modelOptions.jsonMode !== false,
    temperature: modelOptions.temperature ?? 0.2,
    maxOutputTokens: modelOptions.maxOutputTokens,
    timeout: modelOptions.timeout
  });
};

let cachedHealthStatus = null;
let lastHealthCheckTime = 0;
const HEALTH_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Tests the Gemini API connection safely without leaking credentials.
 * Results are cached for 60 seconds to protect rate-limited quotas during polling.
 * @param {boolean} [forceRefresh=false]
 * @returns {Promise<{ connected: boolean, model: string, latencyMs?: number, error?: string }>}
 */
export const testGeminiConnection = async (forceRefresh = false) => {
  const now = Date.now();
  if (!forceRefresh && cachedHealthStatus && (now - lastHealthCheckTime < HEALTH_CACHE_TTL_MS)) {
    return cachedHealthStatus;
  }

  const startTime = Date.now();
  try {
    if (!config.geminiApiKey || !config.geminiApiKey.trim()) {
      cachedHealthStatus = {
        connected: false,
        model: config.geminiTextModel,
        error: 'GEMINI_API_KEY is not configured on the backend server.'
      };
      lastHealthCheckTime = now;
      return cachedHealthStatus;
    }

    const result = await generateWithRetry(
      {
        modelName: config.geminiTextModel,
        jsonMode: false,
        temperature: 0.1
      },
      'Health check ping. Respond with: OK'
    );

    const text = result?.response?.text();
    const latencyMs = Date.now() - startTime;

    if (!text) {
      throw new Error('No content returned in response.');
    }

    cachedHealthStatus = {
      connected: true,
      model: config.geminiTextModel,
      latencyMs
    };
    lastHealthCheckTime = now;
    return cachedHealthStatus;
  } catch (err) {
    const sanitized = handleGeminiError(err);
    logger.error('Gemini connection test failed:', sanitized.message);
    cachedHealthStatus = {
      connected: false,
      model: config.geminiTextModel,
      error: sanitized.message
    };
    lastHealthCheckTime = now;
    return cachedHealthStatus;
  }
};
