// browser-agent/src/server.mjs
// HTTP JSON-RPC daemon for BrowserCore.
//
// Security posture (per survey findings):
//   - Binds 127.0.0.1 only (never 0.0.0.0).
//   - Random bearer token persisted in daemon.json; CLI must present it.
//   - Idle timeout (default 15 min) auto-closes the daemon.
//
// Usage:
//   node src/server.mjs --daemon            # run as background daemon (writes daemon.json)
//   node src/server.mjs --foreground        # run in foreground (debug)

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { BrowserCore } from './core.mjs';

const IDLE_MS = Number(process.env.BROWSER_AGENT_IDLE_MS ?? 15 * 60 * 1000);

function stateDir() {
  if (process.env.BROWSER_AGENT_STATE_DIR) return process.env.BROWSER_AGENT_STATE_DIR;
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'browser-agent');
}

export function daemonInfoPath() {
  return path.join(stateDir(), 'daemon.json');
}

export function readDaemonInfo() {
  try {
    return JSON.parse(fs.readFileSync(daemonInfoPath(), 'utf8'));
  } catch {
    return null;
  }
}

function writeDaemonInfo(info) {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(daemonInfoPath(), JSON.stringify(info, null, 2), { mode: 0o600 });
}

const core = new BrowserCore({ profileDir: process.env.BROWSER_AGENT_PROFILE_DIR || null });

const HANDLERS = {
  navigate: (p) => core.navigate(p.url),
  open: (p) => core.openNewPage(p.url ?? 'about:blank'),
  back: () => core.back(),
  reload: () => core.reload(),
  snapshot: (p) => core.snapshot({
    interactiveOnly: p.interactiveOnly === true,
    maxChars: Number(p.maxChars ?? 8000),
    format: p.format ?? 'text',
  }),
  click: (p) => core.click(p.target),
  fill: (p) => core.fill(p.target, p.value),
  type: (p) => core.type(p.target, p.value),
  press: (p) => core.press(p.key),
  extract: (p) => core.extract(p.selector, { json: p.json === true, limit: Number(p.limit ?? 50) }),
  screenshot: (p) => core.screenshot(p.path, { fullPage: p.fullPage === true }),
  eval: (p) => core.evaluate(p.script),
  clickAt: (p) => core.clickAt(Number(p.x), Number(p.y)),
  status: () => core.status(),
  pages: () => core.listPages(),
  switchPage: (p) => core.switchPage(p.index),
  close: () => core.close(),
};

let lastActivity = Date.now();
let idleTimer = null;

function resetIdleTimer() {
  lastActivity = Date.now();
  if (idleTimer) clearTimeout(idleTimer);
  if (IDLE_MS > 0) {
    idleTimer = setTimeout(() => {
      console.error(`[browser-agent] idle ${IDLE_MS}ms; shutting down`);
      core.close().finally(() => {
        try { fs.unlinkSync(daemonInfoPath()); } catch {}
        process.exit(0);
      });
    }, IDLE_MS);
    idleTimer.unref?.();
  }
}

async function runDaemon() {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer(async (req, res) => {
    resetIdleTimer();
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'POST' || req.url !== '/rpc') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${token}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch { res.statusCode = 400; res.end(JSON.stringify({ error: 'bad json' })); return; }
      const handler = HANDLERS[parsed.method];
      if (!handler) {
        res.end(JSON.stringify({ id: parsed.id ?? null, error: `unknown method: ${parsed.method}` }));
        return;
      }
      try {
        const result = await handler(parsed.params ?? {});
        res.end(JSON.stringify({ id: parsed.id ?? null, result }));
      } catch (err) {
        res.end(JSON.stringify({ id: parsed.id ?? null, error: err.message }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  writeDaemonInfo({ pid: process.pid, port, token, startedAt: new Date().toISOString() });
  console.error(`[browser-agent] daemon listening on 127.0.0.1:${port} (pid ${process.pid})`);
  resetIdleTimer();
}

// Only start the daemon when this file is executed directly.
// Importing this module (cli.mjs, tests) must have no side effects.
import { pathToFileURL } from 'node:url';

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runDaemon().catch((err) => {
    console.error(`[browser-agent] daemon failed: ${err.message}`);
    process.exit(1);
  });
}
