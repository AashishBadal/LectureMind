import dns from 'dns/promises';
import net from 'net';
import { generateWithRetry } from './gemini/index.js';
import { logger } from '../utils/logger.js';
import { createSpaSession } from './spaRenderer.service.js';

const FETCH_TIMEOUT_MS = 12000;
const SITEMAP_TIMEOUT_MS = 3500;
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024; // 3 MB
const MAX_TOTAL_CONTENT_CHARS = 45000;
const MAX_PAGE_CHARS = 12000;
const MAX_CRAWL_PAGES = 10;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_CACHE_ENTRIES = 100;

const pageCache = new Map();

const IGNORED_EXTENSIONS = new Set([
  '.pdf', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico',
  '.mp4', '.mp3', '.wav', '.avi', '.mov', '.zip', '.tar', '.gz', '.rar',
  '.css', '.js', '.mjs', '.json', '.xml', '.woff', '.woff2', '.ttf', '.eot',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'
]);

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when',
  'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'to', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'should', 'can', 'could', 'may',
  'me', 'my', 'we', 'our', 'you', 'your', 'it', 'its', 'this', 'that',
  'what', 'which', 'who', 'whom', 'where', 'why', 'how', 'all', 'any',
  'give', 'tell', 'show', 'find', 'get', 'list', 'extract', 'explain',
  'summarize', 'summary', 'info', 'information', 'details', 'about', 'website', 'page', 'site'
]);

/**
 * Checks whether an IPv4 or IPv6 address is private, loopback, or link-local.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  const normalized = ip.replace(/^::ffff:/i, '');

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    const lower = normalized.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // Unique local
    if (lower.startsWith('fe80')) return true; // Link-local
    return false;
  }

  return true;
}

/**
 * Validates and normalizes a user-supplied website URL and guards against SSRF.
 * @param {string} rawUrl
 * @returns {Promise<URL>}
 */
export async function validatePublicUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    const err = new Error('Please provide a valid website URL.');
    err.status = 400;
    throw err;
  }

  let candidate = rawUrl.trim();
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    const err = new Error('Invalid URL format. Please enter a valid http or https URL.');
    err.status = 400;
    throw err;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const err = new Error('Only http and https URLs are supported.');
    err.status = 400;
    throw err;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    const err = new Error('Local or internal network URLs are not allowed.');
    err.status = 400;
    throw err;
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      const err = new Error('Private or reserved IP addresses are not allowed.');
      err.status = 400;
      throw err;
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
      const err = new Error('The target hostname resolves to a restricted IP address.');
      err.status = 400;
      throw err;
    }
  } catch (err) {
    if (err.status) throw err;
    const dnsErr = new Error(`Could not resolve website domain "${hostname}". Please check the URL.`);
    dnsErr.status = 400;
    throw dnsErr;
  }

  return parsed;
}

/**
 * Decodes common HTML entities into plain text characters.
 * @param {string} text
 * @returns {string}
 */
function decodeHtmlEntities(text) {
  if (!text) return '';
  const named = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&mdash;': '—',
    '&ndash;': '–',
    '&hellip;': '…',
    '&copy;': '©',
    '&reg;': '®'
  };

  return text
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|mdash|ndash|hellip|copy|reg);/gi, (m) => named[m.toLowerCase()] || m)
    .replace(/&#(\d+);/g, (_, code) => {
      const num = Number(code);
      return Number.isFinite(num) && num > 0 && num < 0x10ffff ? String.fromCodePoint(num) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const num = parseInt(hex, 16);
      return Number.isFinite(num) && num > 0 && num < 0x10ffff ? String.fromCodePoint(num) : '';
    });
}

/**
 * Checks if two hostnames belong to the same site (handling www. prefix).
 */
function isSameSiteHost(hostA, hostB) {
  const norm = (h) => h.toLowerCase().replace(/^www\./, '');
  return norm(hostA) === norm(hostB);
}

/**
 * Normalizes a candidate URL string against a base URL, stripping hash fragments.
 * Returns null for external, non-HTTP, or binary asset URLs.
 */
export function normalizeInternalLink(href, baseUrl) {
  if (!href || typeof href !== 'string') return null;
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('javascript:')
  ) {
    return null;
  }

  let resolved;
  try {
    resolved = new URL(trimmed, baseUrl);
  } catch {
    return null;
  }

  if (!['http:', 'https:'].includes(resolved.protocol)) return null;
  if (!isSameSiteHost(resolved.hostname, baseUrl.hostname)) return null;

  resolved.hash = '';
  const pathnameLower = resolved.pathname.toLowerCase();
  for (const ext of IGNORED_EXTENSIONS) {
    if (pathnameLower.endsWith(ext)) return null;
  }

  // Normalize trailing slash (keep '/' for root)
  if (resolved.pathname.length > 1 && resolved.pathname.endsWith('/')) {
    resolved.pathname = resolved.pathname.slice(0, -1);
  }

  return resolved.toString();
}

/**
 * Extracts internal <a href="..."> links and their anchor text from raw HTML.
 * @param {string} html
 * @param {string} pageUrl
 * @returns {Array<{url: string, text: string}>}
 */
function extractInternalLinks(html, pageUrl) {
  if (!html) return [];
  let baseUrl;
  try {
    baseUrl = new URL(pageUrl);
  } catch {
    return [];
  }

  const linkMap = new Map();
  const anchorRegex = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[1] ?? match[2] ?? match[3] ?? '';
    const normalized = normalizeInternalLink(rawHref, baseUrl);
    if (!normalized) continue;

    const rawText = match[4]
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const text = decodeHtmlEntities(rawText).slice(0, 140);

    const existing = linkMap.get(normalized);
    if (!existing || (text && text.length > existing.text.length)) {
      linkMap.set(normalized, { url: normalized, text });
    }
  }

  return Array.from(linkMap.values());
}

/**
 * Extracts title, meta description, clean readable text, and internal links from HTML.
 * @param {string} html
 * @param {string} fallbackUrl
 */
function extractFromHtml(html, fallbackUrl) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);

  const rawTitle = (titleMatch?.[1] || ogTitleMatch?.[1] || '').trim();
  const title = decodeHtmlEntities(rawTitle.replace(/\s+/g, ' ')) || fallbackUrl;
  const description = decodeHtmlEntities((descMatch?.[1] || '').trim().replace(/\s+/g, ' '));
  const links = extractInternalLinks(html, fallbackUrl);

  // Remove non-content blocks
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Preserve basic structure with newlines around block elements
  cleaned = cleaned
    .replace(/<\/(p|div|section|article|header|footer|aside|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  cleaned = decodeHtmlEntities(cleaned)
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    title,
    description,
    content: cleaned,
    links
  };
}

/**
 * Reads a fetch Response body up to MAX_RESPONSE_BYTES.
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readResponseTextLimited(response) {
  if (!response.body) {
    return await response.text();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let totalBytes = 0;
  let result = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      result += decoder.decode(value.subarray(0, MAX_RESPONSE_BYTES - (totalBytes - value.byteLength)), { stream: false });
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel errors
      }
      break;
    }
    result += decoder.decode(value, { stream: true });
  }

  result += decoder.decode();
  return result;
}

/**
 * Fetches and extracts a single public page (with short TTL cache).
 * @param {string} rawUrl
 * @param {number} [timeoutMs]
 */
export async function fetchWebsiteContent(rawUrl, timeoutMs = FETCH_TIMEOUT_MS) {
  const parsedUrl = await validatePublicUrl(rawUrl);
  const normalizedUrl = parsedUrl.toString();

  const cached = pageCache.get(normalizedUrl);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }

  let response;
  try {
    response = await fetch(normalizedUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      const err = new Error('The website took too long to respond (timed out).');
      err.status = 504;
      throw err;
    }
    const err = new Error(`Failed to connect to the website: ${error.message}`);
    err.status = 502;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`Website returned HTTP ${response.status} (${response.statusText || 'Error'}).`);
    err.status = response.status >= 400 && response.status < 500 ? 400 : 502;
    throw err;
  }

  const finalUrl = response.url || normalizedUrl;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isTextLike =
    !contentType ||
    contentType.includes('text/') ||
    contentType.includes('application/json') ||
    contentType.includes('application/xml') ||
    contentType.includes('application/xhtml+xml');

  if (!isTextLike) {
    const err = new Error(`Unsupported content type "${contentType}". Only web pages and text/JSON documents are supported.`);
    err.status = 400;
    throw err;
  }

  const rawText = await readResponseTextLimited(response);
  let title = finalUrl;
  let description = '';
  let content = '';
  let links = [];

  if (contentType.includes('html') || contentType.includes('xhtml') || /<html[\s>]/i.test(rawText.slice(0, 500))) {
    const extracted = extractFromHtml(rawText, finalUrl);
    title = extracted.title;
    description = extracted.description;
    content = extracted.content;
    links = extracted.links;
  } else {
    content = rawText.trim();
  }

  if (!content || content.length < 40) {
    const err = new Error('Could not extract readable text from this website. It may require JavaScript rendering or block automated access.');
    err.status = 422;
    throw err;
  }

  const data = {
    url: finalUrl,
    title,
    description,
    content,
    contentLength: content.length,
    links
  };

  if (pageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey) pageCache.delete(oldestKey);
  }
  pageCache.set(normalizedUrl, { fetchedAt: Date.now(), data });
  if (finalUrl !== normalizedUrl) {
    pageCache.set(finalUrl, { fetchedAt: Date.now(), data });
  }

  return { ...data, cached: false };
}

/**
 * Attempts a quick fetch of /sitemap.xml to discover additional internal routes.
 * Never throws; returns [] on any failure.
 */
export async function fetchSitemapLinks(entryUrl) {
  try {
    const origin = new URL(entryUrl).origin;
    const sitemapUrl = `${origin}/sitemap.xml`;
    const res = await fetch(sitemapUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(SITEMAP_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LectureMindBot/1.0)',
        Accept: 'application/xml,text/xml,*/*;q=0.8'
      }
    });
    if (!res.ok) return [];
    const xml = await readResponseTextLimited(res);
    const locs = [];
    const locRegex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    let m;
    const baseUrl = new URL(entryUrl);
    while ((m = locRegex.exec(xml)) !== null && locs.length < 80) {
      const normalized = normalizeInternalLink(decodeHtmlEntities(m[1]), baseUrl);
      if (normalized) {
        const pathLabel = new URL(normalized).pathname.replace(/[-_/]+/g, ' ').trim();
        locs.push({ url: normalized, text: pathLabel });
      }
    }
    return locs;
  } catch {
    return [];
  }
}

/**
 * Extracts meaningful lowercase keywords from the user's prompt.
 */
export function extractPromptKeywords(prompt) {
  const words = (prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  const expanded = new Set(words);
  for (const w of words) {
    // Simple singular/plural normalization so "courses" matches "/course" and vice versa
    if (w.endsWith('s') && w.length > 3) expanded.add(w.slice(0, -1));
    if (!w.endsWith('s')) expanded.add(`${w}s`);
  }
  return Array.from(expanded);
}

/**
 * Scores an internal link by how relevant its URL path and anchor text are to the user's prompt.
 */
function scoreLink(link, keywords) {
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

  // Mild preference for clean, shallow informational routes over deep/query/login routes
  const depth = pathname.split('/').filter(Boolean).length;
  if (depth >= 1 && depth <= 2) score += 2;
  if (link.url.includes('?')) score -= 3;
  if (/\/(login|signin|signup|register|cart|checkout|wp-admin|feed)\b/i.test(pathname)) score -= 20;

  return score;
}

/**
 * Crawls the entry URL plus the most relevant accessible internal routes on the site.
 * Automatically falls back to headless browser rendering if the site is a client-side SPA.
 * @param {string} entryUrl
 * @param {string} prompt
 */
export async function crawlWebsiteForPrompt(entryUrl, prompt) {
  let entryPage = await fetchWebsiteContent(entryUrl);
  const keywords = extractPromptKeywords(prompt);

  const visitedUrls = new Set([entryPage.url]);
  try {
    visitedUrls.add((await validatePublicUrl(entryUrl)).toString());
  } catch {
    // ignore
  }

  let spaSession = null;

  try {
    // Detect client-side SPA shell (very little static text) and render via headless browser if available
    if (entryPage.content.length < 500 && !entryPage.cached) {
      logger.info(`[WebExtractor] Detected low static text (${entryPage.content.length} chars) on ${entryPage.url}; trying SPA renderer...`);
      try {
        spaSession = await createSpaSession();
        if (spaSession) {
          const rendered = await spaSession.renderPage(entryPage.url, 3500);
          if (rendered && rendered.text && rendered.text.trim().length > entryPage.content.length) {
            const baseUrl = new URL(rendered.finalUrl || entryPage.url);
            const renderedLinks = (rendered.links || [])
              .map((l) => {
                const norm = normalizeInternalLink(l.href, baseUrl);
                return norm ? { url: norm, text: l.text || '' } : null;
              })
              .filter(Boolean);

            entryPage = {
              url: rendered.finalUrl || entryPage.url,
              title: rendered.title || entryPage.title,
              description: rendered.description || entryPage.description,
              content: rendered.text.trim(),
              contentLength: rendered.text.trim().length,
              links: renderedLinks,
              cached: false
            };
            pageCache.set(entryPage.url, { fetchedAt: Date.now(), data: entryPage });
          }
        }
      } catch (spaErr) {
        logger.warn(`[WebExtractor] SPA renderer fallback failed: ${spaErr.message}`);
        if (spaSession) {
          await spaSession.close().catch(() => {});
          spaSession = null;
        }
      }
    }

    const collectedPages = [{ ...entryPage, score: 100 }];

    // Gather candidate links from entry page + sitemap.xml
    const sitemapLinks = await fetchSitemapLinks(entryPage.url);
    const candidateMap = new Map();

    for (const link of [...(entryPage.links || []), ...sitemapLinks]) {
      if (visitedUrls.has(link.url)) continue;
      const existing = candidateMap.get(link.url);
      if (!existing || link.text.length > existing.text.length) {
        candidateMap.set(link.url, link);
      }
    }

    const rankCandidates = () =>
      Array.from(candidateMap.values())
        .filter((l) => !visitedUrls.has(l.url))
        .map((l) => ({ ...l, score: scoreLink(l, keywords) }))
        .sort((a, b) => b.score - a.score);

    const fetchPageSmart = async (targetUrl, timeoutMs = 9000) => {
      const cached = pageCache.get(targetUrl);
      if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return { ...cached.data, cached: true };
      }

      if (spaSession) {
        await validatePublicUrl(targetUrl);
        const rendered = await spaSession.renderPage(targetUrl, 2500);
        if (rendered && rendered.text && rendered.text.trim().length >= 40) {
          const baseUrl = new URL(rendered.finalUrl || targetUrl);
          const renderedLinks = (rendered.links || [])
            .map((l) => {
              const norm = normalizeInternalLink(l.href, baseUrl);
              return norm ? { url: norm, text: l.text || '' } : null;
            })
            .filter(Boolean);

          const pageData = {
            url: rendered.finalUrl || targetUrl,
            title: rendered.title || targetUrl,
            description: rendered.description || '',
            content: rendered.text.trim(),
            contentLength: rendered.text.trim().length,
            links: renderedLinks
          };
          pageCache.set(targetUrl, { fetchedAt: Date.now(), data: pageData });
          return { ...pageData, cached: false };
        }
      }

      return await fetchWebsiteContent(targetUrl, timeoutMs);
    };

    // Wave 1: fetch top 5 most relevant internal routes
    const wave1Targets = rankCandidates().slice(0, spaSession ? 4 : 5);
    if (wave1Targets.length > 0) {
      const wave1Results = await Promise.allSettled(
        wave1Targets.map(async (target) => {
          visitedUrls.add(target.url);
          const page = await fetchPageSmart(target.url, 9000);
          return { ...page, score: target.score };
        })
      );

      for (const res of wave1Results) {
        if (res.status === 'fulfilled' && res.value) {
          collectedPages.push(res.value);
          for (const subLink of res.value.links || []) {
            if (!visitedUrls.has(subLink.url) && !candidateMap.has(subLink.url)) {
              candidateMap.set(subLink.url, subLink);
            }
          }
        }
      }
    }

    // Wave 2: fetch up to remaining MAX_CRAWL_PAGES from newly discovered high-scoring sub-routes
    const maxPages = spaSession ? 6 : MAX_CRAWL_PAGES;
    const remainingSlots = maxPages - collectedPages.length;
    if (remainingSlots > 0) {
      const wave2Targets = rankCandidates()
        .filter((c) => c.score > 0 || collectedPages.length < 4)
        .slice(0, remainingSlots);

      if (wave2Targets.length > 0) {
        const wave2Results = await Promise.allSettled(
          wave2Targets.map(async (target) => {
            visitedUrls.add(target.url);
            const page = await fetchPageSmart(target.url, 8000);
            return { ...page, score: target.score };
          })
        );

        for (const res of wave2Results) {
          if (res.status === 'fulfilled' && res.value) {
            collectedPages.push(res.value);
          }
        }
      }
    }

    // Sort pages so highest-scoring / most relevant subpages appear clearly, keeping entry page first
    const [firstPage, ...subPages] = collectedPages;
    subPages.sort((a, b) => b.score - a.score);
    const orderedPages = [firstPage, ...subPages];

    // Combine page contents within MAX_TOTAL_CONTENT_CHARS budget
    const combinedSections = [];
    let totalChars = 0;

    for (let i = 0; i < orderedPages.length; i++) {
      const p = orderedPages[i];
      const remaining = MAX_TOTAL_CONTENT_CHARS - totalChars;
      if (remaining <= 400) break;

      const perPageLimit = Math.min(MAX_PAGE_CHARS, remaining);
      const snippet = p.content.length > perPageLimit
        ? `${p.content.slice(0, perPageLimit)}\n[Page truncated]`
        : p.content;

      const header = `=== PAGE ${i + 1}: ${p.title} | ${p.url} ===`;
      combinedSections.push(`${header}\n${snippet}`);
      totalChars += header.length + snippet.length + 2;
    }

    return {
      entryUrl: entryPage.url,
      title: entryPage.title,
      description: entryPage.description,
      combinedContent: combinedSections.join('\n\n'),
      totalContentLength: orderedPages.reduce((sum, p) => sum + p.contentLength, 0),
      pagesVisited: orderedPages.map((p) => ({ url: p.url, title: p.title })),
      cached: orderedPages.every((p) => p.cached)
    };
  } finally {
    if (spaSession) {
      await spaSession.close().catch(() => {});
    }
  }
}

/**
 * Crawls accessible routes on the website and uses AI to extract the requested information.
 * @param {object} params
 * @param {string} params.url
 * @param {string} params.prompt
 * @param {Array<{role: string, content: string}>} [params.history]
 */
export async function queryWebsiteWithAi({ url, prompt, history = [] }) {
  const site = await crawlWebsiteForPrompt(url, prompt);

  const safeHistory = Array.isArray(history)
    ? history
        .slice(-8)
        .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
        .map((m) => `${m.role === 'user' ? 'User' : 'AI'}: ${m.content.trim().slice(0, 1500)}`)
        .join('\n')
    : '';

  const systemInstruction = `You are LectureMind's Web Information Extractor AI.
Your job is to read the extracted content from the website's pages (including sub-routes like /courses, /programs, /about, etc.) and give the user the exact information they asked for.

Rules:
1. Base your answer strictly on the extracted website content provided below.
2. Synthesize relevant details across all visited pages and mention the source page URL when helpful.
3. If the requested information is not present in any of the visited pages, clearly state that it was not found—do not invent or guess facts.
4. Structure your response cleanly using Markdown (headings, bullet points, bold key terms, or tables when helpful).
5. Be thorough, accurate, and directly address what the user asked for.`;

  const aiPrompt = `Website: ${site.title} (${site.entryUrl})
Pages Visited (${site.pagesVisited.length}): ${site.pagesVisited.map((p) => p.url).join(', ')}
${site.description ? `Meta Description: ${site.description}\n` : ''}
--- EXTRACTED WEBSITE CONTENT START ---
${site.combinedContent}
--- EXTRACTED WEBSITE CONTENT END ---
${safeHistory ? `\nPrevious Conversation About This Website:\n${safeHistory}\n` : ''}
User Request: ${prompt.trim().slice(0, 3000)}`;

  logger.info(
    `[WebExtractor] Querying AI for ${site.entryUrl} (${site.pagesVisited.length} pages, ${site.combinedContent.length} chars sent)`
  );

  const aiRes = await generateWithRetry(
    {
      systemInstruction,
      jsonMode: false,
      temperature: 0.2,
      maxOutputTokens: 3500
    },
    aiPrompt
  );

  const answer = aiRes?.response?.text()?.trim();
  if (!answer) {
    throw new Error('AI returned an empty response for this website.');
  }

  return {
    answer,
    source: {
      url: site.entryUrl,
      title: site.title,
      description: site.description,
      contentLength: site.totalContentLength,
      pageCount: site.pagesVisited.length,
      pagesVisited: site.pagesVisited,
      cached: site.cached
    }
  };
}
