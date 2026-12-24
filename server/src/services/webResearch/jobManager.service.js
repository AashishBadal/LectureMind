import { prisma } from '../../config/prisma.js';
import { logger } from '../../utils/logger.js';
import { validatePublicUrl } from '../webExtractor.service.js';
import { crawlSingleWebsite, normalizeCrawlConfig } from './crawler.service.js';
import { extractRequirementsFromGoal, matchSiteRequirements } from './matcher.service.js';
import { scoreWebsiteResult, normalizeScoringConfig } from './scorer.service.js';
import { generateComparisonReport } from './report.service.js';

export const RESEARCH_STAGES = [
  { key: 'VALIDATING_URLS', label: 'Validating website URLs' },
  { key: 'DISCOVERING_PAGES', label: 'Discovering relevant pages' },
  { key: 'EXTRACTING_CONTENT', label: 'Extracting website information' },
  { key: 'MATCHING_REQUIREMENTS', label: 'Matching information with user requirements' },
  { key: 'VERIFYING_EVIDENCE', label: 'Verifying supporting evidence' },
  { key: 'COMPARING_WEBSITES', label: 'Comparing websites' },
  { key: 'GENERATING_REPORT', label: 'Generating the final report' }
];

const activeJobs = new Map();
const userRateLog = new Map();

const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_JOBS_PER_WINDOW = 8;

export function checkUserRateLimit(userId) {
  const now = Date.now();
  const timestamps = (userRateLog.get(userId) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (timestamps.length >= MAX_JOBS_PER_WINDOW) {
    const err = new Error('Rate limit reached. Please wait a few minutes before starting another multi-website analysis.');
    err.status = 429;
    throw err;
  }
  timestamps.push(now);
  userRateLog.set(userId, timestamps);
}

async function persistJobUpdate(jobId, data) {
  if (!prisma?.webResearchSession) return;
  try {
    await prisma.webResearchSession.update({
      where: { id: jobId },
      data
    });
  } catch (err) {
    logger.debug(`[WebResearch] DB update skipped for ${jobId}: ${err.message}`);
  }
}

function updateMemoryJob(jobId, patch) {
  const existing = activeJobs.get(jobId);
  if (!existing) return null;
  const updated = { ...existing, ...patch, updatedAt: new Date().toISOString() };
  activeJobs.set(jobId, updated);
  return updated;
}

/**
 * Creates a new research job and runs the multi-website pipeline asynchronously.
 */
export async function createAndStartResearchJob({
  userId,
  researchGoal,
  requirements = [],
  websites = [],
  crawlConfig = {},
  scoringConfig = {}
}) {
  checkUserRateLimit(userId);

  const normalizedCrawl = normalizeCrawlConfig(crawlConfig);
  const normalizedScoring = normalizeScoringConfig(scoringConfig);
  const cleanGoal = String(researchGoal || '').trim();
  const cleanSites = websites.map((w) => String(w || '').trim()).filter(Boolean).slice(0, 6);

  const initialProgress = {
    stageIndex: 0,
    stage: RESEARCH_STAGES[0].key,
    message: RESEARCH_STAGES[0].label,
    siteStatuses: cleanSites.map((url) => ({ url, status: 'PENDING', pagesScanned: 0 }))
  };

  let jobId = `wr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  if (prisma?.webResearchSession) {
    try {
      const record = await prisma.webResearchSession.create({
        data: {
          userId,
          researchGoal: cleanGoal,
          requirements: requirements.length ? requirements : null,
          websites: cleanSites,
          crawlConfig: normalizedCrawl,
          scoringConfig: normalizedScoring,
          status: 'QUEUED',
          progress: initialProgress
        }
      });
      jobId = record.id;
    } catch (err) {
      logger.warn(`[WebResearch] Could not create DB record, using in-memory job: ${err.message}`);
    }
  }

  const jobState = {
    id: jobId,
    userId,
    researchGoal: cleanGoal,
    requirements,
    websites: cleanSites,
    crawlConfig: normalizedCrawl,
    scoringConfig: normalizedScoring,
    status: 'RUNNING',
    progress: initialProgress,
    report: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  activeJobs.set(jobId, jobState);

  // Fire-and-forget async execution
  runResearchPipeline(jobId).catch((err) => {
    logger.error(`[WebResearch] Unhandled pipeline error for ${jobId}:`, err);
  });

  return jobState;
}

async function setStage(jobId, stageIndex, siteStatuses, extraMessage = null) {
  const stageObj = RESEARCH_STAGES[stageIndex] || RESEARCH_STAGES[0];
  const progress = {
    stageIndex,
    stage: stageObj.key,
    message: extraMessage || stageObj.label,
    siteStatuses
  };
  updateMemoryJob(jobId, { status: 'RUNNING', progress });
  await persistJobUpdate(jobId, { status: 'RUNNING', progress });
}

async function runResearchPipeline(jobId) {
  const job = activeJobs.get(jobId);
  if (!job) return;

  const siteStatuses = job.websites.map((url) => ({ url, status: 'PENDING', pagesScanned: 0 }));

  try {
    // Stage 1: Validate URLs
    await setStage(jobId, 0, siteStatuses);
    const validatedSites = await Promise.all(
      job.websites.map(async (rawUrl, idx) => {
        try {
          const parsed = await validatePublicUrl(rawUrl);
          siteStatuses[idx] = { url: parsed.toString(), status: 'VALIDATED', pagesScanned: 0 };
          return { rawUrl, validUrl: parsed.toString(), valid: true, error: null };
        } catch (err) {
          siteStatuses[idx] = { url: rawUrl, status: 'INVALID', pagesScanned: 0, error: err.message };
          return { rawUrl, validUrl: rawUrl, valid: false, error: err.message };
        }
      })
    );

    // Stage 2 & 3: Discover pages & extract content in parallel per website
    await setStage(jobId, 1, siteStatuses);
    const extractedRequirementsPromise = extractRequirementsFromGoal(job.researchGoal, job.requirements);

    await setStage(jobId, 2, siteStatuses);
    const crawlResults = await Promise.all(
      validatedSites.map(async (site, idx) => {
        if (!site.valid) {
          return {
            inputUrl: site.rawUrl,
            entryUrl: site.rawUrl,
            siteName: site.rawUrl,
            description: '',
            accessible: false,
            error: site.error,
            crawlComplete: false,
            pagesScanned: 0,
            pagesFailed: 1,
            robotsBlockedCount: 0,
            totalContentLength: 0,
            pages: [],
            combinedContent: ''
          };
        }

        siteStatuses[idx] = { ...siteStatuses[idx], status: 'CRAWLING' };
        updateMemoryJob(jobId, {
          progress: { ...activeJobs.get(jobId).progress, siteStatuses: [...siteStatuses] }
        });

        const res = await crawlSingleWebsite(site.validUrl, job.researchGoal, job.crawlConfig);
        siteStatuses[idx] = {
          url: res.entryUrl,
          status: res.accessible ? 'EXTRACTED' : 'INACCESSIBLE',
          pagesScanned: res.pagesScanned,
          error: res.error || undefined
        };
        updateMemoryJob(jobId, {
          progress: { ...activeJobs.get(jobId).progress, siteStatuses: [...siteStatuses] }
        });
        return res;
      })
    );

    const requirements = await extractedRequirementsPromise;
    updateMemoryJob(jobId, { requirements });
    await persistJobUpdate(jobId, { requirements });

    // Stage 4: Semantic AI matching
    await setStage(jobId, 3, siteStatuses);
    const siteMatches = await Promise.all(
      crawlResults.map(async (crawl, idx) => {
        siteStatuses[idx] = { ...siteStatuses[idx], status: 'MATCHING' };
        updateMemoryJob(jobId, {
          progress: { ...activeJobs.get(jobId).progress, siteStatuses: [...siteStatuses] }
        });
        const matches = await matchSiteRequirements(crawl, requirements);
        siteStatuses[idx] = { ...siteStatuses[idx], status: 'DONE' };
        return matches;
      })
    );

    // Stage 5: Verify supporting evidence & compute transparent scores
    await setStage(jobId, 4, siteStatuses);
    const siteAnalyses = crawlResults.map((crawl, idx) => {
      const matches = siteMatches[idx];
      const score = scoreWebsiteResult(crawl, matches, job.scoringConfig);
      return {
        inputUrl: crawl.inputUrl,
        entryUrl: crawl.entryUrl,
        siteName: crawl.siteName,
        description: crawl.description,
        accessible: crawl.accessible,
        error: crawl.error,
        crawlComplete: crawl.crawlComplete,
        pagesScanned: crawl.pagesScanned,
        pagesFailed: crawl.pagesFailed,
        robotsBlockedCount: crawl.robotsBlockedCount,
        totalContentLength: crawl.totalContentLength,
        pages: crawl.pages,
        matches,
        score
      };
    });

    // Stage 6: Compare websites
    await setStage(jobId, 5, siteStatuses);
    const rankedSites = [...siteAnalyses].sort((a, b) => {
      if (b.score.matchPercentage !== a.score.matchPercentage) {
        return b.score.matchPercentage - a.score.matchPercentage;
      }
      return b.score.foundCount - a.score.foundCount;
    });

    // Stage 7: Generate final report
    await setStage(jobId, 6, siteStatuses);
    const summaryReport = await generateComparisonReport({
      researchGoal: job.researchGoal,
      requirements,
      siteAnalyses: rankedSites
    });

    const finalReport = {
      researchGoal: job.researchGoal,
      requirements,
      crawlConfig: job.crawlConfig,
      scoringConfig: job.scoringConfig,
      sites: rankedSites,
      summary: summaryReport,
      generatedAt: new Date().toISOString()
    };

    const doneProgress = {
      stageIndex: RESEARCH_STAGES.length - 1,
      stage: 'COMPLETED',
      message: 'Analysis complete',
      siteStatuses
    };

    updateMemoryJob(jobId, {
      status: 'COMPLETED',
      progress: doneProgress,
      report: finalReport
    });

    await persistJobUpdate(jobId, {
      status: 'COMPLETED',
      progress: doneProgress,
      report: finalReport
    });
  } catch (err) {
    logger.error(`[WebResearch] Pipeline failed for ${jobId}:`, err);
    const errorMessage = err.message || 'Multi-website research failed.';
    updateMemoryJob(jobId, {
      status: 'FAILED',
      errorMessage
    });
    await persistJobUpdate(jobId, {
      status: 'FAILED',
      errorMessage
    });
  }
}

/**
 * Fetches live job status from memory or DB (enforcing user ownership).
 */
export async function getResearchJob(jobId, userId) {
  const mem = activeJobs.get(jobId);
  if (mem) {
    if (mem.userId !== userId) {
      const err = new Error('You do not have permission to view this research job.');
      err.status = 403;
      throw err;
    }
    return mem;
  }

  if (prisma?.webResearchSession) {
    const record = await prisma.webResearchSession.findFirst({
      where: { id: jobId, userId }
    });
    if (record) return record;
  }

  const err = new Error('Research job not found.');
  err.status = 404;
  throw err;
}

/**
 * Lists saved research sessions for a user.
 */
export async function listUserResearchHistory(userId) {
  if (prisma?.webResearchSession) {
    return await prisma.webResearchSession.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        researchGoal: true,
        websites: true,
        requirements: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        report: true
      }
    });
  }

  return Array.from(activeJobs.values())
    .filter((j) => j.userId === userId)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

/**
 * Deletes a user's research session.
 */
export async function deleteUserResearchSession(jobId, userId) {
  activeJobs.delete(jobId);
  if (prisma?.webResearchSession) {
    const existing = await prisma.webResearchSession.findFirst({
      where: { id: jobId, userId },
      select: { id: true }
    });
    if (!existing) {
      const err = new Error('Research session not found.');
      err.status = 404;
      throw err;
    }
    await prisma.webResearchSession.delete({ where: { id: jobId } });
  }
  return { deleted: true };
}
