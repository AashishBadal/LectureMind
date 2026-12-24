import { Router } from 'express';
import { getAiStatus, testAnalyzeTranscript, askConceptQuestion, explainConceptInDepth, generateConceptQuiz, extractWebsiteInfo } from '../controllers/ai.controller.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

// Endpoint to check AI connectivity (public for health status / diagnostics)
router.get('/status', getAiStatus);

// Protected testing and analysis endpoint
router.post('/test-analyze', requireAuth, testAnalyzeTranscript);

// Concept detail AI Tutor Q&A (general knowledge + concept context)
router.post('/concept-ask', requireAuth, askConceptQuestion);

// Concept detail In-Depth Explanation
router.post('/concept-explain', requireAuth, explainConceptInDepth);

// Concept detail Mastery Quiz
router.post('/concept-quiz', requireAuth, generateConceptQuiz);

// Website URL AI Information Extractor
router.post('/web-extract', requireAuth, extractWebsiteInfo);

export default router;
