import { generateWithRetry } from './client.js';
import { parseAndValidateJson, handleGeminiError } from './geminiErrors.js';
import { logger } from '../../utils/logger.js';
import { config } from '../../config/env.js';

// Standard academic relationship types allowed in LectureMind
export const ALLOWED_RELATIONSHIP_TYPES = [
  'related_to',
  'causes',
  'depends_on',
  'contains',
  'example_of',
  'leads_to',
  'contrasts_with',
  'subcategory',
  'part_of',
  'prerequisite'
];

const RELATIONSHIP_EXTRACTION_SYSTEM_INSTRUCTION = `
You are LectureMind's Pedagogical Relationship Identifier.
Your purpose is to discover and formalize genuine academic, causal, hierarchical, and pedagogical relationships between concepts extracted from a classroom lecture.

CRITICAL INSTRUCTIONS & GROUNDING:
1. SOURCE OF TRUTH: Use only the supplied lecture transcript as the source of truth. Identify relationships ONLY when they are directly supported by the lecture context.
2. NO INVENTED FACTS: Do not invent facts or connections that the lecturer did not make or directly state.
3. NO UNSUPPORTED RELATIONSHIPS: Do not create unsupported relationships. If no meaningful relationship exists between certain concepts, do not force one.
4. UNAMBIGUOUS INFORMATION: If information is unclear, omit it rather than inventing it.
5. EXACT CONCEPTS: Only define relationships between the provided known concepts. Do NOT invent new concept names.
6. RELATIONSHIP TYPES: Select the most appropriate relationship type strictly from the allowed list:
   - related_to
   - causes
   - depends_on
   - contains
   - example_of
   - leads_to
   - contrasts_with
   - subcategory
   - part_of
   - prerequisite
7. STRUCTURED OUTPUT: Return strictly valid JSON adhering to the specified schema.
`;

/**
 * Validates relationship integrity against known concept IDs
 * @param {Array<object>} relationships
 * @param {Array<object>} concepts
 * @returns {{ valid: boolean, errors: string[], sanitized: Array<object> }}
 */
export function validateRelationshipIntegrity(relationships, concepts) {
  const errors = [];
  const validConceptIdSet = new Set((concepts || []).map((c) => c.id));
  const conceptNameMap = new Map((concepts || []).map((c) => [c.name.trim().toLowerCase(), c]));
  const sanitized = [];
  const seenEdges = new Set();

  if (!Array.isArray(relationships)) {
    return { valid: false, errors: ['Relationships must be an array.'], sanitized: [] };
  }

  for (const [idx, rel] of relationships.entries()) {
    if (!rel || typeof rel !== 'object') {
      errors.push(`Relationship at index ${idx} is not an object.`);
      continue;
    }

    const srcId = rel.sourceConceptId || conceptNameMap.get((rel.sourceConcept || rel.sourceConceptName || '').toLowerCase().trim())?.id;
    const tgtId = rel.targetConceptId || conceptNameMap.get((rel.targetConcept || rel.targetConceptName || '').toLowerCase().trim())?.id;

    if (!srcId || !validConceptIdSet.has(srcId)) {
      errors.push(`Relationship at index ${idx} references non-existent source concept: "${rel.sourceConcept || rel.sourceConceptId}".`);
      continue;
    }
    if (!tgtId || !validConceptIdSet.has(tgtId)) {
      errors.push(`Relationship at index ${idx} references non-existent target concept: "${rel.targetConcept || rel.targetConceptId}".`);
      continue;
    }
    if (srcId === tgtId) {
      errors.push(`Relationship at index ${idx} is an invalid self-loop (${srcId} -> ${tgtId}).`);
      continue;
    }

    const normalizedType = normalizeRelationshipType(rel.relationshipType);
    const edgeKey = `${srcId}->${tgtId}->${normalizedType}`;
    if (seenEdges.has(edgeKey)) {
      continue;
    }
    seenEdges.add(edgeKey);

    sanitized.push({
      ...rel,
      sourceConceptId: srcId,
      targetConceptId: tgtId,
      relationshipType: normalizedType
    });
  }

  return { valid: errors.length === 0, errors, sanitized };
}

/**
 * Attempts safe recovery on malformed or slightly corrupted JSON strings
 * @param {string} raw
 * @returns {object|null}
 */
function attemptSafeJsonRecovery(raw) {
  if (!raw || typeof raw !== 'string') return null;

  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    try {
      const repaired = cleaned
        .replace(/,\s*([\]}])/g, '$1')
        .replace(/(['"])?([a-zA-Z0-9_]+)(['"])?\s*:/g, '"$2":');
      return JSON.parse(repaired);
    } catch (e2) {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const repaired = match[0].replace(/,\s*([\]}])/g, '$1');
          return JSON.parse(repaired);
        } catch (e3) {
          return null;
        }
      }
      return null;
    }
  }
}

/**
 * Normalizes a relationship type string to one of the allowed academic types
 * @param {string} rawType
 * @returns {string}
 */
export function normalizeRelationshipType(rawType) {
  if (!rawType || typeof rawType !== 'string') return 'related_to';
  const lower = rawType.toLowerCase().trim().replace(/[\s-]+/g, '_');

  // Direct match
  if (ALLOWED_RELATIONSHIP_TYPES.includes(lower)) {
    return lower;
  }

  // Common synonyms mapping
  if (lower === 'prerequisite_of' || lower === 'prereq') return 'prerequisite';
  if (lower === 'is_part_of') return 'part_of';
  if (lower === 'is_example_of') return 'example_of';
  if (lower === 'relates_to') return 'related_to';
  if (lower === 'subclass_of' || lower === 'subset_of') return 'subcategory';
  if (lower === 'results_in' || lower === 'enables') return 'leads_to';

  return 'related_to';
}

/**
 * Identifies and validates meaningful academic relationships between concepts extracted from a lecture.
 *
 * @param {Array<{ id: string, name: string, description?: string }>} concepts
 * @param {string} transcriptText
 * @param {object} [options]
 * @returns {Promise<Array<{ sourceConceptId: string, targetConceptId: string, sourceConceptName: string, targetConceptName: string, relationshipType: string, description: string }>>}
 */
function normalizeConceptKey(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function resolveConceptByName(rawName, conceptNameMap, concepts) {
  const exact = conceptNameMap.get(rawName.toLowerCase().trim());
  if (exact) return exact;

  const norm = normalizeConceptKey(rawName);
  if (!norm) return null;

  for (const c of concepts) {
    if (normalizeConceptKey(c.name) === norm) {
      return c;
    }
  }

  // Unique substring match fallback
  const matches = concepts.filter((c) => {
    const cNorm = normalizeConceptKey(c.name);
    return cNorm && (cNorm.includes(norm) || norm.includes(cNorm));
  });
  return matches.length === 1 ? matches[0] : null;
}

export const extractRelationships = async (concepts, transcriptText, options = {}) => {
  if (!Array.isArray(concepts) || concepts.length < 2) {
    throw new Error('extractRelationships requires at least 2 extracted concepts.');
  }

  if (!transcriptText || typeof transcriptText !== 'string' || !transcriptText.trim()) {
    throw new Error('extractRelationships requires a non-empty lecture transcript.');
  }

  // Create lookup maps for fast matching and normalization
  const conceptNameMap = new Map(); // normalized lowercase name -> concept object
  concepts.forEach((c) => {
    if (c && c.name) {
      conceptNameMap.set(c.name.trim().toLowerCase(), c);
    }
  });

  const rawTranscript = transcriptText.trim();
  const compactConceptNames = concepts.map((c) => c.name.trim());
  const preferredModel = options.preferredModel || process.env.GEMINI_ANALYSIS_MODEL || config.geminiAnalysisModel || config.geminiTextModel || 'gemini-flash-lite-latest';

  const runSingleExtraction = async (transcriptSlice, conceptsContext) => {
    const prompt = `
Use only the supplied lecture transcript as the source of truth. Identify relationships supported by the lecture context.

KNOWN CONCEPTS IN THIS LECTURE:
${JSON.stringify(conceptsContext)}

TRANSCRIPT:
"""
${transcriptSlice}
"""

Identify 8 to 15 key pedagogical relationships supported by this transcript (keep each description to 1 concise sentence). Select relationshipType strictly from:
[related_to, causes, depends_on, contains, example_of, leads_to, contrasts_with, subcategory, part_of, prerequisite]

REQUESTED JSON STRUCTURE:
{
  "relationships": [
    {
      "sourceConcept": "Exact concept name from KNOWN CONCEPTS list",
      "targetConcept": "Exact concept name from KNOWN CONCEPTS list",
      "relationshipType": "prerequisite",
      "description": "Clear explanation supported by the lecture transcript explaining why this relationship holds."
    }
  ]
}
`;

    const response = await generateWithRetry(
      {
        modelName: preferredModel,
        systemInstruction: RELATIONSHIP_EXTRACTION_SYSTEM_INSTRUCTION,
        jsonMode: true,
        temperature: 0.2,
        maxOutputTokens: 8192
      },
      prompt,
      1
    );

    const rawText = response?.response?.text();
    if (!rawText) return [];

    let parsed = null;
    try {
      parsed = parseAndValidateJson(rawText);
    } catch (parseErr) {
      parsed = attemptSafeJsonRecovery(rawText);
    }

    return Array.isArray(parsed?.relationships) ? parsed.relationships : [];
  };

  try {
    logger.info(`Extracting conceptual relationships for ${concepts.length} concepts...`);

    let rawRelationships = [];
    if (rawTranscript.length > 10000) {
      // Sample 4 evenly-spaced 4,500-char sections across the full lecture (~1,500 input tokens & ~450 output tokens per call)
      const sectionCount = 4;
      const sliceLen = 4500;
      const step = Math.max(sliceLen, Math.floor((rawTranscript.length - sliceLen) / (sectionCount - 1)));
      const chunks = [];
      for (let i = 0; i < sectionCount; i++) {
        const start = Math.min(i * step, Math.max(0, rawTranscript.length - sliceLen));
        chunks.push(rawTranscript.slice(start, start + sliceLen));
      }

      logger.info(`Long transcript (${rawTranscript.length} chars): extracting relationships across ${chunks.length} sections sequentially...`);
      for (const chunkSlice of chunks) {
        try {
          const rels = await runSingleExtraction(chunkSlice, compactConceptNames);
          rawRelationships.push(...rels);
        } catch (err) {
          logger.warn(`Relationship chunk extraction warning: ${err.message}`);
        }
      }
    } else {
      const knownConceptsList = concepts.map((c) => ({
        name: c.name.trim(),
        hint: c.description ? c.description.trim().slice(0, 70) : ''
      }));
      rawRelationships = await runSingleExtraction(rawTranscript, knownConceptsList);
    }

    // Comprehensive validation and deduplication
    const validatedRelationships = [];
    const seenEdges = new Set(); // To prevent duplicates: "sourceId->targetId->type"

    for (const rel of rawRelationships) {
      if (!rel || typeof rel !== 'object') continue;

      // Handle either sourceConcept or sourceConceptName
      const rawSrc = String(rel.sourceConcept || rel.sourceConceptName || '').trim();
      const rawTgt = String(rel.targetConcept || rel.targetConceptName || '').trim();

      if (!rawSrc || !rawTgt) continue;

      // 1. Verify source and target concept exist in known lecture concepts (with normalized fallback)
      const sourceObj = resolveConceptByName(rawSrc, conceptNameMap, concepts);
      const targetObj = resolveConceptByName(rawTgt, conceptNameMap, concepts);

      if (!sourceObj || !targetObj) {
        logger.warn(`Skipping relationship: concept "${rawSrc}" or "${rawTgt}" not found in lecture concepts.`);
        continue;
      }

      // 2. Prevent self-referencing relationships
      if (sourceObj.id === targetObj.id) {
        logger.warn(`Skipping self-referencing relationship for concept "${sourceObj.name}".`);
        continue;
      }

      // 3. Normalize & validate relationship type
      const normalizedType = normalizeRelationshipType(rel.relationshipType);

      // 4. Prevent duplicate relationships
      const edgeKey = `${sourceObj.id}->${targetObj.id}->${normalizedType}`;
      if (seenEdges.has(edgeKey)) {
        logger.warn(`Skipping duplicate relationship edge: ${edgeKey}`);
        continue;
      }
      seenEdges.add(edgeKey);

      // 5. Sanitize explanation
      const sanitizedDesc = rel.description ? String(rel.description).trim() : `Concept "${sourceObj.name}" ${normalizedType.replace(/_/g, ' ')} "${targetObj.name}".`;

      validatedRelationships.push({
        sourceConceptId: sourceObj.id,
        targetConceptId: targetObj.id,
        sourceConceptName: sourceObj.name,
        targetConceptName: targetObj.name,
        relationshipType: normalizedType,
        description: sanitizedDesc
      });
    }

    logger.info(`Relationship extraction completed: ${validatedRelationships.length} valid relationships discovered.`);
    return validatedRelationships;
  } catch (error) {
    logger.error('Error extracting conceptual relationships:', error);
    throw handleGeminiError(error);
  }
};
