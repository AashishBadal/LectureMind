import zlib from 'zlib';
import { logger } from '../../utils/logger.js';

const MAX_PDF_BYTES = 4 * 1024 * 1024; // 4 MB cap

/**
 * Decodes PDF literal strings inside BT...ET text blocks.
 */
function extractTextFromPdfStream(streamText) {
  const parts = [];
  // Match Tj and TJ operators
  const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  let m;
  while ((m = tjRegex.exec(streamText)) !== null) {
    parts.push(
      m[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\')
    );
  }

  const tjArrayRegex = /\[([^\]]+)\]\s*TJ/g;
  while ((m = tjArrayRegex.exec(streamText)) !== null) {
    const inner = m[1];
    const strRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let s;
    let line = '';
    while ((s = strRegex.exec(inner)) !== null) {
      line += s[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
    }
    if (line.trim()) parts.push(line);
  }

  return parts.join(' ');
}

/**
 * Extracts readable text from a PDF buffer (supports uncompressed & FlateDecode text PDFs).
 * Returns empty string if the PDF is encrypted or image-only/scanned.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function extractTextFromPdfBuffer(buffer) {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_PDF_BYTES) {
    return '';
  }

  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF-')) {
    return '';
  }

  if (raw.includes('/Encrypt')) {
    return '';
  }

  const extractedChunks = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;

  while ((match = streamRegex.exec(raw)) !== null && extractedChunks.length < 300) {
    const streamData = match[1];
    const streamStartIdx = match.index;
    const dictHeader = raw.slice(Math.max(0, streamStartIdx - 250), streamStartIdx);

    let decoded = streamData;
    if (dictHeader.includes('/FlateDecode')) {
      try {
        const compressedBuf = Buffer.from(streamData, 'latin1');
        decoded = zlib.inflateSync(compressedBuf).toString('latin1');
      } catch {
        continue;
      }
    }

    if (decoded.includes('Tj') || decoded.includes('TJ')) {
      const text = extractTextFromPdfStream(decoded);
      if (text.trim()) {
        extractedChunks.push(text);
      }
    }
  }

  return extractedChunks
    .join('\n')
    .replace(/[^\x20-\x7E\n\r\t]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fetches a publicly accessible PDF URL and extracts readable text.
 * @param {string} url
 * @param {number} [timeoutMs]
 * @param {number} [maxBytes]
 */
export async function fetchAndExtractPdf(url, timeoutMs = 12000, maxBytes = MAX_PDF_BYTES) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'LectureMindResearchBot/1.0',
        Accept: 'application/pdf,*/*;q=0.8'
      }
    });

    if (!res.ok) {
      return { ok: false, error: `PDF returned HTTP ${res.status}` };
    }

    const contentLengthHeader = Number(res.headers.get('content-length') || 0);
    if (contentLengthHeader > maxBytes) {
      return { ok: false, error: 'PDF exceeds maximum allowed document size.' };
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) {
      return { ok: false, error: 'PDF exceeds maximum allowed document size.' };
    }

    const text = extractTextFromPdfBuffer(Buffer.from(arrayBuffer));
    if (!text || text.length < 40) {
      return {
        ok: false,
        error: 'PDF did not contain extractable text (it may be scanned or encrypted).'
      };
    }

    const filename = url.split('/').pop()?.split('?')[0] || 'Document.pdf';
    return {
      ok: true,
      url: res.url || url,
      title: decodeURIComponent(filename),
      content: text,
      contentLength: text.length
    };
  } catch (err) {
    logger.debug(`[PdfExtractor] Failed for ${url}: ${err.message}`);
    return { ok: false, error: err.message };
  }
}
