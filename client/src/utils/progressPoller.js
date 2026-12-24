import { getLectureProgressApi } from '../services/api';

/**
 * Polls real backend progress for a lecture operation without any fake percentage guessing.
 * Returns a stop() function to clean up timers.
 */
export function startBackendProgressPolling({ key, onProgress, onElapsed, intervalMs = 800 }) {
  const startTime = Date.now();
  let stopped = false;

  const elapsedTimer = setInterval(() => {
    if (stopped) return;
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    onElapsed?.(elapsed);
  }, 1000);

  const poll = async () => {
    if (stopped || !key) return;
    try {
      const res = await getLectureProgressApi(key);
      if (stopped) return;
      const p = res?.progress;
      if (p) {
        onProgress?.({
          progress: p.progress,
          stageIndex: p.stageIndex,
          detail: p.detail || ''
        });
      }
    } catch {
      // Ignore transient polling errors
    }
  };

  poll();
  const pollTimer = setInterval(poll, intervalMs);

  return () => {
    stopped = true;
    clearInterval(elapsedTimer);
    clearInterval(pollTimer);
  };
}
