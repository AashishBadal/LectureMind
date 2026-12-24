import { logger } from '../../utils/logger.js';

const ROBOTS_TIMEOUT_MS = 4000;
const ROBOTS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const robotsCache = new Map();

/**
 * Parses robots.txt content for User-agent: * (or LectureMindBot) rules.
 * @param {string} rawText
 */
function parseRobotsTxt(rawText) {
  const lines = (rawText || '').split(/\r?\n/);
  let activeAgent = null;
  const wildcardRules = { allow: [], disallow: [], crawlDelayMs: 0 };
  const botRules = { allow: [], disallow: [], crawlDelayMs: 0 };

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key === 'user-agent') {
      const agent = val.toLowerCase();
      if (agent === '*') activeAgent = wildcardRules;
      else if (agent.includes('lecturemind')) activeAgent = botRules;
      else activeAgent = null;
      continue;
    }

    if (!activeAgent) continue;

    if (key === 'disallow' && val) {
      activeAgent.disallow.push(val);
    } else if (key === 'allow' && val) {
      activeAgent.allow.push(val);
    } else if (key === 'crawl-delay') {
      const sec = parseFloat(val);
      if (Number.isFinite(sec) && sec > 0) {
        activeAgent.crawlDelayMs = Math.min(sec * 1000, 5000);
      }
    }
  }

  // Prefer bot-specific rules if any were defined, otherwise wildcard
  const hasBotSpecific = botRules.disallow.length > 0 || botRules.allow.length > 0 || botRules.crawlDelayMs > 0;
  return hasBotSpecific ? botRules : wildcardRules;
}

/**
 * Fetches and caches robots.txt rules for a given origin.
 * Never throws; defaults to permissive if robots.txt is missing/unreachable.
 * @param {string} originUrl
 */
export async function getRobotsPolicy(originUrl) {
  let origin;
  try {
    origin = new URL(originUrl).origin;
  } catch {
    return { allow: [], disallow: [], crawlDelayMs: 0 };
  }

  const cached = robotsCache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < ROBOTS_CACHE_TTL_MS) {
    return cached.policy;
  }

  let policy = { allow: [], disallow: [], crawlDelayMs: 0 };
  try {
    const res = await fetch(`${origin}/robots.txt`, {
      method: 'GET',
      signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
      headers: {
        'User-Agent': 'LectureMindResearchBot/1.0',
        Accept: 'text/plain,*/*;q=0.8'
      }
    });

    if (res.ok) {
      const text = await res.text();
      policy = parseRobotsTxt(text.slice(0, 64 * 1024));
    }
  } catch (err) {
    logger.debug(`[Robots] Could not fetch ${origin}/robots.txt: ${err.message}`);
  }

  if (robotsCache.size >= 100) {
    const oldest = robotsCache.keys().next().value;
    if (oldest) robotsCache.delete(oldest);
  }
  robotsCache.set(origin, { fetchedAt: Date.now(), policy });
  return policy;
}

/**
 * Checks whether a URL path is permitted by the parsed robots.txt policy.
 * @param {string} targetUrl
 * @param {{allow: string[], disallow: string[]}} policy
 * @returns {boolean}
 */
export function isUrlAllowedByRobots(targetUrl, policy) {
  if (!policy || (!policy.disallow?.length && !policy.allow?.length)) return true;

  let pathname = '/';
  try {
    const parsed = new URL(targetUrl);
    pathname = parsed.pathname + (parsed.search || '');
  } catch {
    return false;
  }

  const matchesPrefix = (rule, pathStr) => {
    if (rule === '/') return true;
    const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    try {
      return new RegExp(`^${escaped}`).test(pathStr);
    } catch {
      return pathStr.startsWith(rule.replace(/\*/g, ''));
    }
  };

  let longestAllow = -1;
  for (const rule of policy.allow || []) {
    if (matchesPrefix(rule, pathname) && rule.length > longestAllow) {
      longestAllow = rule.length;
    }
  }

  let longestDisallow = -1;
  for (const rule of policy.disallow || []) {
    if (matchesPrefix(rule, pathname) && rule.length > longestDisallow) {
      longestDisallow = rule.length;
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
}
