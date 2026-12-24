import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  X,
  RefreshCw,
  CheckCircle2,
  Compass,
  ChevronDown,
  ChevronRight,
  ArrowRight,
  ArrowLeft,
  GitBranch,
  Lightbulb,
  Play,
  Send,
  Bot,
  Loader2,
  BookOpen,
  Sparkles,
  HelpCircle,
  Award,
  RotateCcw,
  XCircle
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { askConceptAiApi, explainConceptAiApi, generateConceptQuizApi } from '../services/api';
import MarkdownMessage from './MarkdownMessage';

const CATEGORY_COLORS = {
  'core principle': {
    bg: '#4f46e5',
    border: '#818cf8',
    light: '#e0e7ff',
    text: '#c7d2fe',
    darkText: '#3730a3',
    badgeBgLight: '#eef2ff',
    badgeBorderLight: '#c7d2fe'
  },
  'mathematical model': {
    bg: '#0891b2',
    border: '#22d3ee',
    light: '#cffafe',
    text: '#a5f3fc',
    darkText: '#155e75',
    badgeBgLight: '#ecfeff',
    badgeBorderLight: '#a5f3fc'
  },
  'algorithm': {
    bg: '#059669',
    border: '#34d399',
    light: '#d1fae5',
    text: '#a7f3d0',
    darkText: '#065f46',
    badgeBgLight: '#f0fdf4',
    badgeBorderLight: '#a7f3d0'
  },
  'architectural component': {
    bg: '#7c3aed',
    border: '#a78bfa',
    light: '#ede9fe',
    text: '#ddd6fe',
    darkText: '#5b21b6',
    badgeBgLight: '#f5f3ff',
    badgeBorderLight: '#ddd6fe'
  },
  'practical tool': {
    bg: '#d97706',
    border: '#fbbf24',
    light: '#fef3c7',
    text: '#fde68a',
    darkText: '#92400e',
    badgeBgLight: '#fffbeb',
    badgeBorderLight: '#fde68a'
  },
  'historical precedent': {
    bg: '#db2777',
    border: '#f472b6',
    light: '#fce7f3',
    text: '#fbcfe8',
    darkText: '#9d174d',
    badgeBgLight: '#fdf2f8',
    badgeBorderLight: '#fbcfe8'
  },
  'general': {
    bg: '#475569',
    border: '#94a3b8',
    light: '#f1f5f9',
    text: '#cbd5e1',
    darkText: '#334155',
    badgeBgLight: '#f8fafc',
    badgeBorderLight: '#cbd5e1'
  }
};

function getNodeColors(category = '') {
  const normalized = (category || '').toLowerCase().trim();
  for (const [key, val] of Object.entries(CATEGORY_COLORS)) {
    if (normalized.includes(key)) return val;
  }
  return CATEGORY_COLORS.general;
}

export default function LearningMapCanvas({
  lectureId = null,
  mapData,
  onRegenerate,
  isRegenerating = false
}) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';

  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [masteryFilter, setMasteryFilter] = useState('all'); // 'all' | 'todo' | 'mastered'
  const [expandedNodeIds, setExpandedNodeIds] = useState(() => new Set());
  const [collapsedTiers, setCollapsedTiers] = useState(() => new Set());
  const [focusedNodeId, setFocusedNodeId] = useState(null);

  // Concept Detail Page State + Inline Ask AI Q&A + In-Depth Explanation
  const [detailNodeId, setDetailNodeId] = useState(null);
  const [conceptQaMap, setConceptQaMap] = useState({}); // { [nodeId]: Array<{ role, content, citations? }> }
  const [conceptQuestion, setConceptQuestion] = useState('');
  const [isAskingConceptAi, setIsAskingConceptAi] = useState(false);
  const [conceptAiError, setConceptAiError] = useState('');
  const [conceptExplanationMap, setConceptExplanationMap] = useState({}); // { [nodeId]: string }
  const [isExplainingConcept, setIsExplainingConcept] = useState(false);
  const [conceptExplainError, setConceptExplainError] = useState('');

  // Concept Mastery Quiz State
  const [quizMap, setQuizMap] = useState({}); // { [nodeId]: { questions: [...] } }
  const [quizAnswersMap, setQuizAnswersMap] = useState({}); // { [nodeId]: { [qIdx]: optionIdx } }
  const [quizSubmittedMap, setQuizSubmittedMap] = useState({}); // { [nodeId]: boolean }
  const [quizScoresMap, setQuizScoresMap] = useState({}); // { [nodeId]: { correct, total, pct, passed } }
  const [isGeneratingQuiz, setIsGeneratingQuiz] = useState(false);
  const [quizError, setQuizError] = useState('');
  const quizSectionRef = useRef(null);

  const cardRefs = useRef({});

  // Mastery Tracking (Study Checklist)
  const [masteredNodeIds, setMasteredNodeIds] = useState(() => {
    try {
      const saved = localStorage.getItem('lecturemind-mastered-nodes');
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });

  const toggleMastered = (nodeId, e) => {
    if (e) e.stopPropagation();
    setMasteredNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      try {
        localStorage.setItem('lecturemind-mastered-nodes', JSON.stringify(Array.from(next)));
      } catch {}
      return next;
    });
  };

  const toggleExpandNode = (nodeId) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  const toggleTierCollapse = (tierId) => {
    setCollapsedTiers((prev) => {
      const next = new Set(prev);
      if (next.has(tierId)) {
        next.delete(tierId);
      } else {
        next.add(tierId);
      }
      return next;
    });
  };

  // Sync props to state
  useEffect(() => {
    if (mapData?.nodes) {
      setNodes(mapData.nodes);
    }
    if (mapData?.edges) {
      setEdges(mapData.edges);
    }
    setFocusedNodeId(null);
  }, [mapData]);

  // Scroll to top of page when opening a concept detail view
  useEffect(() => {
    if (detailNodeId) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [detailNodeId]);

  // Derive unique categories from nodes
  const categories = useMemo(() => {
    const cats = new Set(nodes.map((n) => n.category || 'General'));
    return ['ALL', ...Array.from(cats)];
  }, [nodes]);

  // Quick lookup map for nodes by id
  const nodeMap = useMemo(() => {
    const m = new Map();
    nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [nodes]);

  // Focus Path relationships
  const focusPrereqIds = useMemo(() => {
    if (!focusedNodeId) return new Set();
    return new Set(edges.filter((e) => e.target === focusedNodeId).map((e) => e.source));
  }, [edges, focusedNodeId]);

  const focusNextIds = useMemo(() => {
    if (!focusedNodeId) return new Set();
    return new Set(edges.filter((e) => e.source === focusedNodeId).map((e) => e.target));
  }, [edges, focusedNodeId]);

  // Filter nodes by search query, category, and mastery status
  const filteredNodeIds = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const hasQuery = query.length > 0;
    const hasCat = selectedCategory !== 'ALL';
    const hasMastery = masteryFilter !== 'all';

    if (!hasQuery && !hasCat && !hasMastery) return null;

    const matchSet = new Set();
    nodes.forEach((n) => {
      const matchText =
        !hasQuery ||
        n.label.toLowerCase().includes(query) ||
        (n.description && n.description.toLowerCase().includes(query)) ||
        (n.studyTip && n.studyTip.toLowerCase().includes(query)) ||
        (n.category && n.category.toLowerCase().includes(query));

      const matchCategory =
        !hasCat || (n.category || 'General').toLowerCase() === selectedCategory.toLowerCase();

      const isMastered = masteredNodeIds.has(n.id);
      const matchMastery =
        !hasMastery ||
        (masteryFilter === 'mastered' && isMastered) ||
        (masteryFilter === 'todo' && !isMastered);

      if (matchText && matchCategory && matchMastery) {
        matchSet.add(n.id);
      }
    });
    return matchSet;
  }, [nodes, searchQuery, selectedCategory, masteryFilter, masteredNodeIds]);

  // Group nodes into sequential roadmap tiers for Study Roadmap
  const roadmapTiers = useMemo(() => {
    if (!nodes.length) return [];

    const inDegreeMap = new Map();
    const outDegreeMap = new Map();
    nodes.forEach((n) => {
      inDegreeMap.set(n.id, 0);
      outDegreeMap.set(n.id, 0);
    });
    edges.forEach((e) => {
      if (inDegreeMap.has(e.target)) {
        inDegreeMap.set(e.target, (inDegreeMap.get(e.target) || 0) + 1);
      }
      if (outDegreeMap.has(e.source)) {
        outDegreeMap.set(e.source, (outDegreeMap.get(e.source) || 0) + 1);
      }
    });

    const tier1 = [];
    const tier2 = [];
    const tier3 = [];
    const hasEdges = edges.length > 0;

    nodes.forEach((node) => {
      if (filteredNodeIds && !filteredNodeIds.has(node.id)) return;

      // Prefer AI-synthesized pedagogical tier when available
      if (node.roadmapTier === 1) {
        tier1.push(node);
        return;
      }
      if (node.roadmapTier === 2) {
        tier2.push(node);
        return;
      }
      if (node.roadmapTier === 3) {
        tier3.push(node);
        return;
      }

      // Deterministic fallback
      const inDegree = inDegreeMap.get(node.id) || 0;
      const outDegree = outDegreeMap.get(node.id) || 0;
      const importance = node.importance || 3;
      const cat = (node.category || '').toLowerCase();

      if (hasEdges) {
        if ((inDegree === 0 && outDegree > 0) || cat.includes('principle') || cat.includes('precedent')) {
          tier1.push(node);
        } else if (inDegree <= 2 || importance >= 3) {
          tier2.push(node);
        } else {
          tier3.push(node);
        }
      } else {
        if (importance >= 4) tier1.push(node);
        else if (importance >= 2) tier2.push(node);
        else tier3.push(node);
      }
    });

    const sortNodes = (a, b) => {
      if (Number.isFinite(a.roadmapOrder) && Number.isFinite(b.roadmapOrder)) {
        return a.roadmapOrder - b.roadmapOrder;
      }
      return (b.importance || 3) - (a.importance || 3);
    };

    tier1.sort(sortNodes);
    tier2.sort(sortNodes);
    tier3.sort(sortNodes);

    const tiers = [];
    if (tier1.length) {
      tiers.push({
        id: 'tier-1',
        stepNumber: 1,
        title: 'Step 1: Foundational Principles & Prerequisites',
        description: 'Start here. Core definitions and conceptual foundations that build the bedrock for the topic.',
        nodes: tier1
      });
    }
    if (tier2.length) {
      tiers.push({
        id: 'tier-2',
        stepNumber: 2,
        title: 'Step 2: Core Frameworks & Mechanisms',
        description: 'Intermediate models and processes that connect foundational ideas together.',
        nodes: tier2
      });
    }
    if (tier3.length) {
      tiers.push({
        id: 'tier-3',
        stepNumber: 3,
        title: 'Step 3: Advanced Applications & Practical Synthesis',
        description: 'High-level synthesis, specialized tools, and real-world applications.',
        nodes: tier3
      });
    }
    return tiers;
  }, [nodes, edges, filteredNodeIds]);

  // Calculate mastery stats
  const masteredCount = useMemo(() => {
    return nodes.filter((n) => masteredNodeIds.has(n.id)).length;
  }, [nodes, masteredNodeIds]);

  const masteryPercent = nodes.length ? Math.round((masteredCount / nodes.length) * 100) : 0;

  const detailNode = useMemo(() => {
    return detailNodeId ? nodeMap.get(detailNodeId) || null : null;
  }, [detailNodeId, nodeMap]);

  const openConceptDetail = (nodeId) => {
    setDetailNodeId(nodeId);
    setConceptAiError('');
    setConceptQuestion('');
    setConceptExplainError('');
    setQuizError('');
  };

  const fetchConceptQuiz = async (node, force = false) => {
    if (!node) return;
    if (!force && quizMap[node.id]?.questions?.length) return;

    try {
      setIsGeneratingQuiz(true);
      setQuizError('');
      const res = await generateConceptQuizApi({
        conceptName: node.label,
        conceptDescription: node.description || '',
        category: node.category || '',
        lectureTitle: node.lectureTitle || '',
        questionCount: 5
      });

      if (res?.success && Array.isArray(res.quiz?.questions) && res.quiz.questions.length > 0) {
        setQuizMap((prev) => ({ ...prev, [node.id]: res.quiz }));
        setQuizAnswersMap((prev) => ({ ...prev, [node.id]: {} }));
        setQuizSubmittedMap((prev) => ({ ...prev, [node.id]: false }));
      } else {
        throw new Error(res?.error?.message || 'Failed to generate mastery quiz.');
      }
    } catch (err) {
      setQuizError(err.message || 'Failed to generate mastery quiz.');
    } finally {
      setIsGeneratingQuiz(false);
    }
  };

  const openConceptQuiz = (node, e) => {
    if (e) e.stopPropagation();
    openConceptDetail(node.id);
    if (!quizMap[node.id]?.questions?.length) {
      fetchConceptQuiz(node, false);
    }
    setTimeout(() => {
      quizSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
  };

  const selectQuizAnswer = (nodeId, qIdx, optionIdx) => {
    if (quizSubmittedMap[nodeId]) return;
    setQuizAnswersMap((prev) => ({
      ...prev,
      [nodeId]: { ...(prev[nodeId] || {}), [qIdx]: optionIdx }
    }));
  };

  const submitConceptQuiz = (node) => {
    const quiz = quizMap[node.id];
    if (!quiz?.questions?.length) return;
    const answers = quizAnswersMap[node.id] || {};
    let correct = 0;
    quiz.questions.forEach((q, idx) => {
      if (answers[idx] === q.correctIndex) correct++;
    });
    const total = quiz.questions.length;
    const pct = Math.round((correct / total) * 100);
    const passed = pct >= 70;

    setQuizSubmittedMap((prev) => ({ ...prev, [node.id]: true }));
    setQuizScoresMap((prev) => ({
      ...prev,
      [node.id]: { correct, total, pct, passed }
    }));

    if (passed && !masteredNodeIds.has(node.id)) {
      toggleMastered(node.id);
    }
  };

  const fetchInDepthExplanation = async (node, force = false) => {
    if (!node) return;
    if (!force && conceptExplanationMap[node.id]) return;

    const prereqLabels = edges
      .filter((e) => e.target === node.id)
      .map((e) => nodeMap.get(e.source)?.label)
      .filter(Boolean);
    const nextLabels = edges
      .filter((e) => e.source === node.id)
      .map((e) => nodeMap.get(e.target)?.label)
      .filter(Boolean);

    try {
      setIsExplainingConcept(true);
      setConceptExplainError('');
      const res = await explainConceptAiApi({
        conceptName: node.label,
        conceptDescription: node.description || '',
        category: node.category || '',
        lectureTitle: node.lectureTitle || '',
        prerequisites: prereqLabels,
        unlocksNext: nextLabels
      });
      if (res?.success && res.explanation) {
        setConceptExplanationMap((prev) => ({
          ...prev,
          [node.id]: res.explanation
        }));
      } else {
        throw new Error(res?.error?.message || 'Failed to generate in-depth explanation.');
      }
    } catch (err) {
      setConceptExplainError(err.message || 'Failed to load in-depth explanation.');
    } finally {
      setIsExplainingConcept(false);
    }
  };

  const handleAskConceptAi = async (overrideQuestion) => {
    if (!detailNode) return;
    const q = typeof overrideQuestion === 'string' ? overrideQuestion.trim() : conceptQuestion.trim();
    if (!q || isAskingConceptAi) return;

    setConceptAiError('');
    if (typeof overrideQuestion !== 'string') setConceptQuestion('');

    const existing = conceptQaMap[detailNode.id] || [];
    const userMsg = { id: `u-${Date.now()}`, role: 'user', content: q };
    const updated = [...existing, userMsg];
    setConceptQaMap((prev) => ({ ...prev, [detailNode.id]: updated }));

    try {
      setIsAskingConceptAi(true);
      const historyPayload = updated.slice(0, -1).slice(-8).map((m) => ({
        role: m.role,
        content: m.content
      }));

      const res = await askConceptAiApi({
        conceptName: detailNode.label,
        conceptDescription: detailNode.description || '',
        question: q,
        history: historyPayload
      });

      if (res?.success) {
        const aiMsg = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: res.answer
        };
        setConceptQaMap((prev) => ({
          ...prev,
          [detailNode.id]: [...(prev[detailNode.id] || updated), aiMsg]
        }));
      } else {
        throw new Error(res?.error?.message || 'Failed to get AI response.');
      }
    } catch (err) {
      setConceptAiError(err.message || 'Failed to ask AI about this concept.');
    } finally {
      setIsAskingConceptAi(false);
    }
  };

  // Jump to and expand a specific concept card
  const jumpToConcept = (nodeId, tierId = null) => {
    if (detailNodeId) {
      openConceptDetail(nodeId);
      return;
    }
    if (tierId) {
      setCollapsedTiers((prev) => {
        const next = new Set(prev);
        next.delete(tierId);
        return next;
      });
    }
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      next.add(nodeId);
      return next;
    });
    setFocusedNodeId(nodeId);

    setTimeout(() => {
      const el = cardRefs.current[nodeId];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  };

  // Find next recommended unmastered topic (whose prerequisites are mastered)
  const nextRecommended = useMemo(() => {
    for (const tier of roadmapTiers) {
      for (const node of tier.nodes) {
        if (masteredNodeIds.has(node.id)) continue;
        const prereqs = edges.filter((e) => e.target === node.id).map((e) => e.source);
        const allPrereqsMastered = prereqs.every((pid) => masteredNodeIds.has(pid));
        if (allPrereqsMastered) {
          return { node, tierId: tier.id };
        }
      }
    }
    for (const tier of roadmapTiers) {
      const firstTodo = tier.nodes.find((n) => !masteredNodeIds.has(n.id));
      if (firstTodo) return { node: firstTodo, tierId: tier.id };
    }
    return null;
  }, [roadmapTiers, masteredNodeIds, edges]);

  if (detailNode) {
    const isMastered = masteredNodeIds.has(detailNode.id);
    const colorScheme = getNodeColors(detailNode.category);
    const incomingEdges = edges.filter((e) => e.target === detailNode.id);
    const outgoingEdges = edges.filter((e) => e.source === detailNode.id);
    const qaMessages = conceptQaMap[detailNode.id] || [];
    const targetLectureId = detailNode.lectureId || lectureId;

    return (
      <div className="w-full rounded-xl bg-white dark:bg-[#12131c] border border-gray-200 dark:border-[#282a3c] overflow-hidden shadow-sm">
        {/* Detail Page Header */}
        <div className="p-4 sm:px-6 border-b border-gray-200 dark:border-[#282a3c] bg-slate-50/80 dark:bg-[#161826] flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setDetailNodeId(null)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-[#1c1e2b] text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-[#2f3248] hover:bg-gray-100 dark:hover:bg-[#252839] transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Study Roadmap</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(ev) => toggleMastered(detailNode.id, ev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                isMastered
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white dark:bg-[#252839] text-gray-700 dark:text-zinc-300 hover:bg-gray-100 dark:hover:bg-[#2e3247] border border-gray-200 dark:border-[#383d58]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{isMastered ? 'Mastered' : 'Mark Mastered'}</span>
            </button>
          </div>
        </div>

        {/* Detail Page Body */}
        <div className="p-5 sm:p-7 max-w-4xl mx-auto space-y-6">
          {/* Concept Header */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className="px-2.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider border"
                style={{
                  backgroundColor: isDark ? `${colorScheme.bg}25` : colorScheme.badgeBgLight,
                  borderColor: isDark ? colorScheme.border : colorScheme.badgeBorderLight,
                  color: isDark ? colorScheme.text : colorScheme.darkText
                }}
              >
                {detailNode.category || 'Concept'}
              </span>
              <span className="text-xs font-bold text-amber-600 dark:text-amber-400">
                ★ Importance {detailNode.importance || 3}/5
              </span>
              {detailNode.roadmapTier && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800/50 font-medium">
                  Step {detailNode.roadmapTier}
                </span>
              )}
              {detailNode.lectureTitle && (
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  • From: {detailNode.lectureTitle}
                </span>
              )}
            </div>

            <h2 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white">
              {detailNode.label}
            </h2>
          </div>

          {/* Grounded Explanation */}
          <div className="p-4 sm:p-5 rounded-xl bg-slate-50 dark:bg-[#181a28] border border-gray-200 dark:border-[#2c3048] space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              <BookOpen className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
              <span>Topic Overview</span>
            </div>
            <p className="text-sm text-gray-700 dark:text-gray-200 leading-relaxed">
              {detailNode.description || 'Core concept extracted from your lecture transcript.'}
            </p>
          </div>

          {/* In-Depth Topic Explanation */}
          <div className="p-4 sm:p-6 rounded-xl bg-white dark:bg-[#161826] border border-teal-200/80 dark:border-teal-900/50 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-gray-100 dark:border-[#252839]">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-teal-700 dark:text-teal-300">
                <Sparkles className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                <span>In-Depth Explanation</span>
              </div>
              {conceptExplanationMap[detailNode.id] && (
                <button
                  type="button"
                  onClick={() => fetchInDepthExplanation(detailNode, true)}
                  disabled={isExplainingConcept}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-[#222536] text-gray-700 dark:text-gray-200 hover:bg-slate-200 dark:hover:bg-[#2b2f44] disabled:opacity-50 transition-colors"
                  title="Regenerate in-depth explanation"
                >
                  <RefreshCw className={`h-3 w-3 ${isExplainingConcept ? 'animate-spin' : ''}`} />
                  <span>{isExplainingConcept ? 'Generating...' : 'Regenerate'}</span>
                </button>
              )}
            </div>

            {isExplainingConcept && !conceptExplanationMap[detailNode.id] ? (
              <div className="py-6 flex flex-col items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <Loader2 className="h-5 w-5 animate-spin text-teal-600 dark:text-teal-400" />
                <span>Generating in-depth explanation for {detailNode.label}...</span>
              </div>
            ) : conceptExplainError && !conceptExplanationMap[detailNode.id] ? (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 flex items-center justify-between gap-3 text-xs text-red-700 dark:text-red-300">
                <span>{conceptExplainError}</span>
                <button
                  type="button"
                  onClick={() => fetchInDepthExplanation(detailNode, true)}
                  className="px-2.5 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700 shrink-0"
                >
                  Retry
                </button>
              </div>
            ) : conceptExplanationMap[detailNode.id] ? (
              <div className="text-sm text-gray-800 dark:text-gray-200 leading-relaxed">
                <MarkdownMessage content={conceptExplanationMap[detailNode.id]} />
              </div>
            ) : (
              <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-300">
                  Want a deeper breakdown with intuition, mechanics, concrete examples, and exam tips?
                </p>
                <button
                  type="button"
                  onClick={() => fetchInDepthExplanation(detailNode, true)}
                  disabled={isExplainingConcept}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white shadow-xs disabled:opacity-50 transition-colors shrink-0"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Generate In-Depth Explanation</span>
                </button>
              </div>
            )}
          </div>

          {/* Study Tip */}
          {detailNode.studyTip && (
            <div className="p-4 rounded-xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/40 flex items-start gap-2.5 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
              <Lightbulb className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold block mb-0.5">How to Study This Topic</span>
                <span>{detailNode.studyTip}</span>
              </div>
            </div>
          )}

          {/* Prerequisites & Unlocks Next */}
          {(incomingEdges.length > 0 || outgoingEdges.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-sky-50/60 dark:bg-sky-950/20 border border-sky-200 dark:border-sky-900/40 space-y-2.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-sky-800 dark:text-sky-300">
                  Learn Before This ({incomingEdges.length})
                </h4>
                {incomingEdges.length === 0 ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400 italic">
                    Foundational topic — no prerequisites required.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {incomingEdges.map((e) => {
                      const src = nodeMap.get(e.source);
                      return src ? (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => openConceptDetail(src.id)}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-[#1c1e2b] text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/40 transition-colors"
                        >
                          {src.label}
                        </button>
                      ) : null;
                    })}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/40 space-y-2.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  Unlocks Next ({outgoingEdges.length})
                </h4>
                {outgoingEdges.length === 0 ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400 italic">
                    Culminating topic in this learning sequence.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {outgoingEdges.map((e) => {
                      const trg = nodeMap.get(e.target);
                      return trg ? (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => openConceptDetail(trg.id)}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-[#1c1e2b] text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 inline-flex items-center gap-1 transition-colors"
                        >
                          <span>{trg.label}</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : null;
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Mastery Quiz Section */}
          <div
            ref={quizSectionRef}
            className="p-4 sm:p-6 rounded-xl bg-white dark:bg-[#161826] border border-indigo-200/80 dark:border-indigo-900/50 space-y-4 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-gray-100 dark:border-[#252839]">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                <HelpCircle className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Mastery Quiz</span>
              </div>
              {quizMap[detailNode.id]?.questions?.length > 0 && (
                <button
                  type="button"
                  onClick={() => fetchConceptQuiz(detailNode, true)}
                  disabled={isGeneratingQuiz}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-[#222536] text-gray-700 dark:text-gray-200 hover:bg-slate-200 dark:hover:bg-[#2b2f44] disabled:opacity-50 transition-colors"
                >
                  <RotateCcw className={`h-3 w-3 ${isGeneratingQuiz ? 'animate-spin' : ''}`} />
                  <span>{isGeneratingQuiz ? 'Generating...' : 'New Quiz'}</span>
                </button>
              )}
            </div>

            {isGeneratingQuiz && !quizMap[detailNode.id]?.questions?.length ? (
              <div className="py-6 flex flex-col items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <Loader2 className="h-5 w-5 animate-spin text-indigo-600 dark:text-indigo-400" />
                <span>Creating mastery quiz for {detailNode.label}...</span>
              </div>
            ) : quizError && !quizMap[detailNode.id]?.questions?.length ? (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 flex items-center justify-between gap-3 text-xs text-red-700 dark:text-red-300">
                <span>{quizError}</span>
                <button
                  type="button"
                  onClick={() => fetchConceptQuiz(detailNode, true)}
                  className="px-2.5 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700 shrink-0"
                >
                  Retry
                </button>
              </div>
            ) : !quizMap[detailNode.id]?.questions?.length ? (
              <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-300">
                  Test your understanding of <strong>{detailNode.label}</strong> with a quick 5-question quiz. Score 70% or higher to mark this topic mastered.
                </p>
                <button
                  type="button"
                  onClick={() => fetchConceptQuiz(detailNode, true)}
                  disabled={isGeneratingQuiz}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs disabled:opacity-50 transition-colors shrink-0"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span>Attend Quiz</span>
                </button>
              </div>
            ) : (() => {
              const quiz = quizMap[detailNode.id];
              const answers = quizAnswersMap[detailNode.id] || {};
              const isSubmitted = Boolean(quizSubmittedMap[detailNode.id]);
              const score = quizScoresMap[detailNode.id];
              const answeredCount = Object.keys(answers).length;
              const allAnswered = answeredCount === quiz.questions.length;

              return (
                <div className="space-y-4">
                  {isSubmitted && score && (
                    <div
                      className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        score.passed
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
                          : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <Award className={`h-5 w-5 shrink-0 mt-0.5 ${score.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`} />
                        <div>
                          <p className="text-sm font-bold">
                            {score.passed
                              ? `Topic Mastered! You scored ${score.correct}/${score.total} (${score.pct}%)`
                              : `Keep Practicing — You scored ${score.correct}/${score.total} (${score.pct}%)`}
                          </p>
                          <p className="text-xs opacity-90 mt-0.5">
                            {score.passed
                              ? 'Great job! This topic has been marked as mastered in your Study Roadmap.'
                              : 'Score 70% or higher to verify mastery. Review the explanations below and try again.'}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => fetchConceptQuiz(detailNode, true)}
                        disabled={isGeneratingQuiz}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-[#1c1e2b] border border-gray-200 dark:border-[#2f3248] text-gray-800 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-[#252839] shrink-0"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Retake New Quiz</span>
                      </button>
                    </div>
                  )}

                  <div className="space-y-4">
                    {quiz.questions.map((q, qIdx) => {
                      const selectedIdx = answers[qIdx];
                      const isCorrect = selectedIdx === q.correctIndex;

                      return (
                        <div
                          key={qIdx}
                          className="p-4 rounded-lg bg-slate-50/80 dark:bg-[#181a28] border border-gray-200 dark:border-[#2c3048] space-y-3"
                        >
                          <p className="text-xs sm:text-sm font-semibold text-gray-900 dark:text-gray-100">
                            {qIdx + 1}. {q.question}
                          </p>

                          <div className="grid grid-cols-1 gap-2">
                            {q.options.map((opt, oIdx) => {
                              const isSelected = selectedIdx === oIdx;
                              const isRightOpt = oIdx === q.correctIndex;

                              let cls =
                                'bg-white dark:bg-[#1d2032] border-gray-200 dark:border-[#2b2f48] text-gray-700 dark:text-gray-200 hover:border-indigo-400 dark:hover:border-indigo-500';
                              if (!isSubmitted && isSelected) {
                                cls =
                                  'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-500 text-indigo-900 dark:text-indigo-200 ring-1 ring-indigo-500/30';
                              } else if (isSubmitted && isRightOpt) {
                                cls =
                                  'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-500 text-emerald-900 dark:text-emerald-200';
                              } else if (isSubmitted && isSelected && !isRightOpt) {
                                cls =
                                  'bg-rose-50 dark:bg-rose-950/35 border-rose-500 text-rose-900 dark:text-rose-200';
                              }

                              return (
                                <button
                                  key={oIdx}
                                  type="button"
                                  disabled={isSubmitted}
                                  onClick={() => selectQuizAnswer(detailNode.id, qIdx, oIdx)}
                                  className={`w-full text-left px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 transition-colors ${cls}`}
                                >
                                  <span>
                                    <strong className="mr-1.5">{String.fromCharCode(65 + oIdx)}.</strong>
                                    {opt}
                                  </span>
                                  {isSubmitted && isRightOpt && (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                  )}
                                  {isSubmitted && isSelected && !isRightOpt && (
                                    <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
                                  )}
                                </button>
                              );
                            })}
                          </div>

                          {isSubmitted && q.explanation && (
                            <p className={`text-xs pt-1 ${isCorrect ? 'text-emerald-700 dark:text-emerald-300' : 'text-gray-600 dark:text-gray-300'}`}>
                              <strong>Explanation:</strong> {q.explanation}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {!isSubmitted && (
                    <div className="flex items-center justify-between gap-3 pt-1">
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {answeredCount}/{quiz.questions.length} answered
                      </span>
                      <button
                        type="button"
                        disabled={!allAnswered}
                        onClick={() => submitConceptQuiz(detailNode)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white shadow-xs transition-colors"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Submit Quiz</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Ask AI About This Concept */}
          <div className="p-4 sm:p-5 rounded-xl bg-slate-50 dark:bg-[#181a28] border border-gray-200 dark:border-[#2c3048] space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <h4 className="text-sm font-bold text-gray-900 dark:text-white">
                  Confused? Ask AI about {detailNode.label}
                </h4>
              </div>
              <span className="text-[11px] text-gray-500 dark:text-gray-400">
                AI Concept Tutor
              </span>
            </div>

            {/* Quick Question Chips */}
            {qaMessages.length === 0 && (
              <div className="flex flex-wrap gap-2">
                {[
                  `Explain ${detailNode.label} in simple terms`,
                  `Give a clear example of ${detailNode.label}`,
                  `Why is ${detailNode.label} important?`
                ].map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={isAskingConceptAi}
                    onClick={() => handleAskConceptAi(q)}
                    className="text-xs px-3 py-1.5 rounded-full bg-white dark:bg-[#1c1e2b] text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-[#2f3248] hover:border-teal-500 hover:text-teal-700 dark:hover:text-teal-300 transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            {/* Q&A Messages */}
            {qaMessages.length > 0 && (
              <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                {qaMessages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3 rounded-lg text-xs leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-teal-600 text-white ml-8'
                        : 'bg-white dark:bg-[#1d2032] text-gray-800 dark:text-gray-200 border border-gray-200 dark:border-[#2b2f48] mr-4'
                    }`}
                  >
                    <MarkdownMessage content={m.content} isUser={m.role === 'user'} />
                  </div>
                ))}
                {isAskingConceptAi && (
                  <div className="p-3 rounded-lg bg-white dark:bg-[#1d2032] border border-gray-200 dark:border-[#2b2f48] inline-flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                    <span>Thinking...</span>
                  </div>
                )}
              </div>
            )}

            {conceptAiError && (
              <p className="text-xs text-rose-600 dark:text-rose-400">{conceptAiError}</p>
            )}

            {/* Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAskConceptAi();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={conceptQuestion}
                onChange={(e) => setConceptQuestion(e.target.value)}
                placeholder={`Ask a question or follow-up about ${detailNode.label}...`}
                disabled={isAskingConceptAi}
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-white dark:bg-[#1c1e2b] text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-[#2f3248] focus:outline-none focus:border-teal-500"
              />
              <button
                type="submit"
                disabled={isAskingConceptAi || !conceptQuestion.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white transition-colors"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Ask</span>
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full rounded-lg bg-slate-50 dark:bg-[#12131c] border border-gray-200 dark:border-[#282a3c] overflow-hidden flex flex-col transition-colors shadow-sm">
      {/* Top Toolbar */}
      <div className="p-3.5 sm:px-5 border-b border-gray-200 dark:border-[#282a3c] bg-white/80 dark:bg-[#161826]/90 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Badge, Search & Filters */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-600 text-white shadow-sm">
            <Compass className="h-3.5 w-3.5" />
            <span>Study Roadmap</span>
          </div>

          {/* Search Input */}
          <div className="flex items-center bg-slate-50 dark:bg-[#1c1e2b] px-2.5 py-1 rounded-lg border border-gray-200 dark:border-[#2f3248]">
            <Search className="h-3.5 w-3.5 text-gray-400 dark:text-gray-500 mr-2 shrink-0 pointer-events-none" />
            <input
              id="input-search-learning-map"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search concept..."
              className="py-1 text-xs bg-transparent text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none w-36 sm:w-44"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 ml-1"
                title="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Mastery Status Filter */}
          <div className="flex items-center bg-slate-50 dark:bg-[#1c1e2b] p-0.5 rounded-lg border border-gray-200 dark:border-[#2f3248]">
            {[
              { id: 'all', label: 'All' },
              { id: 'todo', label: 'To Study' },
              { id: 'mastered', label: 'Mastered' }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setMasteryFilter(tab.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  masteryFilter === tab.id
                    ? 'bg-teal-600 text-white shadow-xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Category Filter Pills */}
          {categories.length > 2 && (
            <div className="hidden xl:flex items-center gap-1 bg-slate-50 dark:bg-[#1c1e2b] p-1 rounded-lg border border-gray-200 dark:border-[#2f3248] max-w-[300px] overflow-x-auto scrollbar-none">
              {categories.slice(0, 4).map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                    selectedCategory === cat
                      ? 'bg-teal-600 text-white shadow-xs'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-[#252839]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Next Recommended, Mastery Progress & Regenerate */}
        <div className="flex items-center gap-2 flex-wrap">
          {nextRecommended && (
            <button
              onClick={() => jumpToConcept(nextRecommended.node.id, nextRecommended.tierId)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors"
              title={`Jump to next recommended topic: ${nextRecommended.node.label}`}
            >
              <Play className="h-3 w-3 fill-current" />
              <span>Next: {nextRecommended.node.label.length > 20 ? `${nextRecommended.node.label.slice(0, 20)}…` : nextRecommended.node.label}</span>
            </button>
          )}

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="font-semibold text-emerald-800 dark:text-emerald-300">
              {masteredCount}/{nodes.length} Mastered ({masteryPercent}%)
            </span>
          </div>

          {onRegenerate && (
            <button
              onClick={onRegenerate}
              disabled={isRegenerating}
              title="Re-compute roadmap using AI"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-[#1c1e2b] text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 border border-gray-200 dark:border-[#2f3248] shadow-sm transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRegenerating ? 'animate-spin text-emerald-600' : ''}`} />
              <span className="hidden md:inline">Regenerate</span>
            </button>
          )}
        </div>
      </div>

      {/* Focus Path Banner */}
      {focusedNodeId && nodeMap.get(focusedNodeId) && (
        <div className="px-5 py-2.5 bg-indigo-50/90 dark:bg-indigo-950/40 border-b border-indigo-200 dark:border-indigo-800/50 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <GitBranch className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="text-indigo-900 dark:text-indigo-200 font-medium">
              Tracing learning path for <strong>{nodeMap.get(focusedNodeId).label}</strong>:
            </span>
            <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-900/50 text-sky-800 dark:text-sky-300 text-[11px] font-medium">
              {focusPrereqIds.size} {focusPrereqIds.size === 1 ? 'prerequisite' : 'prerequisites'}
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-[11px] font-medium">
              unlocks {focusNextIds.size} {focusNextIds.size === 1 ? 'topic' : 'topics'}
            </span>
          </div>
          <button
            onClick={() => setFocusedNodeId(null)}
            className="text-indigo-700 dark:text-indigo-300 hover:underline font-semibold flex items-center gap-1"
          >
            <X className="h-3.5 w-3.5" />
            <span>Clear Path Focus</span>
          </button>
        </div>
      )}

      {/* Study Roadmap Content */}
      <div className="w-full p-5 sm:p-7 space-y-6 bg-slate-50/50 dark:bg-[#12131c]">
        {/* Roadmap Header */}
        <div className="max-w-4xl mx-auto space-y-2 text-center">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center justify-center gap-2">
            <Compass className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <span>Interactive Step-by-Step Study Roadmap</span>
          </h3>
          <p className="text-xs text-gray-600 dark:text-gray-400 max-w-xl mx-auto">
            Click any topic to expand study tips, trace prerequisite paths, or jump directly between connected concepts.
          </p>
        </div>

        {/* Tiered Step Cards */}
        {roadmapTiers.length === 0 ? (
          <div className="max-w-xl mx-auto bg-white dark:bg-[#181a28] border border-gray-200 dark:border-[#2c3048] rounded-xl p-8 text-center space-y-2">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
              No concepts match your current filter.
            </p>
            <button
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('ALL');
                setMasteryFilter('all');
              }}
              className="text-xs text-teal-600 dark:text-teal-400 hover:underline font-medium"
            >
              Clear all filters
            </button>
          </div>
        ) : (
          <div className="max-w-4xl mx-auto space-y-5">
            {roadmapTiers.map((tier) => {
              const isCollapsed = collapsedTiers.has(tier.id);
              const tierMastered = tier.nodes.filter((n) => masteredNodeIds.has(n.id)).length;
              const tierPct = tier.nodes.length ? Math.round((tierMastered / tier.nodes.length) * 100) : 0;

              return (
                <div
                  key={tier.id}
                  className="bg-white dark:bg-[#181a28] border border-gray-200 dark:border-[#2c3048] rounded-xl p-5 sm:p-6 shadow-sm space-y-4"
                >
                  {/* Collapsible Step Header */}
                  <button
                    type="button"
                    onClick={() => toggleTierCollapse(tier.id)}
                    className="w-full text-left border-b border-gray-100 dark:border-[#262a40] pb-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 group"
                  >
                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold text-xs flex items-center justify-center border border-emerald-300 dark:border-emerald-800 shrink-0">
                          {tier.stepNumber}
                        </span>
                        <span className="group-hover:text-teal-600 dark:group-hover:text-teal-400 transition-colors">
                          {tier.title}
                        </span>
                      </h4>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {tier.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 self-start sm:self-center">
                      <div className="flex flex-col items-end gap-1">
                        <span className="text-[11px] font-semibold text-gray-600 dark:text-gray-300">
                          {tierMastered}/{tier.nodes.length} mastered
                        </span>
                        <div className="w-24 h-1.5 rounded-full bg-gray-200 dark:bg-[#252839] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                            style={{ width: `${tierPct}%` }}
                          />
                        </div>
                      </div>
                      {isCollapsed ? (
                        <ChevronRight className="h-4 w-4 text-gray-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-gray-400" />
                      )}
                    </div>
                  </button>

                  {/* Grid of Interactive Concept Cards */}
                  {!isCollapsed && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {tier.nodes.map((node) => {
                        const isMastered = masteredNodeIds.has(node.id);
                        const isExpanded = expandedNodeIds.has(node.id);
                        const colorScheme = getNodeColors(node.category);

                        const incomingEdges = edges.filter((e) => e.target === node.id);
                        const outgoingEdges = edges.filter((e) => e.source === node.id);

                        const isFocused = focusedNodeId === node.id;
                        const isPrereqInFocus = focusPrereqIds.has(node.id);
                        const isNextInFocus = focusNextIds.has(node.id);
                        const isDimmed =
                          focusedNodeId && !isFocused && !isPrereqInFocus && !isNextInFocus;

                        return (
                          <div
                            key={node.id}
                            ref={(el) => {
                              cardRefs.current[node.id] = el;
                            }}
                            onClick={() => openConceptDetail(node.id)}
                            className={`p-4 rounded-lg border transition-all flex flex-col justify-between space-y-3 cursor-pointer ${
                              isFocused
                                ? 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-400 dark:border-indigo-500 ring-2 ring-indigo-500/20'
                                : isPrereqInFocus
                                ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-400 dark:border-sky-600'
                                : isNextInFocus
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-400 dark:border-emerald-600'
                                : isMastered
                                ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-300 dark:border-emerald-800/60'
                                : 'bg-gray-50/70 dark:bg-[#1d2032] border-gray-200 dark:border-[#2b2f48] hover:border-teal-400/70 dark:hover:border-teal-500/50'
                            } ${isDimmed ? 'opacity-45' : 'opacity-100'}`}
                          >
                            <div className="space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border"
                                    style={{
                                      backgroundColor: isDark ? `${colorScheme.bg}25` : colorScheme.badgeBgLight,
                                      borderColor: isDark ? colorScheme.border : colorScheme.badgeBorderLight,
                                      color: isDark ? colorScheme.text : colorScheme.darkText
                                    }}
                                  >
                                    {node.category || 'Concept'}
                                  </span>
                                  {isPrereqInFocus && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200">
                                      Learn First
                                    </span>
                                  )}
                                  {isNextInFocus && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200">
                                      Unlocks Next
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-600 dark:text-amber-400 shrink-0">
                                  <span>★ {node.importance || 3}/5</span>
                                  {isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-gray-400" />
                                  )}
                                </div>
                              </div>

                              <h5 className="text-sm font-bold text-gray-900 dark:text-white leading-snug">
                                {node.label}
                              </h5>

                              {node.lectureTitle && (
                                <p className="text-[11px] font-medium text-teal-700 dark:text-teal-400 truncate">
                                  From: {node.lectureTitle}
                                </p>
                              )}

                              <p className={`text-xs text-gray-600 dark:text-gray-300 leading-relaxed ${isExpanded ? '' : 'line-clamp-2'}`}>
                                {node.description || 'Core concept extracted from lecture analysis.'}
                              </p>

                              {/* Expanded Study Tip */}
                              {isExpanded && node.studyTip && (
                                <div className="p-2.5 rounded-md bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-800/40 flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                                  <Lightbulb className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                  <span>{node.studyTip}</span>
                                </div>
                              )}
                            </div>

                            {/* Prerequisites & Clickable Consequences Chips */}
                            <div className="space-y-2 pt-2 border-t border-gray-200/60 dark:border-[#2b2f48]">
                              {incomingEdges.length > 0 && (
                                <div className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-sky-700 dark:text-sky-400">Prerequisites:</span>
                                  {(isExpanded ? incomingEdges : incomingEdges.slice(0, 2)).map((e) => {
                                    const src = nodeMap.get(e.source);
                                    return src ? (
                                      <button
                                        key={e.id}
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          jumpToConcept(src.id);
                                        }}
                                        className="bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 text-sky-800 dark:text-sky-300 px-1.5 py-0.5 rounded text-[10px] border border-sky-200 dark:border-sky-900 inline-flex items-center gap-1 transition-colors"
                                        title={`Jump to ${src.label}`}
                                      >
                                        <span>{src.label}</span>
                                      </button>
                                    ) : null;
                                  })}
                                </div>
                              )}

                              {outgoingEdges.length > 0 && (
                                <div className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">Leads to:</span>
                                  {(isExpanded ? outgoingEdges : outgoingEdges.slice(0, 2)).map((e) => {
                                    const trg = nodeMap.get(e.target);
                                    return trg ? (
                                      <button
                                        key={e.id}
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          jumpToConcept(trg.id);
                                        }}
                                        className="bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 px-1.5 py-0.5 rounded text-[10px] border border-emerald-200 dark:border-emerald-900 inline-flex items-center gap-1 transition-colors"
                                        title={`Jump to ${trg.label}`}
                                      >
                                        <span>{trg.label}</span>
                                        <ArrowRight className="h-2.5 w-2.5" />
                                      </button>
                                    ) : null;
                                  })}
                                </div>
                              )}

                              {/* Action Row: Mastery, Quiz & Trace Path */}
                              <div className="flex items-center justify-between gap-2 pt-1.5 flex-wrap">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={(ev) => toggleMastered(node.id, ev)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold transition-colors ${
                                      isMastered
                                        ? 'bg-emerald-600 text-white shadow-xs'
                                        : 'bg-white dark:bg-[#252839] text-gray-700 dark:text-zinc-300 hover:bg-gray-100 dark:hover:bg-[#2e3247] border border-gray-200 dark:border-[#383d58]'
                                    }`}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>{isMastered ? 'Mastered' : 'Mark Mastered'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={(ev) => openConceptQuiz(node, ev)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors"
                                    title={`Attend a quick quiz on ${node.label}`}
                                  >
                                    <HelpCircle className="h-3.5 w-3.5" />
                                    <span>
                                      {quizScoresMap[node.id]
                                        ? `Quiz: ${quizScoresMap[node.id].pct}%`
                                        : 'Attend Quiz'}
                                    </span>
                                  </button>
                                </div>

                                {(incomingEdges.length > 0 || outgoingEdges.length > 0) && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setFocusedNodeId((prev) => (prev === node.id ? null : node.id));
                                    }}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                                      isFocused
                                        ? 'bg-indigo-600 text-white'
                                        : 'text-indigo-700 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'
                                    }`}
                                  >
                                    <GitBranch className="h-3 w-3" />
                                    <span>{isFocused ? 'Tracing' : 'Trace Path'}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
