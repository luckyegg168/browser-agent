// browser-agent/src/cli.mjs
// CLI client for the browser-agent daemon.
//
// Design goal: filter before context. Snapshots are token-bounded and can be
// restricted to interactive elements; everything is pipeable for further filtering.
//
// Examples:
//   browser-agent open https://example.com
//   browser-agent snapshot --interactive-only --max-chars 4000
//   browser-agent click 'role=button name="Save"'
//   browser-agent extract 'h2, .result' --limit 10
//   browser-agent screenshot out.png --full-page
//   browser-agent daemon stop

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDaemonInfo, daemonInfoPath } from './server.mjs';
import { availableBrowsers } from './core.mjs';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');
const rpcUrl = (port) => `http://127.0.0.1:${port}/rpc`;

async function ensureDaemon() {
  let info = readDaemonInfo();
  if (info && !processAlive(info.pid)) {
    info = null;
  }
  if (!info) {
    const child = spawn(process.execPath, [SERVER_PATH, '--daemon'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100));
      info = readDaemonInfo();
      if (info && processAlive(info.pid)) return info;
    }
    throw new Error('Daemon did not start within 5s. Run `browser-agent daemon start --foreground` to debug.');
  }
  return info;
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Hard cap for every RPC round-trip. Without it, a hung page.goto / CDP call
// inside the daemon would leave the CLI (and any opencode/bash caller) blocked
// indefinitely. 90s covers the daemon's own 45s page-load budget plus browser
// launch time, then fails fast with an actionable message.
const RPC_TIMEOUT_MS = 90_000;

async function rpc(method, params = {}) {
  const info = await ensureDaemon();
  let res;
  try {
    res = await fetch(rpcUrl(info.port), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${info.token}` },
      body: JSON.stringify({ id: 1, method, params }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error(
        `${method}: daemon did not respond within ${RPC_TIMEOUT_MS / 1000}s (browser/page may be hung). ` +
        'Recovery: `browser-agent daemon stop` then `browser-agent daemon start`, and retry.'
      );
    }
    throw new Error(`${method}: request failed: ${err.message}`);
  }
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${json.error}`);
  return json.result;
}

function parseFlags(args, spec) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (spec[key] === 'bool') out[key] = true;
      else if (spec[key] === 'value') out[key] = args[++i];
    } else if (!out._pos) out._pos = args.slice(i);
  }
  if (!out._pos) out._pos = [];
  return out;
}

const HELP = `browser-agent — self-hosted browser automation for AI agents

USAGE:
  browser-agent <command> [args] [flags]

COMMANDS:
  open [url]                 Open a new page (or reuse last page) at url
  navigate <url>             Navigate the current page
  back | reload              Go back / reload current page
  snapshot                   Accessibility snapshot (filter-before-context)
      --interactive-only     Only buttons/links/inputs/... lines
      --max-chars N          Truncate output (default 8000)
      --json                 Structured JSON (role/name rows)
  click <target>             role=button name="Save" | text=... | label=... | placeholder=... | css=...
  fill <target> <value>      Fill an input
  type <target> <value>      Click then type keystrokes
  press <key>                Send keyboard key (Enter, Escape, Tab, ...)
  extract <selector>         Extract text of all matching elements (CSS selector)
      --json                 JSON output
      --limit N              Max matches (default 50)
  screenshot <path>          Save PNG; --full-page for full height
  eval <js>                  Run JS in page context (returns last expression)
  status                     Browser/session status
  browsers                   List detected real browsers (Chrome/Brave/Edge)
  pages                      List open tabs
  switch <index>             Switch to tab by index
  close                      Close the browser (session persists on disk)
  daemon start|stop|status   Manage the background daemon

EXAMPLES:
  browser-agent open https://example.com
  browser-agent snapshot --interactive-only --max-chars 4000
  browser-agent click 'role=button name="Save"'
  browser-agent extract 'article h2' --limit 5

ENV:
  BROWSER_AGENT_BROWSER=chrome|brave|edge   Preferred real browser (default: chrome > brave > edge)
  BROWSER_AGENT_EXECUTABLE_PATH=/path/to/browser   Force a specific browser binary
  BROWSER_AGENT_HEADLESS=1   Run headless (default: visible real browser window)
  BROWSER_AGENT_IDLE_MS=0    Disable daemon idle auto-close
  BROWSER_AGENT_STATE_DIR=/path/to/state   Override daemon state directory (testing/multiple instances)
`;

const COMMANDS = {
  async open(args) {
    const { _pos } = parseFlags(args, {});
    return rpc('open', { url: _pos[0] ?? 'about:blank' });
  },
  async navigate(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0]) throw new Error('navigate <url>');
    return rpc('navigate', { url: _pos[0] });
  },
  back: () => rpc('back'),
  reload: () => rpc('reload'),
  async snapshot(args) {
    const f = parseFlags(args, { 'interactive-only': 'bool', 'max-chars': 'value', json: 'bool' });
    const res = await rpc('snapshot', { interactiveOnly: f['interactive-only'], maxChars: f['max-chars'], format: f.json ? 'json' : 'text' });
    if (f.json) return res;
    return res.text;
  },
  async click(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0]) throw new Error('click <target>');
    return rpc('click', { target: _pos[0] });
  },
  async fill(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0] || _pos[1] === undefined) throw new Error('fill <target> <value>');
    return rpc('fill', { target: _pos[0], value: _pos[1] });
  },
  async type(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0] || _pos[1] === undefined) throw new Error('type <target> <value>');
    return rpc('type', { target: _pos[0], value: _pos[1] });
  },
  async press(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0]) throw new Error('press <key>');
    return rpc('press', { key: _pos[0] });
  },
  async extract(args) {
    const f = parseFlags(args, { json: 'bool', limit: 'value' });
    const res = await rpc('extract', { selector: f._pos[0], json: f.json, limit: f.limit });
    if (f.json) return res;
    return res.extracted.length ? res.extracted.join('\n') : '(no matches)';
  },
  async screenshot(args) {
    const f = parseFlags(args, { 'full-page': 'bool' });
    if (!f._pos[0]) throw new Error('screenshot <path>');
    return rpc('screenshot', { path: f._pos[0], fullPage: f['full-page'] });
  },
  async eval(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0]) throw new Error('eval <js>');
    const res = await rpc('eval', { script: _pos[0] });
    return typeof res.result === 'object' ? JSON.stringify(res.result, null, 2) : String(res.result);
  },
  status: () => rpc('status'),
  browsers: () => availableBrowsers(),
  pages: () => rpc('pages'),
  async switch_(args) {
    const { _pos } = parseFlags(args, {});
    if (!_pos[0]) throw new Error('switch <index>');
    return rpc('switchPage', { index: _pos[0] });
  },
  close: () => rpc('close'),
  async daemon(args) {
    const action = args[0] ?? 'status';
    if (action === 'start') {
      const info = readDaemonInfo();
      if (info && processAlive(info.pid)) return `Daemon already running (pid ${info.pid}, port ${info.port})`;
      const child = spawn(process.execPath, [SERVER_PATH, '--daemon'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const info2 = readDaemonInfo();
        if (info2 && processAlive(info2.pid)) return `Daemon started (pid ${info2.pid}, port ${info2.port})`;
      }
      throw new Error('Daemon failed to start');
    }
    if (action === 'stop') {
      const info = readDaemonInfo();
      if (!info) return 'No daemon running';
      try { process.kill(info.pid); } catch {}
      await new Promise((r) => setTimeout(r, 300));
      return 'Daemon stopped';
    }
    const info = readDaemonInfo();
    if (!info || !processAlive(info.pid)) return 'Daemon not running';
    return `Daemon running (pid ${info.pid}, port ${info.port}, since ${info.startedAt})`;
  },
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return;
  }
  const fn = COMMANDS[cmd] ?? COMMANDS[cmd === 'switch' ? 'switch_' : undefined];
  if (!fn) {
    console.error(`Unknown command: ${cmd}\n`);
    console.error(HELP);
    process.exitCode = 1;
    return;
  }
  try {
    const result = await fn(rest);
    if (result !== undefined) {
      console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(`[browser-agent] ${err.message}`);
    process.exitCode = 1;
  }
}

main();
