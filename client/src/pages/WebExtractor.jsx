import React, { useState, useRef, useEffect } from 'react';
import {
  extractWebsiteInfoApi,
  startWebResearchJobApi,
  getWebResearchJobApi,
  getWebResearchHistoryApi,
  getWebResearchHistoryByIdApi,
  deleteWebResearchHistoryApi
} from '../services/api';
import MarkdownMessage from '../components/MarkdownMessage';
import ComparisonDashboard from '../components/webResearch/ComparisonDashboard';
import {
  Globe,
  Sparkles,
  Loader2,
  Send,
  Copy,
  Check,
  ExternalLink,
  AlertCircle,
  RotateCcw,
  FileText,
  Clock,
  Trash2,
  Plus,
  X,
  SlidersHorizontal,
  Layers,
  CheckCircle2,
  Lightbulb
} from 'lucide-react';

const PROMPT_PRESETS = [
  'Summarize the main points and key takeaways',
  'Extract all important facts, numbers, and dates',
  'Create structured study notes from this page',
  'List the main pros, cons, or comparisons mentioned'
];

const RESEARCH_STAGES = [
  { key: 'VALIDATING_URLS', label: 'Validating website URLs' },
  { key: 'DISCOVERING_PAGES', label: 'Discovering relevant pages' },
  { key: 'EXTRACTING_CONTENT', label: 'Extracting website information' },
  { key: 'MATCHING_REQUIREMENTS', label: 'Matching information with user requirements' },
  { key: 'VERIFYING_EVIDENCE', label: 'Verifying supporting evidence' },
  { key: 'COMPARING_WEBSITES', label: 'Comparing websites' },
  { key: 'GENERATING_REPORT', label: 'Generating the final report' }
];

const EXAMPLE_GOAL =
  "I am looking for a university in Nepal that offers a Bachelor's degree in Computer Science, affordable tuition fees, scholarship opportunities, and flexible admission requirements.";
const EXAMPLE_URLS = ['https://www.lbef.org', 'https://islington.edu.np', 'https://heraldcollege.edu.np'];

const SINGLE_HISTORY_KEY = 'lecturemind_web_extractor_history_v1';

function loadSingleHistory() {
  try {
    const raw = localStorage.getItem(SINGLE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveSingleHistory(items) {
  try {
    localStorage.setItem(SINGLE_HISTORY_KEY, JSON.stringify(items.slice(0, 12)));
  } catch {
    // ignore
  }
}

export default function WebExtractor() {
  // Mode: 'compare' (Multi-Website Research & Comparison) | 'single' (Quick Single-URL Chat)
  const [mode, setMode] = useState('compare');

  // --- Multi-Site Comparison State ---
  const [researchGoal, setResearchGoal] = useState('');
  const [websiteUrls, setWebsiteUrls] = useState(['', '']);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [crawlConfig, setCrawlConfig] = useState({
    maxPagesPerSite: 6,
    maxDepth: 2,
    timeoutMs: 12000,
    maxDocSizeMb: 3
  });
  const [scoringConfig, setScoringConfig] = useState({
    foundWeight: 1.0,
    partialWeight: 0.5
  });
  const [job, setJob] = useState(null);
  const [compareError, setCompareError] = useState('');
  const [compareHistory, setCompareHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const pollTimerRef = useRef(null);

  // --- Single-URL Chat State (preserved) ---
  const [url, setUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sourceInfo, setSourceInfo] = useState(null);
  const [messages, setMessages] = useState([]);
  const [followUp, setFollowUp] = useState('');
  const [copiedIndex, setCopiedIndex] = useState(null);
  const [recentItems, setRecentItems] = useState(loadSingleHistory);
  const resultsEndRef = useRef(null);

  const fetchCompareHistory = async () => {
    setLoadingHistory(true);
    try {
      const res = await getWebResearchHistoryApi();
      setCompareHistory(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // Non-blocking
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    fetchCompareHistory();
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  // Poll active background research job
  useEffect(() => {
    if (!job?.id || job.status === 'COMPLETED' || job.status === 'FAILED') {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await getWebResearchJobApi(job.id);
        if (res?.data) {
          setJob(res.data);
          if (res.data.status === 'COMPLETED' || res.data.status === 'FAILED') {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            fetchCompareHistory();
          }
        }
      } catch (err) {
        setCompareError(err.message || 'Lost connection while polling analysis job.');
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    }, 1800);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [job?.id, job?.status]);

  const handleAddWebsite = () => {
    if (websiteUrls.length < 6) {
      setWebsiteUrls([...websiteUrls, '']);
    }
  };

  const handleRemoveWebsite = (idx) => {
    if (websiteUrls.length <= 1) return;
    setWebsiteUrls(websiteUrls.filter((_, i) => i !== idx));
  };

  const handleWebsiteChange = (idx, value) => {
    const next = [...websiteUrls];
    next[idx] = value;
    setWebsiteUrls(next);
  };

  const handleLoadExample = () => {
    setResearchGoal(EXAMPLE_GOAL);
    setWebsiteUrls(EXAMPLE_URLS);
    setCompareError('');
  };

  const handleStartComparison = async (e) => {
    e.preventDefault();
    const cleanGoal = researchGoal.trim();
    const cleanUrls = websiteUrls.map((u) => u.trim()).filter(Boolean);

    if (cleanGoal.length < 8) {
      setCompareError('Please describe your research goal (at least 8 characters).');
      return;
    }
    if (cleanUrls.length === 0) {
      setCompareError('Please enter at least one website URL to analyze.');
      return;
    }

    setCompareError('');
    try {
      const res = await startWebResearchJobApi({
        researchGoal: cleanGoal,
        websites: cleanUrls,
        crawlConfig: {
          maxPagesPerSite: crawlConfig.maxPagesPerSite,
          maxDepth: crawlConfig.maxDepth,
          timeoutMs: crawlConfig.timeoutMs,
          maxDocSizeBytes: crawlConfig.maxDocSizeMb * 1024 * 1024
        },
        scoringConfig
      });
      setJob(res.data);
    } catch (err) {
      setCompareError(err.message || 'Failed to start website analysis.');
    }
  };

  const handleResetComparison = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setJob(null);
    setCompareError('');
  };

  const handleOpenSavedSession = async (id) => {
    setCompareError('');
    try {
      const res = await getWebResearchHistoryByIdApi(id);
      if (res?.data) {
        setJob(res.data);
        setResearchGoal(res.data.researchGoal || '');
        if (Array.isArray(res.data.websites)) {
          setWebsiteUrls(res.data.websites);
        }
      }
    } catch (err) {
      setCompareError(err.message || 'Could not load saved research report.');
    }
  };

  const handleDeleteSavedSession = async (e, id) => {
    e.stopPropagation();
    try {
      await deleteWebResearchHistoryApi(id);
      setCompareHistory((prev) => prev.filter((item) => item.id !== id));
      if (job?.id === id) setJob(null);
    } catch {
      // ignore
    }
  };

  // --- Single-URL Handlers ---
  const runSingleExtraction = async ({ targetUrl, userPrompt, isFollowUp = false }) => {
    const cleanUrl = targetUrl.trim();
    const cleanPrompt = userPrompt.trim();

    if (!cleanUrl) {
      setError('Please enter a website URL.');
      return;
    }
    if (!cleanPrompt) {
      setError('Please tell the AI what information you want from this website.');
      return;
    }

    setError('');
    setLoading(true);

    const nextMessages = isFollowUp
      ? [...messages, { role: 'user', content: cleanPrompt }]
      : [{ role: 'user', content: cleanPrompt }];

    if (isFollowUp) {
      setMessages(nextMessages);
      setFollowUp('');
    }

    try {
      const res = await extractWebsiteInfoApi({
        url: cleanUrl,
        prompt: cleanPrompt,
        history: isFollowUp ? messages : []
      });

      const answer = res?.data?.answer || '';
      const source = res?.data?.source || null;

      setSourceInfo(source);
      setMessages([...nextMessages, { role: 'assistant', content: answer }]);

      if (source) {
        const entry = {
          id: `${Date.now()}`,
          url: source.url,
          title: source.title,
          prompt: cleanPrompt,
          answer,
          source,
          createdAt: new Date().toISOString()
        };
        const updatedRecent = [
          entry,
          ...recentItems.filter((item) => item.url !== source.url || item.prompt !== cleanPrompt)
        ].slice(0, 12);
        setRecentItems(updatedRecent);
        saveSingleHistory(updatedRecent);
      }

      setTimeout(() => {
        resultsEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 100);
    } catch (err) {
      setError(err.message || 'Failed to extract information from the website.');
      if (isFollowUp) setMessages(messages);
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async (text, idx) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(idx);
      setTimeout(() => setCopiedIndex(null), 1800);
    } catch {
      // ignore
    }
  };

  const isRunningJob = job && (job.status === 'QUEUED' || job.status === 'RUNNING');

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      {/* Header & Mode Switcher */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-medium bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60 mb-2">
            <Layers size={13} />
            <span>AI Multi-Website Research & Comparison</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white tracking-tight">
            Website Information Finder & Comparator
          </h1>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
            Compare multiple websites against your requirements with verified evidence, or ask questions about a single page.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-1 self-start">
          <button
            type="button"
            onClick={() => setMode('compare')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'compare'
                ? 'bg-teal-600 text-white'
                : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800'
            }`}
          >
            <Layers size={14} />
            Multi-Site Comparison
          </button>
          <button
            type="button"
            onClick={() => setMode('single')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'single'
                ? 'bg-teal-600 text-white'
                : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800'
            }`}
          >
            <Globe size={14} />
            Single-URL Chat
          </button>
        </div>
      </div>

      {/* ==================== MULTI-SITE COMPARISON MODE ==================== */}
      {mode === 'compare' && (
        <div className="space-y-6">
          {/* Input Form (shown when no active/completed job, or allow starting new) */}
          {!job && (
            <form
              onSubmit={handleStartComparison}
              className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5 sm:p-6 shadow-sm space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="research-goal-input"
                  className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400"
                >
                  1. Your Research Goal & Requirements
                </label>
                <button
                  type="button"
                  onClick={handleLoadExample}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline"
                >
                  <Lightbulb size={13} />
                  Load Nepal CS University Example
                </button>
              </div>

              <textarea
                id="research-goal-input"
                rows={3}
                value={researchGoal}
                onChange={(e) => setResearchGoal(e.target.value)}
                placeholder="Example: I am looking for a university in Nepal that offers a Bachelor's degree in Computer Science, affordable tuition fees, scholarship opportunities, and flexible admission requirements."
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0e111a] text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500 resize-y"
              />

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                    2. Websites to Analyze & Compare (1–6 URLs)
                  </span>
                  {websiteUrls.length < 6 && (
                    <button
                      type="button"
                      onClick={handleAddWebsite}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline"
                    >
                      <Plus size={14} />
                      Add website
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  {websiteUrls.map((siteUrl, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Globe size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input
                          type="text"
                          value={siteUrl}
                          onChange={(e) => handleWebsiteChange(idx, e.target.value)}
                          placeholder={`https://website-${idx + 1}.com`}
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0e111a] text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
                        />
                      </div>
                      {websiteUrls.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveWebsite(idx)}
                          aria-label="Remove website"
                          className="p-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-400 hover:text-red-500 hover:border-red-300 transition-colors"
                        >
                          <X size={15} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Collapsible Crawl & Scoring Settings */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200"
                >
                  <SlidersHorizontal size={13} />
                  {showAdvanced ? 'Hide' : 'Configure'} crawling limits & scoring weights
                </button>

                {showAdvanced && (
                  <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 p-4 rounded-xl bg-gray-50 dark:bg-[#0e111a] border border-gray-200 dark:border-gray-800">
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Max Pages / Site</label>
                      <input
                        type="number"
                        min={1}
                        max={15}
                        value={crawlConfig.maxPagesPerSite}
                        onChange={(e) => setCrawlConfig({ ...crawlConfig, maxPagesPerSite: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Max Crawl Depth</label>
                      <input
                        type="number"
                        min={1}
                        max={3}
                        value={crawlConfig.maxDepth}
                        onChange={(e) => setCrawlConfig({ ...crawlConfig, maxDepth: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Timeout (ms)</label>
                      <input
                        type="number"
                        min={4000}
                        max={25000}
                        step={1000}
                        value={crawlConfig.timeoutMs}
                        onChange={(e) => setCrawlConfig({ ...crawlConfig, timeoutMs: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Max Doc (MB)</label>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={crawlConfig.maxDocSizeMb}
                        onChange={(e) => setCrawlConfig({ ...crawlConfig, maxDocSizeMb: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Found Weight</label>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.1}
                        value={scoringConfig.foundWeight}
                        onChange={(e) => setScoringConfig({ ...scoringConfig, foundWeight: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-gray-500 mb-1">Partial Weight</label>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.1}
                        value={scoringConfig.partialWeight}
                        onChange={(e) => setScoringConfig({ ...scoringConfig, partialWeight: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>

              {compareError && (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-sm">
                  <AlertCircle size={17} className="shrink-0 mt-0.5" />
                  <span>{compareError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold transition-colors shadow-sm"
                >
                  <Sparkles size={16} />
                  Analyze Websites
                </button>
              </div>
            </form>
          )}

          {/* Live Analysis Progress Experience */}
          {isRunningJob && (
            <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-6 shadow-sm space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Loader2 size={20} className="animate-spin text-teal-600" />
                  <div>
                    <h2 className="text-base font-bold text-gray-900 dark:text-white">
                      Analyzing Websites...
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {job.progress?.message || 'Starting research pipeline'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleResetComparison}
                  className="text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
                >
                  Cancel view
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {RESEARCH_STAGES.map((stage, idx) => {
                  const currentIdx = job.progress?.stageIndex ?? 0;
                  const done = idx < currentIdx;
                  const active = idx === currentIdx;
                  return (
                    <div
                      key={stage.key}
                      className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                        done
                          ? 'border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300'
                          : active
                          ? 'border-teal-500 bg-teal-50/60 dark:bg-teal-950/30 text-teal-800 dark:text-teal-200 font-semibold'
                          : 'border-gray-200 dark:border-gray-800 text-gray-400'
                      }`}
                    >
                      {done ? (
                        <CheckCircle2 size={14} className="shrink-0" />
                      ) : active ? (
                        <Loader2 size={14} className="shrink-0 animate-spin" />
                      ) : (
                        <span className="w-3.5 h-3.5 rounded-full border border-current shrink-0" />
                      )}
                      <span>{stage.label}</span>
                    </div>
                  );
                })}
              </div>

              {job.progress?.siteStatuses?.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-gray-100 dark:border-gray-800">
                  <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                    Per-Website Status
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {job.progress.siteStatuses.map((s, idx) => (
                      <div
                        key={idx}
                        className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-[#0e111a] flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate text-gray-700 dark:text-gray-300">{s.url}</span>
                        <span className="shrink-0 font-semibold text-teal-600 dark:text-teal-400">
                          {s.status} {s.pagesScanned ? `(${s.pagesScanned}p)` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Failed Job State */}
          {job?.status === 'FAILED' && (
            <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 p-5 flex items-center justify-between gap-4">
              <div className="flex items-start gap-2.5 text-red-700 dark:text-red-300 text-sm">
                <AlertCircle size={18} className="shrink-0 mt-0.5" />
                <span>{job.errorMessage || 'Website analysis failed.'}</span>
              </div>
              <button
                type="button"
                onClick={handleResetComparison}
                className="px-3.5 py-2 rounded-lg bg-white dark:bg-gray-900 border border-red-200 dark:border-red-800 text-xs font-semibold"
              >
                Try Again
              </button>
            </div>
          )}

          {/* Completed Comparison Dashboard */}
          {job?.status === 'COMPLETED' && job.report && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-500 dark:text-gray-400">
                  Comparison Results
                </h2>
                <button
                  type="button"
                  onClick={handleResetComparison}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
                >
                  <RotateCcw size={13} />
                  New Comparison
                </button>
              </div>
              <ComparisonDashboard report={job.report} />
            </div>
          )}

          {/* Research History */}
          {compareHistory.length > 0 && (
            <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                  <Clock size={13} />
                  Saved Multi-Website Research History
                </h3>
                {loadingHistory && <Loader2 size={13} className="animate-spin text-gray-400" />}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {compareHistory.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => handleOpenSavedSession(item.id)}
                    className="cursor-pointer p-3.5 rounded-xl border border-gray-200 dark:border-gray-800 hover:border-teal-500/60 bg-gray-50/60 dark:bg-[#0e111a] flex items-start justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-gray-900 dark:text-white line-clamp-1">
                        {item.researchGoal}
                      </div>
                      <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 flex items-center gap-2">
                        <span>{Array.isArray(item.websites) ? item.websites.length : 0} site(s)</span>
                        <span>•</span>
                        <span>{item.status}</span>
                        <span>•</span>
                        <span>{new Date(item.createdAt).toLocaleDateString()}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteSavedSession(e, item.id)}
                      aria-label="Delete session"
                      className="p-1.5 text-gray-400 hover:text-red-500 shrink-0"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== SINGLE-URL QUICK CHAT MODE (PRESERVED) ==================== */}
      {mode === 'single' && (
        <div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSingleExtraction({ targetUrl: url, userPrompt: prompt, isFollowUp: false });
            }}
            className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5 sm:p-6 shadow-sm mb-6"
          >
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="web-url-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1.5"
                >
                  Website URL
                </label>
                <div className="relative">
                  <Globe size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    id="web-url-input"
                    type="text"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://lbef.org"
                    disabled={loading}
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0e111a] text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="web-prompt-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1.5"
                >
                  What information do you want?
                </label>
                <textarea
                  id="web-prompt-input"
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="e.g., Give me courses information, summarize key points, or extract pricing..."
                  disabled={loading}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0e111a] text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500 resize-y"
                />
                <div className="flex flex-wrap gap-2 mt-2">
                  {PROMPT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setPrompt(preset)}
                      disabled={loading}
                      className="text-xs px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#1a2030] text-gray-600 dark:text-gray-300 hover:border-teal-500 hover:text-teal-700 dark:hover:text-teal-300 transition-colors"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-sm">
                  <AlertCircle size={17} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={loading || !url.trim() || !prompt.trim()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors shadow-sm"
                >
                  {loading ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Crawling website routes & extracting...
                    </>
                  ) : (
                    <>
                      <Sparkles size={16} />
                      Get Information
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>

          {messages.length > 0 && (
            <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] overflow-hidden shadow-sm mb-8">
              {sourceInfo && (
                <div className="px-5 py-3.5 bg-gray-50 dark:bg-[#101420] border-b border-gray-200 dark:border-gray-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <FileText size={15} className="text-teal-600 dark:text-teal-400 shrink-0" />
                      <h2 className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                        {sourceInfo.title || sourceInfo.url}
                      </h2>
                    </div>
                    <a
                      href={sourceInfo.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-teal-700 dark:text-teal-400 hover:underline mt-0.5 max-w-full truncate"
                    >
                      <span className="truncate">{sourceInfo.url}</span>
                      <ExternalLink size={11} className="shrink-0" />
                    </a>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {sourceInfo.pageCount > 1 && (
                      <span className="text-[11px] px-2.5 py-1 rounded-full bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60 font-medium">
                        {sourceInfo.pageCount} routes crawled
                      </span>
                    )}
                    {sourceInfo.contentLength && (
                      <span className="text-[11px] px-2.5 py-1 rounded-full bg-gray-200/70 dark:bg-gray-800 text-gray-600 dark:text-gray-300 font-medium">
                        {sourceInfo.contentLength.toLocaleString()} chars read
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="p-5 sm:p-6 space-y-5">
                {messages.map((msg, idx) => (
                  <div
                    key={idx}
                    className={
                      msg.role === 'user'
                        ? 'flex justify-end'
                        : 'rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-[#0e111a] p-4 sm:p-5'
                    }
                  >
                    {msg.role === 'user' ? (
                      <div className="max-w-2xl px-4 py-2.5 rounded-2xl bg-teal-600 text-white text-sm">
                        {msg.content}
                      </div>
                    ) : (
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-3 pb-2 border-b border-gray-200/80 dark:border-gray-800">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400">
                            <Sparkles size={13} />
                            AI Extracted Information
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.content, idx)}
                            className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                          >
                            {copiedIndex === idx ? (
                              <>
                                <Check size={13} className="text-teal-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy size={13} />
                                Copy
                              </>
                            )}
                          </button>
                        </div>
                        <div className="text-sm text-gray-800 dark:text-gray-200 leading-relaxed">
                          <MarkdownMessage content={msg.content} />
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                <div ref={resultsEndRef} />
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!followUp.trim() || loading) return;
                  runSingleExtraction({
                    targetUrl: sourceInfo?.url || url,
                    userPrompt: followUp,
                    isFollowUp: true
                  });
                }}
                className="px-5 py-3.5 bg-gray-50 dark:bg-[#101420] border-t border-gray-200 dark:border-gray-800 flex items-center gap-2.5"
              >
                <input
                  type="text"
                  value={followUp}
                  onChange={(e) => setFollowUp(e.target.value)}
                  placeholder="Ask a follow-up question about this website..."
                  disabled={loading}
                  className="flex-1 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#0e111a] text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
                />
                <button
                  type="submit"
                  disabled={loading || !followUp.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
                >
                  {loading ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                  Ask
                </button>
              </form>
            </div>
          )}

          {recentItems.length > 0 && (
            <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                  <Clock size={13} />
                  Recent Single-URL Extractions
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setRecentItems([]);
                    saveSingleHistory([]);
                  }}
                  className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-red-500 transition-colors"
                >
                  <Trash2 size={12} />
                  Clear
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {recentItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setUrl(item.url);
                      setPrompt(item.prompt);
                      setSourceInfo(item.source || { url: item.url, title: item.title });
                      setMessages([
                        { role: 'user', content: item.prompt },
                        { role: 'assistant', content: item.answer }
                      ]);
                      setError('');
                    }}
                    className="text-left p-3 rounded-xl border border-gray-200 dark:border-gray-800 hover:border-teal-500/60 bg-gray-50/60 dark:bg-[#0e111a] transition-colors"
                  >
                    <div className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                      {item.title || item.url}
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
                      {item.prompt}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
