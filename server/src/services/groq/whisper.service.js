import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import ffmpegPath from 'ffmpeg-static';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

const execFileAsync = promisify(execFile);

const GROQ_TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const CHUNK_DURATION_SECONDS = 900; // 15-min mono 64kbps MP3 ≈ 7 MB (well under Groq's 25 MB limit)
const MAX_DIRECT_BYTES = 20 * 1024 * 1024; // 20 MB

/**
 * Detects audio duration in seconds using ffmpeg-static stderr output.
 * Useful when music-metadata fails on VBR MP3 or streamed WebM files.
 * @param {string} filePath
 * @returns {Promise<number|null>}
 */
export async function detectDurationWithFfmpeg(filePath) {
  if (!ffmpegPath || !filePath || !fs.existsSync(filePath)) return null;

  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-i', filePath], { timeout: 15000 }, (_err, _stdout, stderr) => {
      const output = stderr || '';
      const match = output.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
      if (!match) return resolve(null);
      const hours = parseInt(match[1], 10);
      const mins = parseInt(match[2], 10);
      const secs = parseFloat(match[3]);
      const total = Math.round(hours * 3600 + mins * 60 + secs);
      resolve(Number.isFinite(total) && total > 0 ? total : null);
    });
  });
}

/**
 * Splits a large audio file into 15-minute mono 64kbps MP3 chunks using ffmpeg-static.
 * @param {string} inputPath
 * @param {string} workDir
 * @param {number|null} totalDuration
 * @returns {Promise<Array<{ filePath: string, startSec: number }>>}
 */
async function splitAudioIntoChunks(inputPath, workDir, totalDuration) {
  const fileSize = fs.statSync(inputPath).size;

  // If already small and short enough, send directly without re-encoding
  if (fileSize <= MAX_DIRECT_BYTES && totalDuration && totalDuration <= CHUNK_DURATION_SECONDS) {
    return [{ filePath: inputPath, startSec: 0 }];
  }

  if (!ffmpegPath) {
    throw new Error('ffmpeg-static binary not found for splitting large audio.');
  }

  const outPattern = path.join(workDir, 'chunk_%03d.mp3');
  logger.info(`Splitting audio into ${CHUNK_DURATION_SECONDS / 60}-minute MP3 chunks with ffmpeg...`);

  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-b:a', '64k',
      '-f', 'segment',
      '-segment_time', String(CHUNK_DURATION_SECONDS),
      '-reset_timestamps', '1',
      outPattern
    ],
    { timeout: 180000, maxBuffer: 10 * 1024 * 1024 }
  );

  const chunkFiles = fs
    .readdirSync(workDir)
    .filter((f) => /^chunk_\d{3}\.mp3$/.test(f))
    .sort();

  if (chunkFiles.length === 0) {
    throw new Error('ffmpeg produced no audio chunks.');
  }

  const chunks = [];
  let cumulativeStart = 0;
  for (const fileName of chunkFiles) {
    const chunkPath = path.join(workDir, fileName);
    const chunkDur = (await detectDurationWithFfmpeg(chunkPath)) || CHUNK_DURATION_SECONDS;
    chunks.push({ filePath: chunkPath, startSec: cumulativeStart });
    cumulativeStart += chunkDur;
  }

  logger.info(`Audio split into ${chunks.length} chunk(s) (total ~${cumulativeStart}s).`);
  return chunks;
}

/**
 * Sends a single audio chunk to Groq Whisper API (verbose_json for timestamps & language).
 * Falls back to whisper-large-v3-turbo if the primary model hits rate limits.
 */
async function transcribeChunkWithGroq(chunkPath, apiKey, primaryModel) {
  const buffer = fs.readFileSync(chunkPath);
  const candidateModels = [...new Set([primaryModel, 'whisper-large-v3-turbo', 'whisper-large-v3'])];

  let lastErr = null;
  for (const model of candidateModels) {
    const formData = new FormData();
    formData.append('file', new Blob([buffer], { type: 'audio/mpeg' }), path.basename(chunkPath));
    formData.append('model', model);
    formData.append('response_format', 'verbose_json');
    formData.append('temperature', '0');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);

    try {
      const res = await fetch(GROQ_TRANSCRIPTION_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`
        },
        body: formData,
        signal: controller.signal
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `Groq Whisper HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }

      return data;
    } catch (err) {
      lastErr = err;
      logger.warn(`Groq Whisper model ${model} failed (${err.message}). Trying next Whisper model...`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr || new Error('All Groq Whisper models failed.');
}

/**
 * Transcribes classroom lecture audio (English, Nepali, Hindi, or mixed) using Groq Whisper + ffmpeg-static chunking.
 * @param {object} params
 * @param {Buffer} params.audioBuffer
 * @param {string} [params.mimeType="audio/mp3"]
 * @param {number|null} [params.durationSeconds=null]
 */
export async function transcribeWithGroqWhisper({
  audioBuffer,
  mimeType = 'audio/mp3',
  durationSeconds = null
}) {
  const apiKey = config.groqApiKey?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const model = config.groqWhisperModel || 'whisper-large-v3';
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lecturemind_groq_'));
  const ext = mimeType.includes('wav')
    ? '.wav'
    : mimeType.includes('m4a')
    ? '.m4a'
    : mimeType.includes('webm')
    ? '.webm'
    : mimeType.includes('ogg')
    ? '.ogg'
    : '.mp3';
  const inputPath = path.join(workDir, `source${ext}`);

  try {
    fs.writeFileSync(inputPath, audioBuffer);

    let totalDuration = durationSeconds;
    if (!totalDuration || totalDuration <= 0) {
      totalDuration = await detectDurationWithFfmpeg(inputPath);
      if (totalDuration) {
        logger.info(`Detected audio duration via ffmpeg: ${totalDuration}s (${(totalDuration / 60).toFixed(1)} mins)`);
      }
    }

    const chunks = await splitAudioIntoChunks(inputPath, workDir, totalDuration);

    const allSegments = [];
    let detectedLanguage = 'en';

    // Process up to 3 chunks in parallel for fast turnaround
    for (let i = 0; i < chunks.length; i += 3) {
      const batch = chunks.slice(i, i + 3);
      const results = await Promise.all(
        batch.map(async (chunk) => {
          logger.info(`Transcribing chunk at ${chunk.startSec}s with Groq (${model})...`);
          const data = await transcribeChunkWithGroq(chunk.filePath, apiKey, model);
          return { chunk, data };
        })
      );

      for (const { chunk, data } of results) {
        if (data?.language) {
          detectedLanguage = data.language;
        }
        if (Array.isArray(data?.segments) && data.segments.length > 0) {
          for (const seg of data.segments) {
            const text = String(seg.text || '').trim();
            if (!text) continue;
            const start = parseFloat((chunk.startSec + (Number(seg.start) || 0)).toFixed(2));
            const end = parseFloat((chunk.startSec + (Number(seg.end) || Number(seg.start) || 0)).toFixed(2));
            allSegments.push({
              id: allSegments.length + 1,
              start,
              end: Math.max(start, end),
              speaker: 'Lecturer',
              text
            });
          }
        } else if (data?.text && String(data.text).trim()) {
          allSegments.push({
            id: allSegments.length + 1,
            start: chunk.startSec,
            end: chunk.startSec + CHUNK_DURATION_SECONDS,
            speaker: 'Lecturer',
            text: String(data.text).trim()
          });
        }
      }
    }

    allSegments.sort((a, b) => a.start - b.start);
    const indexedSegments = allSegments.map((s, idx) => ({ ...s, id: idx + 1 }));
    const finalContent = indexedSegments.map((s) => s.text).join(' ').trim();
    const lastSeg = indexedSegments.at(-1);
    const computedDuration = totalDuration || (Number.isFinite(lastSeg?.end) ? Math.round(lastSeg.end) : 10);

    logger.info(`Groq Whisper transcription complete: ${finalContent.length} chars, ${indexedSegments.length} segments, lang: ${detectedLanguage}, duration: ${computedDuration}s.`);

    return {
      content: finalContent || 'Audio processed with no audible speech detected.',
      language: detectedLanguage,
      speakers: ['Lecturer'],
      duration: computedDuration,
      segments: indexedSegments
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch (_) {}
  }
}
