import {
  validatePublicUrl,
  fetchWebsiteContent,
  extractPromptKeywords,
  normalizeInternalLink,
  fetchSitemapLinks
} from '../webExtractor.service.js';
import { createSpaSession } from '../spaRenderer.service.js';
import { getRobotsPolicy, isUrlAllowedByRobots } from './robots.service.js';
import { fetchAndExtractPdf } from './pdfExtractor.service.js';
import { logger } from '../../utils/logger.js';

const DEFAULT_CRAWL_CONFIG = {
  maxPagesPerSite: 6,
  maxDepth: 2,
  timeoutMs: 12000,
  maxDocSizeBytes: 3 * 1024 * 1024
};

const MAX_TOTAL_CHARS_PER_SITE = 42000;
const MAX_CHARS_PER_PAGE = 9000;

/**
 * Normalizes and clamps user-provided crawl configuration.
 */
export function normalizeCrawlConfig(raw = {}) {
  const clamp = (val, min, max, fallback) => {
    const num = Number(val);
    return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback;
  };

  return {
    maxPagesPerSite: clamp(raw.maxPagesPerSite, 1, 15, DEFAULT_CRAWL_CONFIG.maxPagesPerSite),
    maxDepth: clamp(raw.maxDepth, 1, 3, DEFAULT_CRAWL_CONFIG.maxDepth),
    timeoutMs: clamp(raw.timeoutMs, 4000, 25000, DEFAULT_CRAWL_CONFIG.timeoutMs),
    maxDocSizeBytes: clamp(raw.maxDocSizeBytes, 512 * 1024, 8 * 1024 * 1024, DEFAULT_CRAWL_CONFIG.maxDocSizeBytes)
  };
}

/**
 * Sanitizes untrusted website text to reduce prompt injection risk.
 */
export function sanitizeUntrustedText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/===\s*PAGE\s+\d+/gi, '--- PAGE')
    .replace(/---\s*(EXTRACTED|SYSTEM|INSTRUCTION)/gi, '--- $1')
    .trim();
}

/**
 * Extracts PDF links from raw/rendered anchor lists on the same site.
 */
function extractPdfLinksFromHtml(links = [], baseUrl) {
  const pdfs = [];
  for (const link of links) {
    if (!link?.href && !link?.url) continue;
    try {
      const resolved = new URL(link.href || link.url, baseUrl);
      if (resolved.pathname.toLowerCase().endsWith('.pdf')) {
        pdfs.push({ url: resolved.toString(), text: link.text || 'PDF Document', isPdf: true });
      }
    } catch {
      // ignore invalid URLs
    }
  }
  return pdfs;
}

/**
 * Scores a candidate URL/link against the research goal keywords.
 */
function scoreCandidate(link, keywords) {
  let pathname = '';
  try {
    pathname = new URL(link.url).pathname.toLowerCase();
  } catch {
    return 0;
  }

  const text = (link.text || '').toLowerCase();
  let score = 0;

  for (const kw of keywords) {
    if (pathname.includes(kw)) score += 12;
    if (text.includes(kw)) score += 10;
  }

  // Boost common high-value informational routes
  if (/\/(course|courses|program|programs|academic|admission|admissions|fee|fees|tuition|scholarship|financial|aid|about|service|services|pricing|faq|policy|curriculum)\b/i.test(pathname)) {
    score += 4;
  }

  const depth = pathname.split('/').filter(Boolean).length;
  if (depth >= 1 && depth <= 2) score += 2;
  if (link.url.includes('?')) score -= 3;
  if (/\/(login|signin|signup|register|cart|checkout|wp-admin|feed|privacy-policy|cookie)\b/i.test(pathname)) {
    score -= 20;
  }

  return score;
}

/**
 * Crawls a single website independently according to crawlConfig and robots.txt.
 * Never throws for unreachable sites; returns an accessible=false summary instead.
 */
export async function crawlSingleWebsite(rawUrl, researchGoal, rawCrawlConfig = {}) {
  const config = normalizeCrawlConfig(rawCrawlConfig);
  const keywords = extractPromptKeywords(researchGoal);

  let parsedEntry;
  try {
    parsedEntry = await validatePublicUrl(rawUrl);
  } catch (err) {
    return {
      inputUrl: rawUrl,
      entryUrl: rawUrl,
      siteName: rawUrl,
      description: '',
      accessible: false,
      error: err.message,
      crawlComplete: false,
      pagesScanned: 0,
      pagesFailed: 1,
      robotsBlockedCount: 0,
      totalContentLength: 0,
      pages: [],
      combinedContent: ''
    };
  }

  const normalizedEntryUrl = parsedEntry.toString();
  const robotsPolicy = await getRobotsPolicy(normalizedEntryUrl);

  if (!isUrlAllowedByRobots(normalizedEntryUrl, robotsPolicy)) {
    return {
      inputUrl: rawUrl,
      entryUrl: normalizedEntryUrl,
      siteName: parsedEntry.hostname,
      description: '',
      accessible: false,
      error: 'Access to the entry URL is disallowed by the website\'s robots.txt policy.',
      crawlComplete: false,
      pagesScanned: 0,
      pagesFailed: 0,
      robotsBlockedCount: 1,
      totalContentLength: 0,
      pages: [],
      combinedContent: ''
    };
  }

  let entryPage;
  try {
    entryPage = await fetchWebsiteContent(normalizedEntryUrl, config.timeoutMs);
  } catch (err) {
    return {
      inputUrl: rawUrl,
      entryUrl: normalizedEntryUrl,
      siteName: parsedEntry.hostname,
      description: '',
      accessible: false,
      error: err.message,
      crawlComplete: false,
      pagesScanned: 0,
      pagesFailed: 1,
      robotsBlockedCount: 0,
      totalContentLength: 0,
      pages: [],
      combinedContent: ''
    };
  }

  let spaSession = null;
  const visitedUrls = new Set([entryPage.url, normalizedEntryUrl]);
  let pagesFailed = 0;
  let robotsBlockedCount = 0;
  let hitLimit = false;

  try {
    // SPA fallback if static HTML has very little readable text
    if (entryPage.content.length < 500) {
      try {
        spaSession = await createSpaSession();
        if (spaSession) {
          const rendered = await spaSession.renderPage(entryPage.url, 3200);
          if (rendered && rendered.text && rendered.text.trim().length > entryPage.content.length) {
            const baseUrl = new URL(rendered.finalUrl || entryPage.url);
            const renderedLinks = (rendered.links || [])
              .map((l) => {
                const norm = normalizeInternalLink(l.href, baseUrl);
                return norm ? { url: norm, text: l.text || '' } : null;
              })
              .filter(Boolean);

            const pdfLinks = extractPdfLinksFromHtml(rendered.links || [], baseUrl);

            entryPage = {
              url: rendered.finalUrl || entryPage.url,
              title: rendered.title || entryPage.title,
              description: rendered.description || entryPage.description,
              content: rendered.text.trim(),
              contentLength: rendered.text.trim().length,
              links: [...renderedLinks, ...pdfLinks],
              cached: false
            };
          }
        }
      } catch (spaErr) {
        logger.warn(`[Crawler] SPA fallback failed for ${entryPage.url}: ${spaErr.message}`);
        if (spaSession) {
          await spaSession.close().catch(() => {});
          spaSession = null;
        }
      }
    }

    const collectedPages = [
      {
        url: entryPage.url,
        title: entryPage.title,
        content: sanitizeUntrustedText(entryPage.content),
        contentLength: entryPage.contentLength,
        contentType: 'html',
        depth: 0,
        score: 100
      }
    ];

    const candidateMap = new Map();
    const sitemapLinks = await fetchSitemapLinks(entryPage.url);

    const addCandidates = (links, depth) => {
      for (const link of links || []) {
        if (!link?.url || visitedUrls.has(link.url)) continue;
        if (!isUrlAllowedByRobots(link.url, robotsPolicy)) {
          robotsBlockedCount++;
          continue;
        }
        const existing = candidateMap.get(link.url);
        if (!existing || (link.text || '').length > (existing.text || '').length) {
          candidateMap.set(link.url, { ...link, depth });
        }
      }
    };

    addCandidates(entryPage.links, 1);
    addCandidates(sitemapLinks, 1);

    const fetchTarget = async (target) => {
      await validatePublicUrl(target.url);

      if (target.isPdf || target.url.toLowerCase().endsWith('.pdf')) {
        const pdfRes = await fetchAndExtractPdf(target.url, config.timeoutMs, config.maxDocSizeBytes);
        if (!pdfRes.ok) {
          throw new Error(pdfRes.error || 'PDF extraction failed');
        }
        return {
          url: pdfRes.url,
          title: pdfRes.title,
          content: sanitizeUntrustedText(pdfRes.content),
          contentLength: pdfRes.contentLength,
          contentType: 'pdf',
          depth: target.depth,
          score: target.score,
          links: []
        };
      }

      if (spaSession) {
        const rendered = await spaSession.renderPage(target.url, 2500);
        if (rendered && rendered.text && rendered.text.trim().length >= 40) {
          const baseUrl = new URL(rendered.finalUrl || target.url);
          const renderedLinks = (rendered.links || [])
            .map((l) => {
              const norm = normalizeInternalLink(l.href, baseUrl);
              return norm ? { url: norm, text: l.text || '' } : null;
            })
            .filter(Boolean);
          const pdfLinks = extractPdfLinksFromHtml(rendered.links || [], baseUrl);

          return {
            url: rendered.finalUrl || target.url,
            title: rendered.title || target.url,
            content: sanitizeUntrustedText(rendered.text.trim()),
            contentLength: rendered.text.trim().length,
            contentType: 'html',
            depth: target.depth,
            score: target.score,
            links: [...renderedLinks, ...pdfLinks]
          };
        }
      }

      const page = await fetchWebsiteContent(target.url, config.timeoutMs);
      return {
        url: page.url,
        title: page.title,
        content: sanitizeUntrustedText(page.content),
        contentLength: page.contentLength,
        contentType: 'html',
        depth: target.depth,
        score: target.score,
        links: page.links || []
      };
    };

    // Breadth-first / score-prioritized wave crawl up to maxDepth & maxPagesPerSite
    for (let depth = 1; depth <= config.maxDepth; depth++) {
      const remainingSlots = config.maxPagesPerSite - collectedPages.length;
      if (remainingSlots <= 0) {
        if (candidateMap.size > 0) hitLimit = true;
        break;
      }

      const batch = Array.from(candidateMap.values())
        .filter((c) => !visitedUrls.has(c.url) && c.depth <= depth)
        .map((c) => ({ ...c, score: scoreCandidate(c, keywords) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.min(remainingSlots, spaSession ? 3 : 4));

      if (batch.length === 0) break;

      if (robotsPolicy.crawlDelayMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(robotsPolicy.crawlDelayMs, 1500)));
      }

      const results = await Promise.allSettled(
        batch.map(async (target) => {
          visitedUrls.add(target.url);
          candidateMap.delete(target.url);
          return await fetchTarget(target);
        })
      );

      for (const res of results) {
        if (res.status === 'fulfilled' && res.value) {
          const { links, ...pageRecord } = res.value;
          collectedPages.push(pageRecord);
          if (depth + 1 <= config.maxDepth) {
            addCandidates(links, depth + 1);
          }
        } else {
          pagesFailed++;
        }
      }
    }

    if (candidateMap.size > 0 || collectedPages.length >= config.maxPagesPerSite) {
      hitLimit = true;
    }

    // Sort subpages by relevance score while keeping entry page first
    const [firstPage, ...subPages] = collectedPages;
    subPages.sort((a, b) => b.score - a.score);
    const orderedPages = [firstPage, ...subPages];

    const combinedSections = [];
    let totalChars = 0;
    for (let i = 0; i < orderedPages.length; i++) {
      const p = orderedPages[i];
      const remaining = MAX_TOTAL_CHARS_PER_SITE - totalChars;
      if (remaining <= 400) break;

      const limit = Math.min(MAX_CHARS_PER_PAGE, remaining);
      const snippet = p.content.length > limit ? `${p.content.slice(0, limit)}\n[Page truncated]` : p.content;
      const header = `--- PAGE ${i + 1} (${p.contentType.toUpperCase()}): ${p.title} | URL: ${p.url} ---`;
      combinedSections.push(`${header}\n${snippet}`);
      totalChars += header.length + snippet.length + 2;
    }

    return {
      inputUrl: rawUrl,
      entryUrl: entryPage.url,
      siteName: entryPage.title || parsedEntry.hostname,
      description: entryPage.description || '',
      accessible: true,
      error: null,
      crawlComplete: !hitLimit && pagesFailed === 0,
      pagesScanned: orderedPages.length,
      pagesFailed,
      robotsBlockedCount,
      totalContentLength: orderedPages.reduce((sum, p) => sum + p.contentLength, 0),
      pages: orderedPages.map(({ url, title, contentType, depth, contentLength }) => ({
        url,
        title,
        contentType,
        depth,
        contentLength
      })),
      combinedContent: combinedSections.join('\n\n')
    };
  } finally {
    if (spaSession) {
      await spaSession.close().catch(() => {});
    }
  }
}
