import { generateWithRetry } from '../gemini/index.js';
import { logger } from '../../utils/logger.js';

function parseJsonSafe(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  let cleaned = rawText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Generates the structured 10-section AI Research Summary & Recommendation Report.
 */
export async function generateComparisonReport({ researchGoal, requirements, siteAnalyses }) {
  const ranked = [...siteAnalyses].sort((a, b) => {
    if (b.score.matchPercentage !== a.score.matchPercentage) {
      return b.score.matchPercentage - a.score.matchPercentage;
    }
    return b.score.foundCount - a.score.foundCount;
  });

  const bestSite = ranked[0] || null;

  const compactSummaryInput = ranked.map((site) => ({
    siteName: site.siteName,
    entryUrl: site.entryUrl,
    accessible: site.accessible,
    crawlComplete: site.crawlComplete,
    pagesScanned: site.pagesScanned,
    matchPercentage: site.score.matchPercentage,
    foundCount: site.score.foundCount,
    partialCount: site.score.partialCount,
    notFoundCount: site.score.notFoundCount,
    unverifiedCount: site.score.unverifiedCount,
    findings: site.matches.map((m) => ({
      requirement: m.requirement,
      status: m.status,
      extractedInfo: m.extractedInfo,
      sourceUrl: m.sourceUrl
    }))
  }));

  const systemInstruction = `You are a Senior Research Analyst writing a transparent, objective comparison report.
CRITICAL RULES:
1. Never assume a website is better simply because it has more pages or more text.
2. Never confuse requirement match percentage with overall institutional/company quality.
3. Explicitly note when a website was only partially scanned or inaccessible.
4. Only cite URLs present in the input data.

Return ONLY valid JSON:
{
  "goalSummary": "concise summary of the user's research goal",
  "bestMatchReason": "why the top-ranked website best matches the user's requirements (or note if none were accessible)",
  "comparisonOverview": "high-level comparison across all analyzed websites",
  "keyDifferences": ["difference 1", "difference 2", "difference 3"],
  "recommendation": "clear, actionable AI recommendation explaining trade-offs and next steps"
}`;

  const prompt = `Research Goal: ${researchGoal}
Requirements: ${requirements.join('; ')}

Website Results:
${JSON.stringify(compactSummaryInput, null, 2).slice(0, 18000)}`;

  let aiNarrative = null;
  try {
    const aiRes = await generateWithRetry(
      { systemInstruction, jsonMode: true, temperature: 0.2, maxOutputTokens: 2000 },
      prompt
    );
    aiNarrative = parseJsonSafe(aiRes?.response?.text());
  } catch (err) {
    logger.warn(`[Report] AI report synthesis fallback used: ${err.message}`);
  }

  // Build deterministic lists of requirements across sites
  const foundAcross = [];
  const partialAcross = [];
  const notFoundAcross = [];
  const unverifiedAcross = [];

  for (const req of requirements) {
    const statuses = ranked.map((s) => ({
      site: s.siteName,
      url: s.entryUrl,
      match: s.matches.find((m) => m.requirement === req)
    }));

    if (statuses.some((x) => x.match?.status === 'FOUND')) {
      foundAcross.push({
        requirement: req,
        sites: statuses.filter((x) => x.match?.status === 'FOUND').map((x) => x.site)
      });
    }
    if (statuses.some((x) => x.match?.status === 'PARTIALLY_FOUND')) {
      partialAcross.push({
        requirement: req,
        sites: statuses.filter((x) => x.match?.status === 'PARTIALLY_FOUND').map((x) => x.site)
      });
    }
    if (statuses.every((x) => x.match?.status === 'NOT_FOUND')) {
      notFoundAcross.push(req);
    }
    if (statuses.some((x) => x.match?.status === 'UNABLE_TO_VERIFY')) {
      unverifiedAcross.push({
        requirement: req,
        sites: statuses.filter((x) => x.match?.status === 'UNABLE_TO_VERIFY').map((x) => x.site)
      });
    }
  }

  const allSourceLinks = [];
  const seenLinks = new Set();
  for (const site of ranked) {
    for (const m of site.matches) {
      if (m.sourceUrl && !seenLinks.has(m.sourceUrl)) {
        seenLinks.add(m.sourceUrl);
        allSourceLinks.push({ url: m.sourceUrl, title: m.pageTitle || site.siteName, siteName: site.siteName });
      }
    }
  }

  return {
    goalSummary: aiNarrative?.goalSummary || researchGoal,
    bestMatchingSite: bestSite
      ? {
          siteName: bestSite.siteName,
          entryUrl: bestSite.entryUrl,
          matchPercentage: bestSite.score.matchPercentage,
          reason:
            aiNarrative?.bestMatchReason ||
            `${bestSite.siteName} achieved the highest requirement match (${bestSite.score.matchPercentage}%) with ${bestSite.score.foundCount} Found and ${bestSite.score.partialCount} Partially Found.`
        }
      : null,
    comparisonOverview:
      aiNarrative?.comparisonOverview ||
      `Analyzed ${ranked.length} website(s) against ${requirements.length} requirement(s).`,
    foundSummary: foundAcross,
    partialSummary: partialAcross,
    notFoundSummary: notFoundAcross,
    unverifiedSummary: unverifiedAcross,
    keyDifferences: Array.isArray(aiNarrative?.keyDifferences) ? aiNarrative.keyDifferences : [],
    sourceLinks: allSourceLinks,
    recommendation:
      aiNarrative?.recommendation ||
      (bestSite
        ? `Based on verified requirement coverage, ${bestSite.siteName} (${bestSite.entryUrl}) is the strongest match at ${bestSite.score.matchPercentage}%. Please review the cited source links directly to confirm details.`
        : 'No websites could be sufficiently verified.')
  };
}
