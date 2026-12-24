import { generateWithRetry } from './client.js';
import { parseAndValidateJson, handleGeminiError } from './geminiErrors.js';
import { logger } from '../../utils/logger.js';
import { config } from '../../config/env.js';

const ANALYSIS_SYSTEM_INSTRUCTION = `
You are LectureMind's Academic Lecture Analysis Engine.
Your objective is to transform a classroom lecture transcript into an academically rigorous summary, a structured list of core pedagogical concepts with clear explanations and importance rankings, and any message/announcement for the next class.

CRITICAL INSTRUCTIONS & GROUNDING:
1. SOURCE OF TRUTH: Use only the supplied lecture transcript as the source of truth. Do not introduce information that is not supported by the transcript.
2. NO INVENTED FACTS: Do not invent facts or external information.
3. NO UNSUPPORTED CONCEPTS: Do not introduce unsupported concepts, frameworks, or theories not discussed in the lecture.
4. ONLY LEARNABLE CURRICULUM CONCEPTS: Extract ONLY genuine academic, technical, or practical concepts, skills, tools, theories, or methods that a student can study and be tested on. STRICTLY EXCLUDE generic opinions, motivational remarks, industry predictions, career advice, anecdotes, jokes, sponsorships, or offhand commentary (e.g., "AI won't replace you", "coding in 2027", "stay consistent", "like and subscribe").
5. UNAMBIGUOUS INFORMATION: If information is unclear or not discussed in the lecture, omit it rather than inventing it.
6. ACADEMIC CLARITY: Present the summary so it is understandable to university students, removing unnecessary speech fillers or repetition while preserving technical accuracy.
7. STRUCTURED OUTPUT: Return strictly valid JSON adhering to the specified schema.
`;

/**
 * Attempts safe recovery on malformed or slightly corrupted JSON strings
 * @param {string} raw
 * @returns {object|null}
 */
function attemptSafeJsonRecovery(raw) {
  if (!raw || typeof raw !== 'string') return null;

  let cleaned = raw.trim();

  // Strip markdown code fences if present
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  // Handle duplicate leading "{\n{" quirk
  if (/^\{\s*\{/.test(cleaned)) {
    cleaned = cleaned.replace(/^\{\s*\{/, '{');
  }

  // Attempt direct parse first
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    // Attempt common repairs: remove trailing commas before closing braces/brackets
    try {
      const repaired = cleaned
        .replace(/,\s*([\]}])/g, '$1')
        .replace(/(['"])?([a-zA-Z0-9_]+)(['"])?\s*:/g, '"$2":');
      return JSON.parse(repaired);
    } catch (e2) {
      // Extract outer JSON object if wrapped in explanatory text
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const repaired = match[0].replace(/,\s*([\]}])/g, '$1');
          return JSON.parse(repaired);
        } catch (e3) {
          return null;
        }
      }
      return null;
    }
  }
}

/**
 * Validates the parsed lecture analysis object against required schema
 * @param {any} data
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateAnalysisSchema(data) {
  const errors = [];

  if (!data || typeof data !== 'object') {
    return { valid: false, errors: ['Response must be a valid JSON object.'] };
  }

  if (!data.summary || typeof data.summary !== 'string' || data.summary.trim().length < 30) {
    errors.push('Analysis missing a valid, substantive "summary" text field (min 30 characters).');
  }

  if (!Array.isArray(data.concepts) || data.concepts.length === 0) {
    errors.push('Analysis missing "concepts" array or contains no concepts.');
  } else {
    data.concepts.forEach((concept, idx) => {
      if (!concept || typeof concept !== 'object') {
        errors.push(`Concept at index ${idx} is not an object.`);
      } else {
        if (!concept.name || typeof concept.name !== 'string' || !concept.name.trim() || concept.name.trim().length > 120) {
          errors.push(`Concept at index ${idx} missing valid "name" (must be 1-120 characters).`);
        }
        if (!concept.description || typeof concept.description !== 'string' || !concept.description.trim()) {
          errors.push(`Concept at index ${idx} missing required "description".`);
        }
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Normalizes concept importance to numeric and string representations
 * @param {string|number} rawImportance
 * @returns {{ importanceScore: number, importanceLevel: 'high' | 'medium' | 'low' }}
 */
export function normalizeImportance(rawImportance) {
  if (typeof rawImportance === 'string') {
    const lower = rawImportance.toLowerCase().trim();
    if (lower.includes('high') || lower === '3' || lower === '4' || lower === '5') {
      return { importanceScore: 3, importanceLevel: 'high' };
    }
    if (lower.includes('low') || lower === '1') {
      return { importanceScore: 1, importanceLevel: 'low' };
    }
    return { importanceScore: 2, importanceLevel: 'medium' };
  }

  if (typeof rawImportance === 'number') {
    if (rawImportance >= 3) return { importanceScore: 3, importanceLevel: 'high' };
    if (rawImportance <= 1) return { importanceScore: 1, importanceLevel: 'low' };
    return { importanceScore: 2, importanceLevel: 'medium' };
  }

  return { importanceScore: 2, importanceLevel: 'medium' };
}

/**
 * Analyzes a lecture transcript using Gemini, extracting academic summary and key concepts.
 * Implements safe JSON recovery and automated retry logic on schema invalidity.
 *
 * @param {string} transcriptText
 * @param {object} [options]
 * @param {string} [options.preferredModel]
 * @returns {Promise<{ summary: string, concepts: Array<{ name: string, description: string, importance: string, importanceScore: number, context?: string }> }>}
 */
export const analyzeLecture = async (transcriptText, options = {}) => {
  if (!transcriptText || typeof transcriptText !== 'string' || !transcriptText.trim()) {
    throw new Error('analyzeLecture requires a non-empty lecture transcript.');
  }

  const preferredModel = options.preferredModel || process.env.GEMINI_ANALYSIS_MODEL || config.geminiAnalysisModel || config.geminiTextModel || 'gemini-flash-lite-latest';

  const trimmedTranscript = transcriptText.trim();

  // Map-Reduce path for long transcripts (> 12,000 chars) so every provider stays within token/rate limits
  if (trimmedTranscript.length > 12000) {
    const chunkSize = 10000;
    const chunks = [];
    for (let pos = 0; pos < trimmedTranscript.length; pos += chunkSize) {
      chunks.push(trimmedTranscript.slice(pos, pos + chunkSize));
    }

    logger.info(`Long transcript (${trimmedTranscript.length} chars): running map-reduce analysis across ${chunks.length} sections...`);

    const sectionSummaries = [];
    const nextClassNotes = [];
    const allConcepts = [];
    const seenNames = new Set();

    // Gentle pacing (2 sections at a time) to avoid 429 bursts on free tiers
    for (let b = 0; b < chunks.length; b += 2) {
      const batch = chunks.slice(b, b + 2);
      const batchResults = await Promise.all(
        batch.map(async (chunkText, offset) => {
          const idx = b + offset;
          const sectionPrompt = `Analyze section ${idx + 1} of ${chunks.length} from a classroom lecture transcript.
Use ONLY the supplied text.
Return strictly valid JSON:
{
  "sectionSummary": "Concise 1-2 paragraph academic summary of this section.",
  "nextClassMessage": "If the lecturer mentions what will be covered in the next class/lecture/video, homework, readings, assignments, or prep for next class, summarize it clearly; otherwise null.",
  "concepts": [
    {
      "name": "Learnable Academic/Technical Concept Name",
      "description": "Clear explanation grounded in this section",
      "importance": "high" | "medium" | "low"
    }
  ]
}
IMPORTANT: Do NOT include opinions, motivational remarks, predictions (e.g. "AI won't replace you"), or offhand commentary as concepts.

SECTION TRANSCRIPT:
"""
${chunkText}
"""`;
          try {
            const res = await generateWithRetry(
              {
                modelName: preferredModel,
                systemInstruction: ANALYSIS_SYSTEM_INSTRUCTION,
                jsonMode: true,
                temperature: 0.2,
                maxOutputTokens: 4096
              },
              sectionPrompt,
              1
            );
            const raw = res?.response?.text();
            return raw ? (attemptSafeJsonRecovery(raw) || parseAndValidateJson(raw)) : null;
          } catch (secErr) {
            logger.warn(`Map-reduce section ${idx + 1} skipped due to error: ${secErr.message}`);
            return null;
          }
        })
      );

      for (const parsedSec of batchResults) {
        if (!parsedSec) continue;
        if (parsedSec.sectionSummary && typeof parsedSec.sectionSummary === 'string') {
          sectionSummaries.push(parsedSec.sectionSummary.trim());
        }
        if (parsedSec.nextClassMessage && typeof parsedSec.nextClassMessage === 'string' && parsedSec.nextClassMessage.trim() && parsedSec.nextClassMessage.trim().toLowerCase() !== 'null') {
          nextClassNotes.push(parsedSec.nextClassMessage.trim());
        }
        if (Array.isArray(parsedSec.concepts)) {
          for (const c of parsedSec.concepts) {
            if (!c?.name || typeof c.name !== 'string' || !c.description) continue;
            const norm = c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            if (!norm || norm.length > 120 || seenNames.has(norm)) continue;
            seenNames.add(norm);
            const { importanceScore, importanceLevel } = normalizeImportance(c.importance);
            allConcepts.push({
              name: c.name.trim(),
              description: String(c.description).trim(),
              importance: importanceLevel,
              importanceScore
            });
          }
        }
      }
    }

    if (sectionSummaries.length > 0 && allConcepts.length > 0) {
      let finalSummary = sectionSummaries.join('\n\n');
      try {
        const reducePrompt = `Combine these chronological section summaries of a lecture into one cohesive, well-structured multi-paragraph academic summary for university students. Do not invent facts outside these summaries.
Return strictly valid JSON: { "summary": "Full cohesive multi-paragraph academic summary..." }

SECTION SUMMARIES:
${sectionSummaries.map((s, i) => `[Part ${i + 1}] ${s}`).join('\n\n')}`;

        const reduceRes = await generateWithRetry(
          {
            modelName: preferredModel,
            systemInstruction: ANALYSIS_SYSTEM_INSTRUCTION,
            jsonMode: true,
            temperature: 0.2,
            maxOutputTokens: 4096
          },
          reducePrompt,
          1
        );
        const reduceRaw = reduceRes?.response?.text();
        const reduceParsed = reduceRaw ? (attemptSafeJsonRecovery(reduceRaw) || parseAndValidateJson(reduceRaw)) : null;
        if (reduceParsed?.summary && typeof reduceParsed.summary === 'string' && reduceParsed.summary.trim().length > 50) {
          finalSummary = reduceParsed.summary.trim();
        }
      } catch (reduceErr) {
        logger.warn(`Summary merge step fell back to concatenated section summaries: ${reduceErr.message}`);
      }

      logger.info(`Map-reduce lecture analysis succeeded: ${allConcepts.length} concepts extracted across ${chunks.length} sections.`);
      return {
        summary: finalSummary,
        nextClassMessage: nextClassNotes.length > 0 ? nextClassNotes.join(' ') : null,
        concepts: allConcepts
      };
    }
  }

  const basePrompt = `
Use only the supplied lecture transcript as the source of truth. Do not introduce information that is not supported by the transcript.

Transform the classroom lecture transcript below into:
1. A structured academic summary that:
   - represents the entire transcript accurately from beginning to end
   - preserves important concepts across all sections of the lecture
   - removes unnecessary repetition
   - is clear and understandable to university students
   - avoids unsupported claims or external information
2. Key pedagogical concepts extracted from EVERY part of the lecture (beginning, middle, and end):
   - Extract ALL distinct core academic/technical concepts, topics, syntax/constructs, models, or techniques taught in the lecture (for longer lectures, extract 15 to 30+ concepts so no major topic is missed).
   - STRICTLY EXCLUDE opinions, motivational statements, industry predictions, career advice, or offhand remarks (e.g., "AI won't replace you", "coding in 2027", "keep practicing") — only include actual learnable study topics.
   - "name": Concise academic term
   - "description": Clear explanation grounded in the lecture
   - "importance": "high" | "medium" | "low"
   - "context": Optional direct quote or reference from transcript demonstrating the concept
3. Next Class Message ("nextClassMessage"):
   - Check if the lecturer mentions anything about the NEXT class, next lecture, upcoming session, homework, assignments, readings, or what students should prepare/expect next.
   - If mentioned, write a clear, helpful message summarizing what the lecturer said for the next class. If not mentioned anywhere in the transcript, set "nextClassMessage" to null.

TRANSCRIPT:
"""
${transcriptText.trim()}
"""

REQUESTED JSON STRUCTURE:
{
  "summary": "Coherent multi-paragraph academic summary synthesizing the lecture's core themes, explanations, and arguments.",
  "nextClassMessage": "Clear summary of announcements, upcoming topics, homework, or preparation for the next class, or null if none mentioned.",
  "concepts": [
    {
      "name": "Concept Name",
      "description": "Explanation of the concept based strictly on the transcript",
      "importance": "high",
      "context": "Context or evidence quote from transcript where useful"
    }
  ]
}
`;

  // Model generation attempt with recovery and retry
  let lastError = null;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      logger.info(`Running lecture analysis with Gemini (Attempt ${attempt}/${maxAttempts})...`);

      const currentPrompt = attempt === 1
        ? basePrompt
        : `${basePrompt}\n\nIMPORTANT: The previous output failed JSON validation. Ensure the output is strictly 100% valid JSON matching the exact schema with no surrounding commentary.`;

      // Use generateWithRetry which handles model fallback and OpenRouter fallback
      const response = await generateWithRetry(
        {
          modelName: preferredModel,
          systemInstruction: ANALYSIS_SYSTEM_INSTRUCTION,
          jsonMode: true,
          temperature: 0.2,
          maxOutputTokens: 65536
        },
        currentPrompt
      );

      const rawText = response?.response?.text();
      if (!rawText) {
        throw new Error('Gemini returned an empty response for lecture analysis.');
      }

      // Step 1 & 2: Safe parsing & recovery
      let parsed = null;
      try {
        parsed = parseAndValidateJson(rawText);
      } catch (parseErr) {
        logger.warn('Initial JSON parse failed, attempting safe recovery heuristics...');
        parsed = attemptSafeJsonRecovery(rawText);
        if (!parsed) {
          throw new Error(`JSON recovery failed: ${parseErr.message}`);
        }
      }

      // Step 3: Schema validation
      const validation = validateAnalysisSchema(parsed);
      if (!validation.valid) {
        throw new Error(`Invalid analysis schema: ${validation.errors.join(', ')}`);
      }

      // Format and normalize output
      const sanitizedConcepts = parsed.concepts.map((concept) => {
        const { importanceScore, importanceLevel } = normalizeImportance(concept.importance);
        return {
          name: concept.name.trim(),
          description: concept.description.trim(),
          importance: importanceLevel,
          importanceScore,
          context: concept.context ? String(concept.context).trim() : undefined
        };
      });

      // For long transcripts (> 16k chars), run a supplemental chunked concept sweep to catch any missed topics from later sections
      const trimmedTranscript = transcriptText.trim();
      if (trimmedTranscript.length > 16000) {
        const chunkSize = 14000;
        const chunks = [];
        for (let pos = 0; pos < trimmedTranscript.length; pos += chunkSize) {
          chunks.push(trimmedTranscript.slice(pos, pos + chunkSize));
        }

        const seenNames = new Set(
          sanitizedConcepts.map((c) => c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
        );

        logger.info(`Long transcript (${trimmedTranscript.length} chars): sweeping ${chunks.length} sections in parallel for any missed concepts...`);
        const existingListPreview = Array.from(seenNames).slice(0, 40).join(', ');
        for (let b = 0; b < chunks.length; b += 3) {
          const batch = chunks.slice(b, b + 3);
          const batchResults = await Promise.all(
            batch.map(async (chunkText, offset) => {
              const idx = b + offset;
              try {
                const sweepPrompt = `Extract ALL distinct academic concepts, topics, and technical terms taught in this lecture section (${idx + 1}/${chunks.length}) that are NOT already in this existing list: [${existingListPreview}].
Return strictly valid JSON: { "concepts": [{ "name": "...", "description": "...", "importance": "high" | "medium" | "low" }] }
If no new concepts exist in this section, return { "concepts": [] }.

SECTION TRANSCRIPT:
"""
${chunkText}
"""`;
                const sweepRes = await generateWithRetry(
                  {
                    modelName: preferredModel,
                    systemInstruction: ANALYSIS_SYSTEM_INSTRUCTION,
                    jsonMode: true,
                    temperature: 0.2,
                    maxOutputTokens: 8192
                  },
                  sweepPrompt,
                  0
                );
                const sweepRaw = sweepRes?.response?.text();
                return sweepRaw ? (attemptSafeJsonRecovery(sweepRaw) || parseAndValidateJson(sweepRaw)) : null;
              } catch (sweepErr) {
                logger.warn(`Concept sweep section ${idx + 1} warning: ${sweepErr.message}`);
                return null;
              }
            })
          );

          for (const sweepParsed of batchResults) {
            if (Array.isArray(sweepParsed?.concepts)) {
              for (const c of sweepParsed.concepts) {
                if (!c?.name || typeof c.name !== 'string' || !c.description) continue;
                const norm = c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
                if (!norm || norm.length > 120 || seenNames.has(norm)) continue;
                seenNames.add(norm);
                const { importanceScore, importanceLevel } = normalizeImportance(c.importance);
                sanitizedConcepts.push({
                  name: c.name.trim(),
                  description: String(c.description).trim(),
                  importance: importanceLevel,
                  importanceScore
                });
              }
            }
          }
        }
      }

      logger.info(`Lecture analysis succeeded: ${sanitizedConcepts.length} concepts extracted.`);
      const rawNextClass = typeof parsed.nextClassMessage === 'string' ? parsed.nextClassMessage.trim() : '';
      const nextClassMessage = rawNextClass && rawNextClass.toLowerCase() !== 'null' ? rawNextClass : null;
      return {
        summary: parsed.summary.trim(),
        nextClassMessage,
        concepts: sanitizedConcepts
      };
    } catch (err) {
      lastError = err;
      logger.warn(`Lecture analysis attempt ${attempt} failed: ${err.message}`);
      if (attempt < maxAttempts) {
        // Short pause before retry
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
  }

  // If still invalid after retry, report failure and do not save malformed data
  logger.error('All lecture analysis attempts failed.', lastError);
  throw handleGeminiError(lastError);
};
