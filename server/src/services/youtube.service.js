import fs from 'fs';
import os from 'os';
import path from 'path';
import youtubedl from 'youtube-dl-exec';
import ffmpegPath from 'ffmpeg-static';
import { logger } from '../utils/logger.js';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be'
]);

const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const MAX_DURATION_SECONDS = 3 * 60 * 60; // 3 hours max

/**
 * Validates a YouTube URL and normalizes it to a canonical watch URL.
 * Rejects non-YouTube hosts, playlists without a video, and unsafe schemes.
 * @param {string} rawUrl
 * @returns {{ valid: boolean, videoId?: string, normalizedUrl?: string, error?: string }}
 */
export function validateAndNormalizeYouTubeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'Please provide a YouTube URL.' };
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid URL format. Please paste a valid YouTube link.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only HTTP and HTTPS YouTube URLs are supported.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return { valid: false, error: 'Please enter a valid YouTube link (youtube.com or youtu.be).' };
  }

  let videoId = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    if (seg) videoId = seg;
  } else {
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    if (parsed.searchParams.has('v')) {
      videoId = parsed.searchParams.get('v');
    } else if (
      pathParts.length >= 2 &&
      ['shorts', 'live', 'embed', 'v'].includes(pathParts[0])
    ) {
      videoId = pathParts[1];
    }
  }

  if (!videoId || !VIDEO_ID_REGEX.test(videoId)) {
    return { valid: false, error: 'Could not find a valid YouTube video ID in that URL.' };
  }

  return {
    valid: true,
    videoId,
    normalizedUrl: `https://www.youtube.com/watch?v=${videoId}`
  };
}

/**
 * Fetches metadata for a YouTube video without downloading media.
 * @param {string} rawUrl
 * @returns {Promise<{ videoId: string, url: string, title: string, duration: number|null, uploader: string|null, thumbnail: string|null }>}
 */
export async function getYouTubeVideoInfo(rawUrl) {
  const check = validateAndNormalizeYouTubeUrl(rawUrl);
  if (!check.valid) {
    const err = new Error(check.error);
    err.status = 400;
    throw err;
  }

  try {
    const info = await youtubedl(check.normalizedUrl, {
      dumpSingleJson: true,
      noWarnings: true,
      noPlaylist: true,
      skipDownload: true
    });

    if (info.is_live) {
      const err = new Error('Live YouTube streams cannot be transcribed. Please wait until the stream ends.');
      err.status = 400;
      throw err;
    }

    const duration = Number.isFinite(info.duration) ? Math.round(info.duration) : null;
    if (duration && duration > MAX_DURATION_SECONDS) {
      const err = new Error('Video exceeds the 3-hour maximum duration limit.');
      err.status = 400;
      throw err;
    }

    return {
      videoId: check.videoId,
      url: check.normalizedUrl,
      title: (info.title || `YouTube Lecture (${check.videoId})`).trim(),
      duration,
      uploader: info.uploader || info.channel || null,
      thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${check.videoId}/hqdefault.jpg`
    };
  } catch (error) {
    if (error.status) throw error;
    logger.error(`Failed to fetch YouTube info for ${check.normalizedUrl}:`, error.message);
    const err = new Error('Unable to access this YouTube video. It may be private, unavailable, or age-restricted.');
    err.status = 400;
    throw err;
  }
}

/**
 * Downloads and extracts audio (MP3) from a YouTube video into a Buffer.
 * Uses yt-dlp via youtube-dl-exec and ffmpeg-static.
 * @param {string} rawUrl
 * @returns {Promise<{ audioBuffer: Buffer, mimeType: string, videoId: string, url: string, title: string, duration: number|null, uploader: string|null }>}
 */
export async function downloadYouTubeAudio(rawUrl) {
  const info = await getYouTubeVideoInfo(rawUrl);

  if (!ffmpegPath) {
    throw new Error('ffmpeg-static binary is not available for YouTube audio extraction.');
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lecturemind_yt_'));
  const outputTemplate = path.join(workDir, 'audio.%(ext)s');

  try {
    logger.info(`Downloading YouTube audio for "${info.title}" (${info.videoId})...`);

    await youtubedl(info.url, {
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: 5,
      ffmpegLocation: ffmpegPath,
      noPlaylist: true,
      noWarnings: true,
      maxFilesize: '100m',
      output: outputTemplate
    });

    const files = fs.readdirSync(workDir);
    const audioFile = files.find((f) => f.endsWith('.mp3')) || files[0];
    if (!audioFile) {
      throw new Error('YouTube audio extraction produced no output file.');
    }

    const fullPath = path.join(workDir, audioFile);
    const audioBuffer = fs.readFileSync(fullPath);

    if (!audioBuffer || audioBuffer.length < 1024) {
      throw new Error('Downloaded YouTube audio file was empty or corrupted.');
    }

    logger.info(`YouTube audio extracted: ${(audioBuffer.length / (1024 * 1024)).toFixed(2)} MB (${audioFile})`);

    return {
      audioBuffer,
      mimeType: 'audio/mpeg',
      videoId: info.videoId,
      url: info.url,
      title: info.title,
      duration: info.duration,
      uploader: info.uploader
    };
  } catch (error) {
    if (error.status) throw error;
    logger.error(`YouTube audio download failed for ${info.url}:`, error.message);
    const err = new Error(error.message || 'Failed to extract audio from YouTube video.');
    err.status = 500;
    throw err;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch (_) {}
  }
}
