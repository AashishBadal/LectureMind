import { logger } from '../../utils/logger.js';
import { generateWithRetry } from './client.js';
import { parseAndValidateJson } from './geminiErrors.js';

// Category color palette for visual graph rendering
const CATEGORY_COLORS = {
  'core principle': '#6366f1', // Indigo
  'mathematical model': '#06b6d4', // Cyan
  'algorithm': '#10b981', // Emerald
  'architectural component': '#8b5cf6', // Violet
  'practical tool': '#f59e0b', // Amber
  'historical precedent': '#ec4899', // Pink
  'general': '#64748b' // Slate
};

function getCategoryColor(category = '') {
  const normalized = category.toLowerCase().trim();
  for (const [key, color] of Object.entries(CATEGORY_COLORS)) {
    if (normalized.includes(key)) return color;
  }
  return CATEGORY_COLORS.general;
}

/**
 * Computes deterministic initial (x, y) coordinates for nodes
 * Arranges nodes in hierarchical topological tiers based on edge directions and importance.
 */
function computeInitialLayout(nodes, edges) {
  const width = 1100;
  const height = 750;

  // Build adjacency and compute in-degrees
  const inDegree = new Map();
  const adjList = new Map();

  nodes.forEach((n) => {
    inDegree.set(n.id, 0);
    adjList.set(n.id, []);
  });

  edges.forEach((e) => {
    if (inDegree.has(e.target)) {
      inDegree.set(e.target, inDegree.get(e.target) + 1);
    }
    if (adjList.has(e.source)) {
      adjList.get(e.source).push(e.target);
    }
  });

  // Assign topological rank / layer
  const layers = new Map();
  const queue = [];

  // Start with root nodes (inDegree === 0)
  nodes.forEach((n) => {
    if (inDegree.get(n.id) === 0) {
      layers.set(n.id, 0);
      queue.push(n.id);
    }
  });

  // If all nodes have in-degree > 0 (cycle), pick the highest importance nodes as roots
  if (queue.length === 0 && nodes.length > 0) {
    const highestImp = Math.max(...nodes.map((n) => n.importance || 3));
    nodes.filter((n) => (n.importance || 3) === highestImp).forEach((n) => {
      layers.set(n.id, 0);
      queue.push(n.id);
    });
  }

  // BFS layering with cycle protection (max layer depth = nodes.length - 1)
  const maxLayer = Math.max(0, nodes.length - 1);
  let iterations = 0;
  const maxIterations = nodes.length * (edges.length + 1) + 100;

  while (queue.length > 0 && iterations < maxIterations) {
    iterations++;
    const curr = queue.shift();
    const currLayer = layers.get(curr) || 0;
    if (currLayer >= maxLayer) continue;

    const neighbors = adjList.get(curr) || [];
    neighbors.forEach((nxt) => {
      const nextLayer = Math.min(maxLayer, currLayer + 1);
      if (!layers.has(nxt) || nextLayer > layers.get(nxt)) {
        layers.set(nxt, nextLayer);
        queue.push(nxt);
      }
    });
  }

  // Assign fallback layer for any unvisited nodes based on importance (5 -> 0, 1 -> 4)
  nodes.forEach((n) => {
    if (!layers.has(n.id)) {
      const imp = Math.min(5, Math.max(1, n.importance || 3));
      layers.set(n.id, 5 - imp);
    }
  });

  // Group nodes by layer
  const layerBuckets = new Map();
  nodes.forEach((n) => {
    const layer = layers.get(n.id) || 0;
    if (!layerBuckets.has(layer)) {
      layerBuckets.set(layer, []);
    }
    layerBuckets.get(layer).push(n);
  });

  const sortedLayerKeys = Array.from(layerBuckets.keys()).sort((a, b) => a - b);
  const totalLayers = sortedLayerKeys.length;
  const yPadding = 90;
  const yAvailable = height - yPadding * 2;
  const yStep = totalLayers > 1 ? yAvailable / (totalLayers - 1) : 0;

  const positionedNodes = [];

  sortedLayerKeys.forEach((layerKey, layerIdx) => {
    const tierNodes = layerBuckets.get(layerKey);
    const y = totalLayers > 1 ? Math.round(yPadding + layerIdx * yStep) : Math.round(height / 2);
    const count = tierNodes.length;
    const xPadding = 120;
    const xAvailable = width - xPadding * 2;
    const xStep = count > 1 ? xAvailable / (count - 1) : 0;

    tierNodes.forEach((node, idx) => {
      const x = count > 1 ? Math.round(xPadding + idx * xStep) : Math.round(width / 2);
      positionedNodes.push({
        ...node,
        x,
        y,
        position: { x, y },
        tier: layerIdx
      });
    });
  });

  return positionedNodes;
}

/**
 * Validates learning map graph integrity.
 * Ensures:
 * 1. Nodes array is valid and non-empty.
 * 2. Every edge references a source and target that exists in nodes.
 * 3. Self-loops are filtered.
 *
 * @param {object} mapData
 * @returns {{ valid: boolean, errors: string[], sanitizedMapData: object }}
 */
export function validateLearningMapIntegrity(mapData) {
  const errors = [];
  if (!mapData || typeof mapData !== 'object') {
    return { valid: false, errors: ['Map data must be an object.'], sanitizedMapData: null };
  }

  const nodes = Array.isArray(mapData.nodes) ? mapData.nodes : [];
  if (nodes.length === 0) {
    errors.push('Map data contains no nodes.');
  }

  const validNodeIdSet = new Set(nodes.map((n) => n.id));
  const sanitizedEdges = [];

  const rawEdges = Array.isArray(mapData.edges) ? mapData.edges : [];
  for (const [idx, edge] of rawEdges.entries()) {
    if (!edge || typeof edge !== 'object') {
      errors.push(`Edge at index ${idx} is not an object.`);
      continue;
    }

    if (!validNodeIdSet.has(edge.source)) {
      errors.push(`Edge at index ${idx} has invalid source "${edge.source}".`);
      continue;
    }
    if (!validNodeIdSet.has(edge.target)) {
      errors.push(`Edge at index ${idx} has invalid target "${edge.target}".`);
      continue;
    }
    if (edge.source === edge.target) {
      errors.push(`Edge at index ${idx} is an invalid self-loop.`);
      continue;
    }

    sanitizedEdges.push(edge);
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitizedMapData: {
      ...mapData,
      nodes,
      edges: sanitizedEdges
    }
  };
}

/**
 * Synthesizes extracted concepts and relationships into a structured learning map graph
 * @param {Array<object>} concepts
 * @param {Array<object>} relationships
 * @param {object} [options]
 * @returns {Promise<{ nodes: Array<object>, edges: Array<object>, summaryStats: object, layoutConfig: object }>}
 */
function inferConceptCategory(name = '', description = '', existing = '') {
  if (existing && existing.toLowerCase() !== 'general') return existing;
  const text = `${name} ${description}`.toLowerCase();
  if (/(ide|install|setup|file naming|extension|project creation|interpreter|compiler|pip|module|import)/.test(text)) {
    return 'Practical Tool';
  }
  if (/(operator|precedence|arithmetic|logical|comparison|math|equation|formula|matrix|probability)/.test(text)) {
    return 'Mathematical Model';
  }
  if (/(algorithm|loop|while|for |range|conditional|if-else|if-elif|recursion|sort|search|iteration|calculator)/.test(text)) {
    return 'Algorithm';
  }
  if (/(list|tuple|dict|dictionary|set |string|array|indexing|slicing|class|object|oop|inheritance|component|architecture)/.test(text)) {
    return 'Architectural Component';
  }
  if (/(history|origin|version|creator|precedent)/.test(text)) {
    return 'Historical Precedent';
  }
  return 'Core Principle';
}

function buildDeterministicRoadmap(rawNodes, edges) {
  const inDegree = new Map();
  const outDegree = new Map();
  rawNodes.forEach((n) => {
    inDegree.set(n.id, 0);
    outDegree.set(n.id, 0);
  });
  edges.forEach((e) => {
    if (inDegree.has(e.target)) inDegree.set(e.target, inDegree.get(e.target) + 1);
    if (outDegree.has(e.source)) outDegree.set(e.source, outDegree.get(e.source) + 1);
  });

  // Score each node from foundational (low score -> Step 1) to advanced (high score -> Step 3)
  const scored = rawNodes.map((n, idx) => {
    const labelLower = (n.label || '').toLowerCase();
    const text = `${n.label} ${n.description}`.toLowerCase();
    // Base score: chronological appearance in the lecture (0.0 -> 3.0)
    let score = (idx / Math.max(1, rawNodes.length - 1)) * 3.0;

    // Strong Step 1 (Setup & Basics) signals
    if (/(install|setup|ide|extension|file naming|project creation|interpreter|comment|naming convention|case sensitivity|print function|printing variable|variable definition|data type|input\(|type conversion|string to number)/.test(labelLower)) {
      score -= 2.5;
    }

    // Strong Step 2 (Operators, Control Flow, Strings) signals
    if (/(operator|precedence|if-else|conditional|loop|while|for |range|string |indexing|slicing|concatenation|replacement|searching)/.test(labelLower)) {
      score += 0.2;
    }

    // Strong Step 3 (Data Structures, Functions, Modules, Projects) signals
    if (/(list|tuple|set |dictionary|function|parameter|default value|module|import|calculator|project|oop|class|object|file |exception|error|built-in)/.test(labelLower)) {
      score += 2.2;
    }

    // Topological edge influence (prerequisites earlier, dependents later)
    const inD = inDegree.get(n.id) || 0;
    const outD = outDegree.get(n.id) || 0;
    score += Math.min(1.5, inD * 0.35) - Math.min(1.5, outD * 0.35);

    // Subtle tie-breaker for secondary text hints
    if (/(advanced|mini calculator|error|warning)/.test(text)) {
      score += 0.4;
    }

    return { node: n, score, idx };
  });

  scored.sort((a, b) => a.score - b.score || a.idx - b.idx);

  const total = scored.length;
  const tier1Cutoff = Math.max(1, Math.ceil(total * 0.32));
  const tier2Cutoff = Math.max(tier1Cutoff + 1, Math.ceil(total * 0.68));

  scored.forEach((entry, rank) => {
    const tier = rank < tier1Cutoff ? 1 : rank < tier2Cutoff ? 2 : 3;
    const n = entry.node;
    n.roadmapTier = tier;
    n.roadmapOrder = rank + 1;
    n.category = inferConceptCategory(n.label, n.description, n.category);
    n.color = getCategoryColor(n.category);
    n.studyTip =
      tier === 1
        ? `Start by mastering the core rules and syntax of ${n.label} with simple examples.`
        : tier === 2
        ? `Practice combining ${n.label} with foundational concepts from Step 1.`
        : `Apply ${n.label} in realistic mini-problems to solidify end-to-end understanding.`;
  });
}

function parseRoadmapJsonResilient(raw) {
  try {
    return parseAndValidateJson(raw);
  } catch (_) {
    let cleaned = String(raw).trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/^\{\s*\{/, '{')
      .replace(/,\s*([\]}])/g, '$1');

    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const items = [];
      const rowRegex = /\[\s*(\d+)\s*,\s*([123])\s*,\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\]/g;
      let m;
      while ((m = rowRegex.exec(cleaned)) !== null) {
        items.push([Number(m[1]), Number(m[2]), Number(m[3]), m[4], m[5].replace(/\\"/g, '"')]);
      }

      const links = [];
      const linkRegex = /\[\s*(\d+)\s*,\s*(\d+)\s*,\s*"([^"]+)"\s*\]/g;
      while ((m = linkRegex.exec(cleaned)) !== null) {
        links.push([Number(m[1]), Number(m[2]), m[3]]);
      }

      return items.length > 0 ? { items, links } : null;
    }
  }
}

async function synthesizeStudyRoadmapWithAI(rawNodes, { lectureTitle = '' } = {}) {
  try {
    const compactConcepts = rawNodes.map((n, idx) => [idx, n.label, n.importance || 3]);

    const prompt = `Organize these ${rawNodes.length} lecture concepts into a clear, logical 3-step Study Roadmap for${lectureTitle ? ` "${lectureTitle}"` : ' this lecture'}.

CONCEPTS ([index, name, importance]):
${JSON.stringify(compactConcepts)}

Rules:
- FIRST, filter out non-curriculum items! If any item is an opinion, prediction, motivational quote, career advice, channel promotion, or offhand remark rather than a learnable study topic (for example: "AI won't replace you", "coding in 2027", "stay consistent", "like and subscribe"), put its index in "exclude": [idx, ...] and do NOT include it in "items".
- For EVERY kept learnable concept index, output [index, tier, order, category, studyTip]:
  - tier: 1 (Foundations/Setup/Basics — learn first), 2 (Core Mechanisms/Control Flow/Methods), 3 (Data Structures/Functions/Advanced Applications)
  - order: 1..N logical study order within its tier
  - category: "Core Principle" | "Mathematical Model" | "Algorithm" | "Architectural Component" | "Practical Tool" | "Historical Precedent"
  - studyTip: specific, practical 1-sentence study tip for this concept (max 14 words)
- Include 12 to 25 "links": [[sourceIndex, targetIndex, "prerequisite"|"leads_to"]] for clear learning dependencies between kept concepts.

Return strictly valid JSON:
{
  "exclude": [],
  "items": [[0, 1, 1, "Practical Tool", "Install Python and verify python --version in your terminal."]],
  "links": [[0, 1, "prerequisite"]]
}`;

    const res = await generateWithRetry(
      {
        jsonMode: true,
        temperature: 0.2,
        maxOutputTokens: 4096,
        timeout: 20000
      },
      prompt
    );

    const raw = res?.response?.text();
    if (!raw) return null;
    const parsed = parseRoadmapJsonResilient(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;

    const excludedIds = new Set(
      (Array.isArray(parsed.exclude) ? parsed.exclude : [])
        .map((idx) => rawNodes[Number(idx)]?.id)
        .filter(Boolean)
    );

    const concepts = parsed.items
      .filter((row) => Array.isArray(row) && rawNodes[Number(row[0])] && !excludedIds.has(rawNodes[Number(row[0])].id))
      .map((row) => ({
        id: rawNodes[Number(row[0])].id,
        roadmapTier: Number(row[1]),
        roadmapOrder: Number(row[2]),
        category: row[3],
        studyTip: row[4]
      }));

    const suggestedLinks = Array.isArray(parsed.links)
      ? parsed.links
          .filter(
            (l) =>
              Array.isArray(l) &&
              rawNodes[Number(l[0])] &&
              rawNodes[Number(l[1])] &&
              !excludedIds.has(rawNodes[Number(l[0])].id) &&
              !excludedIds.has(rawNodes[Number(l[1])].id)
          )
          .map((l) => ({
            sourceId: rawNodes[Number(l[0])].id,
            targetId: rawNodes[Number(l[1])].id,
            relationshipType: l[2] || 'prerequisite'
          }))
      : [];

    return { concepts, suggestedLinks, excludedIds };
  } catch (err) {
    logger.warn(`AI Study Roadmap synthesis fallback to deterministic layout: ${err.message}`);
    return null;
  }
}

export const generateLearningMap = async (concepts = [], relationships = [], options = {}) => {
  try {
    if (!Array.isArray(concepts) || concepts.length === 0) {
      return {
        nodes: [],
        edges: [],
        summaryStats: { nodeCount: 0, edgeCount: 0 },
        layoutConfig: { orientation: 'vertical', zoom: 1 }
      };
    }

    // Map concepts into unique graph nodes
    const rawNodes = concepts.map((concept, index) => {
      const id = concept.id || `node-${index + 1}-${concept.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      const importance = concept.importance || 3;
      return {
        id,
        conceptId: concept.id || null,
        label: concept.name,
        description: concept.description || '',
        category: concept.category || 'General',
        importance,
        color: getCategoryColor(concept.category),
        size: 30 + importance * 8
      };
    });

    // Create lookup map by lowercase concept name for edge resolution
    const nodeNameMap = new Map();
    rawNodes.forEach((n) => {
      nodeNameMap.set(n.label.toLowerCase().trim(), n.id);
      if (n.conceptId) {
        nodeNameMap.set(n.conceptId, n.id);
      }
    });

    // Map relationships into graph edges with strict referential integrity
    const validNodeIdSet = new Set(rawNodes.map((n) => n.id));
    const edges = [];
    const seenEdgePairs = new Set();
    (relationships || []).forEach((rel, index) => {
      const sourceId =
        (rel.sourceConceptId && nodeNameMap.get(rel.sourceConceptId)) ||
        nodeNameMap.get(rel.sourceConcept?.name?.toLowerCase()?.trim()) ||
        nodeNameMap.get(rel.sourceConceptName?.toLowerCase()?.trim());
      const targetId =
        (rel.targetConceptId && nodeNameMap.get(rel.targetConceptId)) ||
        nodeNameMap.get(rel.targetConcept?.name?.toLowerCase()?.trim()) ||
        nodeNameMap.get(rel.targetConceptName?.toLowerCase()?.trim());

      // Only add edge if both source and target exist and are non-identical
      if (
        sourceId &&
        targetId &&
        sourceId !== targetId &&
        validNodeIdSet.has(sourceId) &&
        validNodeIdSet.has(targetId)
      ) {
        seenEdgePairs.add(`${sourceId}->${targetId}`);
        edges.push({
          id: rel.id || `edge-${index + 1}-${sourceId}-${targetId}`,
          relationshipId: rel.id || null,
          source: sourceId,
          target: targetId,
          label: rel.relationshipType?.replace(/_/g, ' ') || 'relates to',
          relationshipType: rel.relationshipType || 'relates_to',
          description: rel.description || '',
          weight: rel.weight || 1.0
        });
      }
    });

    // Baseline deterministic roadmap (guarantees instant fallback for every node)
    buildDeterministicRoadmap(rawNodes, edges);

    // Enrich with AI pedagogical tiers, specific study tips, and missing links
    let activeNodes = rawNodes;
    let activeEdges = edges;
    const aiRoadmap = await synthesizeStudyRoadmapWithAI(rawNodes, options);
    if (aiRoadmap) {
      if (aiRoadmap.excludedIds && aiRoadmap.excludedIds.size > 0) {
        activeNodes = rawNodes.filter((n) => !aiRoadmap.excludedIds.has(n.id));
        activeEdges = edges.filter(
          (e) => !aiRoadmap.excludedIds.has(e.source) && !aiRoadmap.excludedIds.has(e.target)
        );
        logger.info(`Filtered ${aiRoadmap.excludedIds.size} non-curriculum items from Study Roadmap.`);
      }

      const activeNodeIdSet = new Set(activeNodes.map((n) => n.id));
      const aiMap = new Map(aiRoadmap.concepts.map((c) => [c.id, c]));
      activeNodes.forEach((node) => {
        const meta = aiMap.get(node.id);
        if (meta) {
          if (meta.roadmapTier >= 1 && meta.roadmapTier <= 3) node.roadmapTier = meta.roadmapTier;
          if (Number.isFinite(meta.roadmapOrder)) node.roadmapOrder = meta.roadmapOrder;
          if (meta.category && typeof meta.category === 'string') {
            node.category = meta.category.trim();
            node.color = getCategoryColor(node.category);
          }
          if (meta.studyTip && typeof meta.studyTip === 'string') {
            node.studyTip = meta.studyTip.trim();
          }
        }
      });

      aiRoadmap.suggestedLinks.forEach((link, idx) => {
        if (
          link.sourceId !== link.targetId &&
          activeNodeIdSet.has(link.sourceId) &&
          activeNodeIdSet.has(link.targetId) &&
          !seenEdgePairs.has(`${link.sourceId}->${link.targetId}`)
        ) {
          seenEdgePairs.add(`${link.sourceId}->${link.targetId}`);
          activeEdges.push({
            id: `edge-ai-${idx + 1}-${link.sourceId}-${link.targetId}`,
            relationshipId: null,
            source: link.sourceId,
            target: link.targetId,
            label: (link.relationshipType || 'prerequisite').replace(/_/g, ' '),
            relationshipType: link.relationshipType || 'prerequisite',
            description: '',
            weight: 0.9
          });
        }
      });
    }

    // Calculate node coordinates
    const nodesWithLayout = computeInitialLayout(activeNodes, activeEdges);

    const learningMapData = {
      nodes: nodesWithLayout,
      edges: activeEdges,
      summaryStats: {
        nodeCount: nodesWithLayout.length,
        edgeCount: activeEdges.length,
        categories: [...new Set(nodesWithLayout.map((n) => n.category))]
      },
      layoutConfig: {
        orientation: 'hierarchical-top-down',
        defaultZoom: 1.0,
        backgroundColor: '#090d16'
      }
    };

    logger.info(`Generated learning map: ${nodesWithLayout.length} nodes, ${edges.length} edges.`);
    return learningMapData;
  } catch (error) {
    logger.error('Error synthesizing learning map:', error);
    throw error;
  }
};
