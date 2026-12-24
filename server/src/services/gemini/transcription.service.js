import fs from 'fs';
import os from 'os';
import path from 'path';
import { GoogleAIFileManager } from '@google/generative-ai/server';
import { generateWithRetry } from './client.js';
import { parseAndValidateJson, handleGeminiError } from './geminiErrors.js';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import * as mm from 'music-metadata';
import { transcribeWithGroqWhisper, detectDurationWithFfmpeg } from '../groq/whisper.service.js';

/**
 * Converts a MM:SS or HH:MM:SS timestamp string to total seconds.
 */
function timestampToSeconds(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.trim().split(':').map(Number);
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return Number(timeStr) || 0;
}

/**
 * Robustly parses dialogue segments from unstructured or partially formatted model responses
 * (such as regex recovering truncated JSON, [MM:SS] lines, or raw paragraph blocks).
 */
export function extractSegmentsFromRawOutput(rawOutput, fallbackDuration = 600) {
  if (!rawOutput || typeof rawOutput !== 'string') return [];

  const text = rawOutput.trim();

  // 1. Try regex extraction of JSON segments { "id":..., "start":..., "end":..., "speaker":..., "text":... }
  const segmentRegex = /\{\s*(?:"id"\s*:\s*(\d+)\s*,)?\s*"start"\s*:\s*([\d.]+)\s*,\s*"end"\s*:\s*([\d.]+)\s*,\s*"speaker"\s*:\s*"([^"]+)"\s*,\s*"text"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g;
  const extracted = [];
  let match;
  while ((match = segmentRegex.exec(text)) !== null) {
    const start = parseFloat(match[2]);
    const end = parseFloat(match[3]);
    const speaker = match[4].trim();
    const segText = match[5].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
    if (segText) {
      extracted.push({
        id: extracted.length + 1,
        start: Number.isFinite(start) ? start : extracted.length * 10,
        end: Number.isFinite(end) ? end : (extracted.length + 1) * 10,
        speaker: speaker || 'Speaker 1',
        text: segText
      });
    }
  }

  if (extracted.length > 0) {
    return extracted;
  }

  // 2. Try parsing [MM:SS - MM:SS] Speaker: text or [MM:SS] Speaker: text lines
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const linePatternWithRange = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—]\s*(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(?:([^:]+):)?\s*(.+)$/;
  const linePatternSingle = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(?:([^:]+):)?\s*(.+)$/;

  const parsedLines = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matchRange = line.match(linePatternWithRange);
    if (matchRange) {
      const start = timestampToSeconds(matchRange[1]);
      const end = timestampToSeconds(matchRange[2]);
      const speaker = matchRange[3]?.trim() || 'Speaker 1';
      const cleanText = matchRange[4]?.trim();
      if (cleanText) {
        parsedLines.push({
          id: parsedLines.length + 1,
          start,
          end: end > start ? end : start + 10,
          speaker,
          text: cleanText
        });
      }
      continue;
    }

    const matchSingle = line.match(linePatternSingle);
    if (matchSingle) {
      const start = timestampToSeconds(matchSingle[1]);
      const speaker = matchSingle[2]?.trim() || 'Speaker 1';
      const cleanText = matchSingle[3]?.trim();
      if (cleanText) {
        parsedLines.push({
          id: parsedLines.length + 1,
          start,
          end: start + 15, // default step, will adjust next start
          speaker,
          text: cleanText
        });
      }
    }
  }

  if (parsedLines.length > 0) {
    // Smooth out end timestamps
    for (let i = 0; i < parsedLines.length - 1; i++) {
      if (parsedLines[i].end > parsedLines[i + 1].start) {
        parsedLines[i].end = parsedLines[i + 1].start;
      }
    }
    return parsedLines;
  }

  // 3. Fallback: Clean raw text from markdown / truncated JSON syntax and segment naturally
  let cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/g, '')
    .replace(/^\s*\{\s*"content"\s*:\s*"/, '')
    .replace(/"\s*,\s*"segments"\s*:\s*\[.*$/s, '')
    .replace(/"\s*\}\s*$/, '')
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .trim();

  const paragraphs = cleaned.split(/\r?\n\s*\r?\n|\r?\n/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length === 0) return [];

  const totalWords = paragraphs.reduce((sum, p) => sum + p.split(/\s+/).filter(Boolean).length, 0);
  const durationToUse = fallbackDuration > 0 ? fallbackDuration : Math.max(60, Math.round((totalWords / 130) * 60));

  let currentStart = 0;
  const segments = [];

  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i];
    const words = para.split(/\s+/).filter(Boolean).length;
    const ratio = totalWords > 0 ? words / totalWords : 1 / paragraphs.length;
    const segDuration = Math.max(4, Math.round(ratio * durationToUse));
    const end = Math.min(durationToUse, currentStart + segDuration);

    let speaker = 'Lecturer';
    let cleanPara = para;
    const speakerMatch = para.match(/^([A-Za-z0-9\s._-]{2,30}):\s+(.+)$/s);
    if (speakerMatch) {
      speaker = speakerMatch[1].trim();
      cleanPara = speakerMatch[2].trim();
    }

    segments.push({
      id: i + 1,
      start: currentStart,
      end: end > currentStart ? end : currentStart + segDuration,
      speaker,
      text: cleanPara
    });

    currentStart = end;
  }

  return segments;
}

const CHUNK_DURATION_SECONDS = 900; // 15-minute windows prevent output token truncation on long lectures

function formatSecondsToMMSS(sec) {
  const s = Math.max(0, Math.round(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function buildTranscriptionPrompt({ lectureTitle, startSec = null, endSec = null }) {
  const isWindowed = startSec !== null && endSec !== null;
  const windowInstruction = isWindowed
    ? `4. TIME WINDOW COVERAGE: Transcribe ONLY the audio segment from ${formatSecondsToMMSS(startSec)} (${startSec}s) to ${formatSecondsToMMSS(endSec)} (${endSec}s) continuously without skipping or summarizing. Output timestamps in seconds relative to the full recording (between ${startSec} and ${endSec}).`
    : `4. COMPLETE COVERAGE: Transcribe the full lecture continuously from beginning (0:00) to the very end without skipping or looping.`;

  return `You are LectureMind's High-Fidelity Audio Transcription & Diarization Specialist.
Transcribe this classroom lecture recording${lectureTitle ? ` titled "${lectureTitle}"` : ''} with academic precision${isWindowed ? ` for the interval ${formatSecondsToMMSS(startSec)} to ${formatSecondsToMMSS(endSec)}` : ' from start to finish'}.

CRITICAL INSTRUCTIONS:
1. SOURCE OF TRUTH: Transcribe exactly what is spoken by the lecturer and any speakers. Do NOT invent commentary or external facts.
2. SPEAKER DIARIZATION: Identify and label distinct speakers (e.g. "Lecturer", "Professor", "Student", or specific names introduced like "Dr. Deborah Tannen", "Richard Davidson").
3. TIMESTAMPS: Provide accurate start and end timestamps (in seconds) for each spoken dialogue segment.
${windowInstruction}
5. FORMAT: Output MUST strictly be valid JSON matching this schema:

{
  "language": "en",
  "speakers": ["Speaker 1"],
  "segments": [
    {
      "id": 1,
      "start": ${isWindowed ? startSec : 0.0},
      "end": ${isWindowed ? Math.min(endSec, startSec + 15) : 15.0},
      "speaker": "Speaker 1",
      "text": "Verbatim sentence spoken in this interval"
    }
  ]
}

DO NOT include a separate redundant "content" string in the JSON output. Output only language, speakers, and segments.`;
}

async function transcribeAudioWindow({
  audioPart,
  audioModelsToTry,
  lectureTitle,
  startSec = null,
  endSec = null,
  fallbackDuration = 600
}) {
  const prompt = buildTranscriptionPrompt({ lectureTitle, startSec, endSec });

  let response;
  let lastErr = null;

  for (const modelCandidate of audioModelsToTry) {
    try {
      logger.info(
        `Attempting transcription${startSec !== null ? ` [${formatSecondsToMMSS(startSec)}-${formatSecondsToMMSS(endSec)}]` : ''} with model: ${modelCandidate}...`
      );
      response = await generateWithRetry(
        {
          modelName: modelCandidate,
          systemInstruction: undefined,
          jsonMode: true,
          temperature: 0.1,
          maxOutputTokens: 65536
        },
        [prompt, audioPart],
        0
      );

      if (response?.response?.text()) {
        break;
      }
    } catch (candidateErr) {
      lastErr = candidateErr;
      logger.warn(`Model ${modelCandidate} failed (${candidateErr.message}). Trying next candidate...`);
    }
  }

  if (!response && lastErr) {
    throw lastErr;
  }

  const rawOutput = response?.response?.text() || '';
  if (!rawOutput.trim()) {
    return { language: 'en', speakers: [], segments: [] };
  }

  let parsed = null;
  try {
    parsed = parseAndValidateJson(rawOutput);
  } catch (parseErr) {
    logger.warn('Direct JSON parse failed on raw transcription output, running structured recovery...');
    const recoveredSegments = extractSegmentsFromRawOutput(rawOutput, fallbackDuration);
    parsed = {
      language: 'en',
      speakers: Array.from(new Set(recoveredSegments.map((s) => s.speaker))),
      segments: recoveredSegments
    };
  }

  const rawSegments =
    Array.isArray(parsed?.segments) && parsed.segments.length > 0
      ? parsed.segments
      : extractSegmentsFromRawOutput(rawOutput, fallbackDuration);

  // If the model returned window-relative timestamps (e.g. starting near 0 for a later window), shift them by startSec
  const maxRawEnd = rawSegments.reduce(
    (max, seg) => (Number.isFinite(Number(seg.end)) ? Math.max(max, Number(seg.end)) : max),
    0
  );
  const needsWindowOffset = startSec !== null && startSec > 0 && maxRawEnd > 0 && maxRawEnd < startSec;
  const timeOffset = needsWindowOffset ? startSec : 0;

  const formattedSegments = rawSegments
    .map((seg, idx) => {
      const hasModelTimestamps = Number.isFinite(Number(seg.start)) && Number.isFinite(Number(seg.end));
      const baseStart = startSec ?? 0;
      const startVal = hasModelTimestamps
        ? Math.max(0, parseFloat((Number(seg.start) + timeOffset).toFixed(2)))
        : baseStart + idx * 15;
      const endVal = hasModelTimestamps
        ? Math.max(startVal, parseFloat((Number(seg.end) + timeOffset).toFixed(2)))
        : baseStart + (idx + 1) * 15;

      return {
        id: idx + 1,
        start: startVal,
        end: endVal,
        ...(!hasModelTimestamps && { timestampEstimated: true }),
        speaker: seg.speaker ? String(seg.speaker).trim() : 'Speaker 1',
        text: String(seg.text || '').trim()
      };
    })
    .filter((seg) => seg.text.length > 0);

  return {
    language: parsed?.language || 'en',
    speakers:
      Array.isArray(parsed?.speakers) && parsed.speakers.length > 0
        ? parsed.speakers
        : Array.from(new Set(formattedSegments.map((s) => s.speaker))),
    segments: formattedSegments
  };
}

/**
 * Transcribes classroom lecture audio into structured transcript with speaker diarization and timestamps.
 * Uses GoogleAIFileManager with automatic multi-model fallback, 15-minute window chunking for long audio,
 * and 64K output token budgeting.
 *
 * @param {object} params
 * @param {Buffer|string} params.audioData - Raw Buffer or Base64 string of the audio
 * @param {string} [params.mimeType="audio/mp3"] - Audio MIME type
 * @param {string} [params.lectureTitle=""] - Optional lecture title context
 * @param {number} [params.durationSeconds] - Optional known physical audio duration in seconds
 * @returns {Promise<{ content: string, language: string, speakers: string[], duration: number, segments: Array<{ id: number, start: number, end: number, speaker: string, text: string }> }>}
 */
export const transcribeAudio = async ({
  audioData,
  mimeType = 'audio/mp3',
  lectureTitle = '',
  durationSeconds = null
}) => {
  if (!audioData) {
    throw new Error('transcribeAudio: Audio data buffer or base64 string is required.');
  }

  let tempFilePath = null;
  let uploadedFileResource = null;
  let fileManager = null;

  try {
    const isBuffer = Buffer.isBuffer(audioData);
    const audioBuffer = isBuffer ? audioData : Buffer.from(audioData, 'base64');
    const audioLength = audioBuffer.length;

    // Detect exact physical duration from audio buffer if not passed
    let detectedDuration = durationSeconds;
    if (!detectedDuration || detectedDuration <= 0) {
      try {
        const metadata = await mm.parseBuffer(audioBuffer, mimeType);
        if (metadata.format?.duration) {
          detectedDuration = Math.round(metadata.format.duration);
          logger.info(`Detected physical audio duration: ${detectedDuration}s (${(detectedDuration / 60).toFixed(1)} mins)`);
        }
      } catch (err) {
        logger.warn('Could not extract duration from audio metadata:', err.message);
      }
    }

    // Primary path: Groq Whisper (fast multilingual: English, Nepali, Hindi) with ffmpeg-static chunking
    if (config.groqApiKey && config.groqApiKey.trim()) {
      try {
        logger.info(`Using Groq Whisper (${config.groqWhisperModel}) for fast audio transcription...`);
        return await transcribeWithGroqWhisper({
          audioBuffer,
          mimeType,
          durationSeconds: detectedDuration
        });
      } catch (groqErr) {
        logger.warn(`Groq Whisper transcription failed (${groqErr.message}). Falling back to Gemini File API...`);
      }
    }

    logger.info(`Transcribing audio (${(audioLength / 1024).toFixed(1)} KB, detected duration: ${detectedDuration || 'unknown'}s)...`);

    let audioPart;
    if (audioLength > 1024 * 1024 && config.geminiApiKey) {
      fileManager = new GoogleAIFileManager(config.geminiApiKey.trim());
      const ext = mimeType.includes('wav') ? '.wav' : mimeType.includes('m4a') ? '.m4a' : '.mp3';
      tempFilePath = path.join(os.tmpdir(), `lecturemind_audio_${Date.now()}${ext}`);
      fs.writeFileSync(tempFilePath, audioBuffer);

      if (!detectedDuration || detectedDuration <= 0) {
        detectedDuration = await detectDurationWithFfmpeg(tempFilePath);
        if (detectedDuration) {
          logger.info(`Detected physical audio duration via ffmpeg: ${detectedDuration}s (${(detectedDuration / 60).toFixed(1)} mins)`);
        }
      }

      logger.info(`Uploading audio to Gemini File API: ${path.basename(tempFilePath)}...`);
      const uploadResult = await fileManager.uploadFile(tempFilePath, {
        mimeType,
        displayName: lectureTitle || 'Lecture Audio'
      });

      uploadedFileResource = uploadResult.file;

      // Poll until file is fully ACTIVE
      let fileState = uploadResult.file.state;
      let waitAttempts = 0;
      while (fileState === 'PROCESSING' && waitAttempts < 30) {
        await new Promise((r) => setTimeout(r, 2000));
        const check = await fileManager.getFile(uploadResult.file.name);
        fileState = check.state;
        waitAttempts++;
      }

      audioPart = {
        fileData: {
          fileUri: uploadResult.file.uri,
          mimeType: uploadResult.file.mimeType || mimeType
        }
      };
    } else {
      audioPart = {
        inlineData: {
          mimeType,
          data: audioBuffer.toString('base64')
        }
      };
    }

    // Try fast Gemini multimodal models as fallback (0 inner retries to avoid nested retry hangs)
    const audioModelsToTry = [
      'gemini-flash-latest',
      'gemini-flash-lite-latest'
    ];

    let allSegments = [];
    let detectedLanguage = 'en';
    const speakerSet = new Set();

    if (detectedDuration && detectedDuration > CHUNK_DURATION_SECONDS) {
      // Split long lectures into 15-minute windows to avoid output token truncation and early stopping
      const windows = [];
      for (let start = 0; start < detectedDuration; start += CHUNK_DURATION_SECONDS) {
        windows.push({
          startSec: start,
          endSec: Math.min(detectedDuration, start + CHUNK_DURATION_SECONDS)
        });
      }

      logger.info(`Long audio detected (${detectedDuration}s). Transcribing in ${windows.length} time-windowed chunks...`);

      // Process 2 windows at a time for speed without overwhelming rate limits
      for (let i = 0; i < windows.length; i += 2) {
        const batch = windows.slice(i, i + 2);
        const batchResults = await Promise.all(
          batch.map((w) =>
            transcribeAudioWindow({
              audioPart,
              audioModelsToTry,
              lectureTitle,
              startSec: w.startSec,
              endSec: w.endSec,
              fallbackDuration: w.endSec - w.startSec
            })
          )
        );

        for (const res of batchResults) {
          if (res.language) detectedLanguage = res.language;
          res.speakers.forEach((sp) => speakerSet.add(sp));
          allSegments.push(...res.segments);
        }
      }

      // Sort chronologically and re-index IDs
      allSegments.sort((a, b) => a.start - b.start);
      allSegments = allSegments.map((seg, idx) => ({ ...seg, id: idx + 1 }));
    } else {
      const singleResult = await transcribeAudioWindow({
        audioPart,
        audioModelsToTry,
        lectureTitle,
        fallbackDuration: detectedDuration || 600
      });
      detectedLanguage = singleResult.language || 'en';
      singleResult.speakers.forEach((sp) => speakerSet.add(sp));
      allSegments = singleResult.segments;
    }

    // Handle empty audio (e.g. pure silence)
    if (allSegments.length === 0) {
      logger.info('Model returned no speech tokens, recording non-speech audio descriptor.');
      return {
        content: 'Audio recorded with no intelligible spoken dialogue detected.',
        language: 'en',
        speakers: ['Speaker 1'],
        duration: detectedDuration || 10,
        segments: [
          {
            id: 1,
            start: 0.0,
            end: detectedDuration || 10.0,
            speaker: 'Speaker 1',
            text: '[Audio recorded with no audible speech dialogue]'
          }
        ]
      };
    }

    // Form final continuous transcript from segments to guarantee complete alignment
    const finalContent = allSegments.map((s) => s.text).join(' ').trim();
    const lastSeg = allSegments.at(-1);
    const computedDuration = detectedDuration || (Number.isFinite(lastSeg?.end) ? Math.round(lastSeg.end) : null);

    logger.info(`Transcription complete: ${finalContent.length} chars, ${allSegments.length} segments, duration: ${computedDuration}s.`);

    return {
      content: finalContent || 'Audio processed with no audible speech detected.',
      language: detectedLanguage,
      speakers: speakerSet.size > 0
        ? Array.from(speakerSet)
        : Array.from(new Set(allSegments.map((s) => s.speaker))),
      duration: computedDuration,
      segments: allSegments
    };
  } catch (error) {
    logger.error('Error in transcribeAudio service:', error);
    throw handleGeminiError(error);
  } finally {
    // Clean up temporary local file
    if (tempFilePath && fs.existsSync(tempFilePath)) {
      try {
        fs.unlinkSync(tempFilePath);
      } catch (_) {}
    }
    // Clean up Gemini File API file
    if (fileManager && uploadedFileResource?.name) {
      fileManager.deleteFile(uploadedFileResource.name).catch((delErr) => {
        logger.warn(`Failed to delete Gemini temporary file ${uploadedFileResource.name}:`, delErr.message);
      });
    }
  }
};
