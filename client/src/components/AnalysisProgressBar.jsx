import React from 'react';
import { Sparkles, Loader2, CheckCircle2, Clock, Coins, Layers, Brain, GitFork, BookOpen, UploadCloud, Mic } from 'lucide-react';

export const DEFAULT_ANALYSIS_STAGES = [
  {
    id: 1,
    name: 'Transcript Grounding',
    shortName: 'Grounding',
    icon: BookOpen,
    description: 'Analyzing lecture tokens, speaker diarization, and chronological anchors...'
  },
  {
    id: 2,
    name: 'Academic Synthesis',
    shortName: 'Summary',
    icon: Brain,
    description: 'Synthesizing comprehensive academic summary, core thesis, and executive takeaways...'
  },
  {
    id: 3,
    name: 'Concept Extraction',
    shortName: 'Concepts',
    icon: Layers,
    description: 'Extracting atomic domain concepts, formal definitions, and Bloom taxonomy levels...'
  },
  {
    id: 4,
    name: 'Knowledge Mapping',
    shortName: 'Relations',
    icon: GitFork,
    description: 'Constructing relational knowledge graph, prerequisites, and learning pathways...'
  }
];

export const TRANSCRIPTION_STAGES = [
  {
    id: 1,
    name: 'Uploading Audio File',
    shortName: 'Upload',
    icon: UploadCloud,
    description: 'Streaming audio bytes and validating acoustic signature on backend...'
  },
  {
    id: 2,
    name: 'Gemini File API Ingestion',
    shortName: 'Ingestion',
    icon: Sparkles,
    description: 'Ingesting recording into Gemini Multimodal File Store for acoustic parsing...'
  },
  {
    id: 3,
    name: 'Speech Diarization',
    shortName: 'Diarization',
    icon: Mic,
    description: 'Identifying lecturer voices, technical terminology, and speech tokens...'
  },
  {
    id: 4,
    name: 'Timestamp Alignment',
    shortName: 'Alignment',
    icon: Clock,
    description: 'Structuring chronological dialogue segments and precise intervals...'
  }
];

export const YOUTUBE_TRANSCRIPTION_STAGES = [
  {
    id: 1,
    name: 'Extracting YouTube Audio',
    shortName: 'Extract',
    icon: UploadCloud,
    description: 'Downloading and converting YouTube audio stream to MP3...'
  },
  {
    id: 2,
    name: 'Speech Transcription',
    shortName: 'Transcribe',
    icon: Mic,
    description: 'Transcribing spoken lecture content and technical terminology...'
  },
  {
    id: 3,
    name: 'Academic Synthesis',
    shortName: 'Summary',
    icon: Brain,
    description: 'Extracting structured summary and key concepts with Gemini AI...'
  },
  {
    id: 4,
    name: 'Knowledge Mapping',
    shortName: 'Relations',
    icon: GitFork,
    description: 'Building concept relationships and interactive learning map...'
  }
];

export default function AnalysisProgressBar({
  progress = 0,
  currentStageIndex = 0,
  stages = DEFAULT_ANALYSIS_STAGES,
  elapsedSeconds = 0,
  lectureTitle = '',
  durationSeconds = null,
  requiredCredits = null,
  isComplete = false,
  liveDetail = '',
  engineLabel = 'LectureMind AI Engine',
  subtitle = 'Deep Lecture Analysis',
  titlePrefix = 'Analyzing'
}) {
  const clampedProgress = Math.min(100, Math.max(0, Math.round(progress)));
  const activeStage = stages[Math.min(currentStageIndex, stages.length - 1)] || stages[0];

  const durationMinutes = durationSeconds ? Math.max(1, Math.round(durationSeconds / 60)) : null;

  const formatElapsed = (sec) => {
    const mins = Math.floor(sec / 60);
    const remainingSec = sec % 60;
    if (mins > 0) {
      return `${mins}m ${remainingSec.toString().padStart(2, '0')}s`;
    }
    return `${remainingSec}s`;
  };

  return (
    <div className="surface rounded-2xl overflow-hidden border border-slate-200/90 dark:border-teal-500/30 bg-white dark:bg-slate-900 shadow-2xl shadow-slate-900/15 dark:shadow-teal-950/30 animate-fadeIn">
      {/* Top Accent Strip */}
      <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-teal-500 via-cyan-400 to-emerald-400 transition-all duration-500 ease-out"
          style={{ width: `${clampedProgress}%` }}
        />
      </div>

      <div className="p-5 sm:p-7 space-y-6">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            <div className="relative flex items-center justify-center h-11 w-11 shrink-0 rounded-xl bg-gradient-to-br from-teal-500/15 to-cyan-500/15 border border-teal-500/30 text-teal-600 dark:text-teal-400 shadow-inner">
              {isComplete ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
              ) : (
                <Sparkles className="h-5 w-5 animate-pulse text-teal-600 dark:text-cyan-400" />
              )}
              {!isComplete && (
                <span className="absolute -top-1 -right-1 flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-teal-500 ring-2 ring-white dark:ring-slate-900"></span>
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-mono tracking-wider uppercase font-semibold px-2.5 py-0.5 rounded-full bg-teal-500/10 border border-teal-500/25 text-teal-700 dark:text-teal-300">
                  {engineLabel}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">• {subtitle}</span>
              </div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate mt-1">
                {lectureTitle ? `${titlePrefix}: ${lectureTitle}` : 'Processing Lecture...'}
              </h3>
            </div>
          </div>

          {/* Live Counters */}
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            {!isComplete && (
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping" />
                <span>LIVE</span>
              </div>
            )}
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/70 text-xs font-medium text-slate-700 dark:text-slate-300">
              <Clock className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              <span className="font-mono">{formatElapsed(elapsedSeconds)}</span>
            </div>
            <div className="flex items-center justify-center min-w-[3.75rem] px-3 py-1.5 rounded-lg bg-teal-500/15 border border-teal-500/35 font-mono text-sm font-bold text-teal-700 dark:text-teal-300">
              <span>{clampedProgress}%</span>
            </div>
          </div>
        </div>

        {/* Active Stage Highlight Box */}
        <div className="p-4 rounded-xl bg-gradient-to-br from-slate-50 to-teal-50/40 dark:from-slate-800/60 dark:to-teal-950/20 border border-slate-200/80 dark:border-teal-500/20 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                Step {Math.min(currentStageIndex + 1, stages.length)} of {stages.length}
              </span>
              <span className="text-teal-700 dark:text-teal-300 font-bold text-sm truncate">
                {isComplete ? 'Completed Successfully' : activeStage.name}
              </span>
            </div>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hidden sm:inline shrink-0">
              {isComplete ? 'Preparing workspace...' : 'Real-time backend status'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed flex items-center gap-2">
            {!isComplete && <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600 dark:text-teal-400 shrink-0" />}
            <span>
              {isComplete
                ? 'All stages finished! Redirecting you to your lecture workspace.'
                : liveDetail || activeStage.description}
            </span>
          </p>
        </div>

        {/* Progress Bar Track */}
        <div className="space-y-1.5">
          <div className="h-3 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden p-0.5 border border-slate-200 dark:border-slate-700/70">
            <div
              className="h-full rounded-full bg-gradient-to-r from-teal-500 via-cyan-400 to-emerald-400 transition-all duration-700 ease-out relative shadow-sm shadow-teal-500/40"
              style={{ width: `${Math.max(4, clampedProgress)}%` }}
            >
              {!isComplete && <div className="absolute inset-0 bg-white/30 animate-pulse rounded-full" />}
            </div>
          </div>
        </div>

        {/* Multi-Stage Step Pipeline */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {stages.map((stg, idx) => {
            const isDone = isComplete || idx < currentStageIndex;
            const isActive = !isComplete && idx === currentStageIndex;
            const StageIcon = stg.icon;

            return (
              <div
                key={stg.id || idx}
                className={`p-3 rounded-xl border text-left transition-all ${
                  isDone
                    ? 'bg-emerald-50/80 dark:bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                    : isActive
                    ? 'bg-teal-50 dark:bg-teal-500/15 border-teal-400/70 dark:border-teal-400/50 text-teal-900 dark:text-teal-100 ring-2 ring-teal-400/25 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-900/50 border-slate-200/80 dark:border-slate-800 text-slate-400 dark:text-slate-500'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 mb-1.5">
                  {isDone ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : isActive ? (
                    <Loader2 className="h-4 w-4 animate-spin text-teal-600 dark:text-teal-400 shrink-0" />
                  ) : (
                    <div className="h-4 w-4 rounded-full border border-slate-300 dark:border-slate-700 flex items-center justify-center text-[10px] font-mono shrink-0">
                      {idx + 1}
                    </div>
                  )}
                  {StageIcon && (
                    <StageIcon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isDone
                          ? 'text-emerald-600/70 dark:text-emerald-400/70'
                          : isActive
                          ? 'text-teal-600 dark:text-teal-400'
                          : 'text-slate-300 dark:text-slate-700'
                      }`}
                    />
                  )}
                </div>
                <span className={`block text-xs font-semibold truncate ${isActive ? 'font-bold' : ''}`}>
                  {stg.shortName || stg.name}
                </span>
              </div>
            );
          })}
        </div>

        {/* Metadata Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-4 flex-wrap">
            {durationMinutes && (
              <span className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-teal-500" />
                Duration: <strong className="text-slate-700 dark:text-slate-200">{durationMinutes} mins</strong>
              </span>
            )}
            {requiredCredits !== null && requiredCredits !== undefined && (
              <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                <Coins className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                Credits: <strong className="text-amber-800 dark:text-amber-200">{requiredCredits}</strong>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">(1 credit / 10 mins)</span>
              </span>
            )}
          </div>
          <span className="text-slate-400 dark:text-slate-500 text-[10px] font-medium">
            Screen locked while processing
          </span>
        </div>
      </div>
    </div>
  );
}

