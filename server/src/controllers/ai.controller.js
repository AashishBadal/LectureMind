import {
  testGeminiConnection,
  generateSummary,
  extractConcepts,
  extractRelationships,
  generateLearningMap,
  generateWithRetry
} from '../services/gemini/index.js';
import { parseAndValidateJson } from '../services/gemini/geminiErrors.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { queryWebsiteWithAi } from '../services/webExtractor.service.js';

/**
 * GET /api/ai/status
 * Confirms Gemini API configuration and live connectivity without leaking credentials
 */
export const getAiStatus = async (req, res) => {
  const result = await testGeminiConnection();

  if (!result.connected) {
    return res.status(503).json({
      success: false,
      ai: {
        provider: 'google-gemini',
        model: result.model,
        connected: false,
        error: result.error
      }
    });
  }

  return res.status(200).json({
    success: true,
    ai: {
      provider: 'google-gemini',
      model: result.model,
      connected: true,
      latencyMs: result.latencyMs
    }
  });
};

/**
 * POST /api/ai/test-analyze
 * Runs end-to-end grounded analysis on a sample transcript
 */
export const testAnalyzeTranscript = async (req, res) => {
  try {
    const { transcript } = req.body;

    if (!transcript || typeof transcript !== 'string' || !transcript.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a non-empty lecture transcript string.' }
      });
    }

    // Step 1: Grounded concept extraction
    const concepts = await extractConcepts(transcript, { maxConcepts: 8 });

    // Step 2: Grounded relationship extraction
    const relationships = await extractRelationships(concepts, transcript);

    // Step 3: Learning map graph synthesis
    const learningMap = await generateLearningMap(concepts, relationships);

    // Step 4: Grounded summary generation
    const summary = await generateSummary(transcript);

    return res.status(200).json({
      success: true,
      data: {
        summary,
        concepts,
        relationships,
        learningMap
      }
    });
  } catch (error) {
    logger.error('Error in AI test-analyze:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: {
        message: error.message,
        code: error.code || 'AI_ANALYSIS_FAILED'
      }
    });
  }
};

/**
 * POST /api/ai/concept-ask
 * General AI Tutor Q&A for a concept in the Study Roadmap (not restricted to transcript).
 */
export const askConceptQuestion = async (req, res) => {
  try {
    const { conceptName, conceptDescription = '', question, history = [] } = req.body || {};

    if (!question || typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a question.' }
      });
    }

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-8)
          .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
          .map((m) => `${m.role === 'user' ? 'Student' : 'Tutor'}: ${m.content.trim().slice(0, 1000)}`)
          .join('\n')
      : '';

    const systemInstruction = `You are a helpful, clear AI Tutor explaining academic concepts to a student.
Answer the student's question directly and concisely using your full knowledge, clear analogies, and practical examples (not restricted to any transcript). Keep explanations easy to understand and well-structured without unnecessary length.`;

    const prompt = `Topic: ${String(conceptName || 'Concept').trim()}
${conceptDescription ? `Topic Context: ${String(conceptDescription).trim().slice(0, 600)}\n` : ''}${safeHistory ? `\nConversation History:\n${safeHistory}\n` : ''}
Student Question: ${question.trim().slice(0, 2000)}`;

    const aiRes = await generateWithRetry(
      {
        systemInstruction,
        jsonMode: false,
        temperature: 0.4,
        maxOutputTokens: 2048
      },
      prompt
    );

    const answer = aiRes?.response?.text()?.trim();
    if (!answer) {
      throw new Error('AI returned an empty answer.');
    }

    return res.status(200).json({
      success: true,
      answer
    });
  } catch (error) {
    logger.error('Error in askConceptQuestion:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to answer concept question.' }
    });
  }
};

/**
 * POST /api/ai/concept-explain
 * Generates a structured, in-depth explanation for a concept in the Study Roadmap.
 */
export const explainConceptInDepth = async (req, res) => {
  try {
    const {
      conceptName,
      conceptDescription = '',
      category = '',
      lectureTitle = '',
      prerequisites = [],
      unlocksNext = []
    } = req.body || {};

    if (!conceptName || typeof conceptName !== 'string' || !conceptName.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a conceptName.' }
      });
    }

    const prereqList = Array.isArray(prerequisites)
      ? prerequisites.filter((p) => typeof p === 'string' && p.trim()).slice(0, 8)
      : [];
    const nextList = Array.isArray(unlocksNext)
      ? unlocksNext.filter((p) => typeof p === 'string' && p.trim()).slice(0, 8)
      : [];

    const systemInstruction = `You are an expert university professor and academic tutor.
Write a clear, thorough, well-structured, in-depth explanation of the requested topic so a student can deeply understand it without needing external resources.
Use clean Markdown headings (##), bullet points, and concrete examples. Keep the tone clear, engaging, and academically accurate.`;

    const prompt = `Provide an in-depth explanation for the following Study Roadmap concept:

Topic: ${conceptName.trim()}
${category ? `Category: ${String(category).trim()}\n` : ''}${lectureTitle ? `Lecture Context: ${String(lectureTitle).trim()}\n` : ''}${conceptDescription ? `Brief Overview: ${String(conceptDescription).trim().slice(0, 800)}\n` : ''}${prereqList.length ? `Prerequisites: ${prereqList.join(', ')}\n` : ''}${nextList.length ? `Unlocks Next: ${nextList.join(', ')}\n` : ''}
Structure your explanation with these Markdown sections:
## Core Intuition & Definition
Explain what this concept is, why it exists, and the intuition behind it in plain, clear language.

## Deep Dive: How It Works
Break down the underlying mechanics, key principles, steps, or formal details thoroughly.

## Concrete Example
Walk through a clear, step-by-step real-world or technical example that makes the concept click.

## How It Connects
${prereqList.length || nextList.length ? 'Explain how this builds on the prerequisites and prepares the student for the next topics.' : 'Explain how this fits into the broader subject and where it is applied.'}

## Common Pitfalls & Key Takeaways
Highlight 2-3 common misconceptions to avoid and the most important points to remember for exams or practice.`;

    const aiRes = await generateWithRetry(
      {
        systemInstruction,
        jsonMode: false,
        temperature: 0.35,
        maxOutputTokens: 3000
      },
      prompt
    );

    const explanation = aiRes?.response?.text()?.trim();
    if (!explanation) {
      throw new Error('AI returned an empty explanation.');
    }

    return res.status(200).json({
      success: true,
      explanation
    });
  } catch (error) {
    logger.error('Error in explainConceptInDepth:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to generate in-depth explanation.' }
    });
  }
};

/**
 * POST /api/ai/concept-quiz
 * Generates a short multiple-choice mastery quiz for a Study Roadmap concept.
 */
export const generateConceptQuiz = async (req, res) => {
  try {
    const {
      conceptName,
      conceptDescription = '',
      category = '',
      lectureTitle = '',
      questionCount = 5
    } = req.body || {};

    if (!conceptName || typeof conceptName !== 'string' || !conceptName.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a conceptName.' }
      });
    }

    const count = Math.min(8, Math.max(3, parseInt(questionCount, 10) || 5));

    const systemInstruction = `You are an expert university professor creating diagnostic multiple-choice quizzes to verify whether a student has truly mastered a concept.
Create clear, fair, conceptual and application-focused questions (avoid trivial word-matching). Each question must have exactly 4 distinct options, one unambiguously correct answer index (0-3), and a concise 1-2 sentence explanation of why that answer is correct. Return strictly valid JSON.`;

    const prompt = `Create a ${count}-question multiple-choice quiz to test mastery of this Study Roadmap topic:

Topic: ${conceptName.trim()}
${category ? `Category: ${String(category).trim()}\n` : ''}${lectureTitle ? `Lecture Context: ${String(lectureTitle).trim()}\n` : ''}${conceptDescription ? `Topic Overview: ${String(conceptDescription).trim().slice(0, 800)}\n` : ''}
Return strictly valid JSON with this exact schema:
{
  "questions": [
    {
      "question": "Clear question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "explanation": "Concise explanation of why the correct option is right."
    }
  ]
}`;

    const aiRes = await generateWithRetry(
      {
        systemInstruction,
        jsonMode: true,
        temperature: 0.35,
        maxOutputTokens: 2500
      },
      prompt
    );

    const raw = aiRes?.response?.text();
    if (!raw) {
      throw new Error('AI returned an empty quiz response.');
    }

    const parsed = parseAndValidateJson(raw);
    if (!Array.isArray(parsed?.questions) || parsed.questions.length === 0) {
      throw new Error('Quiz JSON missing valid "questions" array.');
    }

    const questions = parsed.questions
      .filter(
        (q) =>
          q &&
          typeof q.question === 'string' &&
          q.question.trim() &&
          Array.isArray(q.options) &&
          q.options.length >= 2
      )
      .map((q) => {
        const options = q.options.slice(0, 4).map((o) => String(o).trim());
        const idx = Number.isInteger(q.correctIndex)
          ? q.correctIndex
          : parseInt(q.correctIndex, 10);
        const correctIndex = Number.isFinite(idx) && idx >= 0 && idx < options.length ? idx : 0;
        return {
          question: q.question.trim(),
          options,
          correctIndex,
          explanation: q.explanation ? String(q.explanation).trim() : ''
        };
      });

    if (questions.length === 0) {
      throw new Error('No valid quiz questions could be parsed.');
    }

    return res.status(200).json({
      success: true,
      quiz: {
        conceptName: conceptName.trim(),
        questions
      }
    });
  } catch (error) {
    logger.error('Error in generateConceptQuiz:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to generate mastery quiz.' }
    });
  }
};

/**
 * POST /api/ai/web-extract
 * Fetches a user-supplied website URL and uses AI to extract the requested information.
 */
export const extractWebsiteInfo = async (req, res) => {
  try {
    const { url, prompt, history = [] } = req.body || {};

    if (!url || typeof url !== 'string' || !url.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a website URL.' }
      });
    }

    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please describe what information you want from the website.' }
      });
    }

    const result = await queryWebsiteWithAi({ url, prompt, history });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    logger.error('Error in extractWebsiteInfo:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to extract information from the website.' }
    });
  }
};
