import {
  createAndStartResearchJob,
  getResearchJob,
  listUserResearchHistory,
  deleteUserResearchSession
} from '../services/webResearch/jobManager.service.js';
import { logger } from '../utils/logger.js';

/**
 * POST /api/web-research/jobs
 * Starts an asynchronous multi-website research & comparison job.
 */
export const startWebResearchJob = async (req, res) => {
  try {
    const {
      researchGoal,
      requirements = [],
      websites = [],
      crawlConfig = {},
      scoringConfig = {}
    } = req.body || {};

    if (!researchGoal || typeof researchGoal !== 'string' || researchGoal.trim().length < 8) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please describe your research goal (at least 8 characters).' }
      });
    }

    if (!Array.isArray(websites) || websites.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide at least one website URL to analyze.' }
      });
    }

    const cleanWebsites = websites.map((u) => String(u || '').trim()).filter(Boolean);
    if (cleanWebsites.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide at least one non-empty website URL.' }
      });
    }

    if (cleanWebsites.length > 6) {
      return res.status(400).json({
        success: false,
        error: { message: 'You can analyze up to 6 websites per comparison session.' }
      });
    }

    const job = await createAndStartResearchJob({
      userId: req.user.id,
      researchGoal,
      requirements,
      websites: cleanWebsites,
      crawlConfig,
      scoringConfig
    });

    return res.status(202).json({
      success: true,
      data: job
    });
  } catch (error) {
    logger.error('Error in startWebResearchJob:', error);
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to start website research job.' }
    });
  }
};

/**
 * GET /api/web-research/jobs/:id
 * Polls live status and final report for a research job.
 */
export const getWebResearchJobStatus = async (req, res) => {
  try {
    const job = await getResearchJob(req.params.id, req.user.id);
    return res.status(200).json({
      success: true,
      data: job
    });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to fetch research job.' }
    });
  }
};

/**
 * GET /api/web-research/history
 * Lists previous multi-website research sessions for the authenticated user.
 */
export const getWebResearchHistory = async (req, res) => {
  try {
    const sessions = await listUserResearchHistory(req.user.id);
    return res.status(200).json({
      success: true,
      data: sessions
    });
  } catch (error) {
    logger.error('Error in getWebResearchHistory:', error);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed to load research history.' }
    });
  }
};

/**
 * GET /api/web-research/history/:id
 * Loads a single saved research session report.
 */
export const getWebResearchHistoryById = async (req, res) => {
  try {
    const session = await getResearchJob(req.params.id, req.user.id);
    return res.status(200).json({
      success: true,
      data: session
    });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to load research session.' }
    });
  }
};

/**
 * DELETE /api/web-research/history/:id
 * Deletes a saved research session.
 */
export const deleteWebResearchHistory = async (req, res) => {
  try {
    await deleteUserResearchSession(req.params.id, req.user.id);
    return res.status(200).json({
      success: true,
      message: 'Research session deleted.'
    });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      error: { message: error.message || 'Failed to delete research session.' }
    });
  }
};
