import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logger } from '../utils/logger.js';

const BROWSER_CANDIDATES = process.platform === 'win32'
  ? [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ]
  : process.platform === 'darwin'
  ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];

function findBrowserExecutable() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Lightweight CDP client over Node 24's built-in WebSocket.
 */
function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error('CDP WebSocket connection timed out'));
    }, 10000);

    ws.onopen = () => {
      clearTimeout(timer);
      resolve({
        send(method, params = {}, sessionId = undefined) {
          const id = nextId++;
          return new Promise((res, rej) => {
            const callTimer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP call ${method} timed out`));
            }, 15000);
            pending.set(id, { res, rej, callTimer });
            const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
            ws.send(JSON.stringify(payload));
          });
        },
        close() {
          try { ws.close(); } catch { /* ignore */ }
        }
      });
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej, callTimer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(callTimer);
        if (msg.error) {
          rej(new Error(msg.error.message || 'CDP error'));
        } else {
          res(msg.result);
        }
      }
    };

    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
    };
  });
}

/**
 * Launches a temporary headless browser session to render client-side SPA pages.
 * Returns null if no supported browser executable is installed.
 */
export async function createSpaSession() {
  const exe = findBrowserExecutable();
  if (!exe) {
    logger.warn('[SpaRenderer] No Chrome/Edge executable found for SPA rendering.');
    return null;
  }

  const tmpDir = path.join(os.tmpdir(), `lm-spa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-extensions',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${tmpDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    const startupTimer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      reject(new Error('Headless browser startup timed out'));
    }, 25000);

    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(startupTimer);
        resolve(match[1]);
      }
    });

    proc.on('exit', (code) => {
      clearTimeout(startupTimer);
      reject(new Error(`Headless browser exited early with code ${code}`));
    });
  });

  const cdp = await createCdpClient(wsUrl);

  return {
    async renderPage(url, waitMs = 3000) {
      const { targetId } = await cdp.send('Target.createTarget', { url });
      try {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
        await cdp.send('Page.enable', {}, sessionId);

        // Wait for DOM + React/Vue hydration
        await new Promise((r) => setTimeout(r, waitMs));

        const evalRes = await cdp.send(
          'Runtime.evaluate',
          {
            expression: `(() => {
              const title = document.title || '';
              const descEl = document.querySelector('meta[name="description"]');
              const description = descEl ? (descEl.getAttribute('content') || '') : '';
              const text = (document.body && document.body.innerText) ? document.body.innerText : '';
              const links = Array.from(document.querySelectorAll('a[href]')).map(a => ({
                href: a.getAttribute('href') || '',
                text: (a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140)
              }));
              return JSON.stringify({ title, description, text, links, finalUrl: window.location.href });
            })()`,
            returnByValue: true
          },
          sessionId
        );

        const raw = evalRes?.result?.value;
        if (!raw) return null;
        return JSON.parse(raw);
      } finally {
        await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
      }
    },

    async close() {
      cdp.close();
      try {
        proc.kill();
      } catch {
        // ignore
      }
      const cleanupTimer = setTimeout(() => {
        fs.rm(tmpDir, { recursive: true, force: true }, () => {});
      }, 1000);
      cleanupTimer.unref?.();
    }
  };
}
