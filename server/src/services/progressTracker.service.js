const PROGRESS_TTL_MS = 30 * 60 * 1000; // 30 minutes
const progressStore = new Map();

function pruneExpired() {
  const now = Date.now();
  for (const [key, entry] of progressStore.entries()) {
    if (now - entry.updatedAt > PROGRESS_TTL_MS) {
      progressStore.delete(key);
    }
  }
}

/**
 * Updates or creates a real-time progress entry for a lecture processing operation.
 * @param {string} key - lectureId or client-provided X-Progress-Key
 * @param {object} payload
 */
export function setLectureProgress(key, { userId, stageIndex = 0, stageName = '', detail = '', progress = 0, status = 'RUNNING' }) {
  if (!key) return;
  if (progressStore.size > 200) pruneExpired();

  const existing = progressStore.get(key);
  progressStore.set(key, {
    key,
    userId: userId || existing?.userId || null,
    stageIndex,
    stageName: stageName || existing?.stageName || '',
    detail: detail || existing?.detail || '',
    progress: Math.min(100, Math.max(0, Math.round(progress))),
    status,
    updatedAt: Date.now()
  });
}

/**
 * Reads the current progress entry for a given key (enforcing userId if set).
 */
export function getLectureProgress(key, userId) {
  if (!key) return null;
  const entry = progressStore.get(key);
  if (!entry) return null;
  if (entry.userId && userId && entry.userId !== userId) {
    return null;
  }
  return entry;
}

/**
 * Clears a progress entry once no longer needed.
 */
export function clearLectureProgress(key) {
  if (key) progressStore.delete(key);
}
