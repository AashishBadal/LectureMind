export const DEFAULT_SCORING_CONFIG = {
  foundWeight: 1.0,
  partialWeight: 0.5,
  notFoundWeight: 0.0,
  unverifiedWeight: 0.0
};

/**
 * Normalizes and clamps scoring weights.
 */
export function normalizeScoringConfig(raw = {}) {
  const clampWeight = (val, fallback) => {
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 && num <= 1 ? Number(num.toFixed(2)) : fallback;
  };

  return {
    foundWeight: clampWeight(raw.foundWeight, DEFAULT_SCORING_CONFIG.foundWeight),
    partialWeight: clampWeight(raw.partialWeight, DEFAULT_SCORING_CONFIG.partialWeight),
    notFoundWeight: clampWeight(raw.notFoundWeight, DEFAULT_SCORING_CONFIG.notFoundWeight),
    unverifiedWeight: clampWeight(raw.unverifiedWeight, DEFAULT_SCORING_CONFIG.unverifiedWeight)
  };
}

/**
 * Computes transparent requirement match metrics and score explanation for a website.
 */
export function scoreWebsiteResult(crawlResult, requirementMatches, rawScoringConfig = {}) {
  const weights = normalizeScoringConfig(rawScoringConfig);
  const total = requirementMatches.length || 1;

  let foundCount = 0;
  let partialCount = 0;
  let notFoundCount = 0;
  let unverifiedCount = 0;

  for (const item of requirementMatches) {
    if (item.status === 'FOUND') foundCount++;
    else if (item.status === 'PARTIALLY_FOUND') partialCount++;
    else if (item.status === 'NOT_FOUND') notFoundCount++;
    else unverifiedCount++;
  }

  const rawScore =
    foundCount * weights.foundWeight +
    partialCount * weights.partialWeight +
    notFoundCount * weights.notFoundWeight +
    unverifiedCount * weights.unverifiedWeight;

  const maxPossible = total * Math.max(weights.foundWeight, 1);
  const matchPercentage = Math.round((rawScore / maxPossible) * 100);
  const verifiedItems = total - unverifiedCount;
  const verificationRate = Math.round((verifiedItems / total) * 100);

  const explanationParts = [
    `${foundCount} Found (×${weights.foundWeight})`,
    `${partialCount} Partially Found (×${weights.partialWeight})`,
    `${notFoundCount} Not Found (×${weights.notFoundWeight})`,
    `${unverifiedCount} Unable to Verify (×${weights.unverifiedWeight})`
  ];

  const caveat = !crawlResult.accessible
    ? 'Website was inaccessible during analysis.'
    : !crawlResult.crawlComplete
    ? `Only ${crawlResult.pagesScanned} page(s) were scanned due to crawl limits; unfound items may exist on unscanned pages.`
    : 'All discovered accessible pages within depth limits were scanned.';

  return {
    matchPercentage,
    verificationRate,
    totalRequirements: requirementMatches.length,
    foundCount,
    partialCount,
    notFoundCount,
    unverifiedCount,
    scoreExplanation: `${matchPercentage}% requirement match (${explanationParts.join(', ')}). ${caveat}`
  };
}
