import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  startWebResearchJob,
  getWebResearchJobStatus,
  getWebResearchHistory,
  getWebResearchHistoryById,
  deleteWebResearchHistory
} from '../controllers/webResearch.controller.js';

const router = Router();

router.use(requireAuth);

router.post('/jobs', startWebResearchJob);
router.get('/jobs/:id', getWebResearchJobStatus);
router.get('/history', getWebResearchHistory);
router.get('/history/:id', getWebResearchHistoryById);
router.delete('/history/:id', deleteWebResearchHistory);

export default router;
