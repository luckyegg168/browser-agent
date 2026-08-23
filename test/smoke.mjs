// browser-agent/test/smoke.mjs
// Smoke test: CLI daemon + MCP server, using a local data: URL (no network).
// Run: node test/smoke.mjs  (or npm test)

import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readDaemonInfo, daemonInfoPath } from '../src/server.mjs';

// Run headless during smoke tests so no real browser window pops up.
// Child CLI/MCP processes inherit this env.
process.env.BROWSER_AGENT_HEADLESS = process.env.BROWSER_AGENT_HEADLESS ?? '1';
const TEST_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-agent-state-'));
const TEST_PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-agent-profile-'));
process.env.BROWSER_AGENT_STATE_DIR = TEST_STATE_DIR;
process.env.BROWSER_AGENT_PROFILE_DIR = TEST_PROFILE_DIR;

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(ROOT, 'src', 'cli.mjs');
const MCP = path.join(ROOT, 'src', 'mcp-server.mjs');

const TEST_HTML = Buffer.from(
  `<!DOCTYPE html><html><body>
     <h1>Smoke Test Page</h1>
     <button onclick="document.title='clicked'">Save</button>
     <a href="#sec">Read more</a>
     <label for="q">Search</label><input id="q" placeholder="Search...">
     <p class="result">Alpha result</p><p class="result">Beta result</p>
     <script>window.__marker = 'ready';</script>
   </body></html>`
).toString('base64');

const TEST_URL = `data:text/html;base64,${TEST_HTML}`;
const SECOND_URL = `data:text/html,${encodeURIComponent('<!DOCTYPE html><title>Second Tab</title><h1>Second</h1>')}`;

let failures = 0;
function check(name, cond, extra = '') {
  const ok = !!cond;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

function runCli(args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => { child.kill(); reject(new Error(`CLI timeout: ${args.join(' ')}`)); }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, out, err });
    });
  });
}

async function mcpHandshake() {
  const child = spawn(process.execPath, [MCP], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  const lines = [];
  const waiter = new Promise((resolve) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        try { lines.push(JSON.parse(line)); } catch {}
        if (lines.some((l) => l.id === 'tools-list' || l.id === 'tool-call')) resolve();
      }
    });
    setTimeout(() => resolve(), 10000);
  });
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
  await new Promise((r) => setTimeout(r, 300));
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await new Promise((r) => setTimeout(r, 300));
  send({ jsonrpc: '2.0', id: 'tools-list', method: 'tools/list', params: {} });
  await waiter;
  send({ jsonrpc: '2.0', id: 'tool-call', method: 'tools/call', params: { name: 'browser_status', arguments: {} } });
  await new Promise((r) => setTimeout(r, 4000));
  child.kill();
  return lines;
}

async function main() {
  console.log('== CLI smoke test ==');
  // daemon lifecycle
  let r = await runCli(['daemon', 'status']);
  check('daemon status initial', r.code === 0 && r.out.includes('not running'), r.out.trim());
  r = await runCli(['daemon', 'start']);
  check('daemon start', r.code === 0 && r.out.includes('Daemon started'), r.out.trim());
  r = await runCli(['daemon', 'status']);
  check('daemon status running', r.code === 0 && r.out.includes('Daemon running'), r.out.trim());

  // navigation + page state
  r = await runCli(['open', TEST_URL]);
  check('open data url', r.code === 0 && r.out.includes('data:text/html;base64'), r.out.trim().slice(0, 120));
  r = await runCli(['eval', 'window.__marker']);
  check('eval marker', r.code === 0 && r.out.trim().includes('ready'), r.out.trim());

  // filter-before-context snapshot
  r = await runCli(['snapshot', '--interactive-only', '--max-chars', '5000']);
  check('snapshot interactive', r.code === 0 && r.out.includes('button') && r.out.includes('link'), r.out.trim().slice(0, 200));

  // ARIA targeting
  r = await runCli(['click', 'role=button name="Save"']);
  check('click role=button', r.code === 0, r.err.trim());
  r = await runCli(['eval', 'document.title']);
  check('click changed title', r.code === 0 && r.out.trim().includes('clicked'), r.out.trim());

  // fill via label + placeholder fallback
  r = await runCli(['fill', 'label=Search', 'hello']);
  check('fill label', r.code === 0, r.err.trim());
  r = await runCli(['eval', 'document.getElementById("q").value']);
  check('fill value persisted', r.code === 0 && r.out.trim().includes('hello'), r.out.trim());

  // extract
  r = await runCli(['extract', '.result', '--limit', '10']);
  check('extract text', r.code === 0 && r.out.includes('Alpha result') && r.out.includes('Beta result'), r.out.trim());

  // screenshot
  const shotPath = path.join(os.tmpdir(), `browser-agent-smoke-${Date.now()}.png`);
  r = await runCli(['screenshot', shotPath]);
  check('screenshot', r.code === 0 && fs.existsSync(shotPath) && fs.statSync(shotPath).size > 100, shotPath);

  // status + pages
  r = await runCli(['status']);
  check('status', r.code === 0 && r.out.includes('pageCount'), r.out.trim().slice(0, 120));
  r = await runCli(['pages']);
  let pages = [];
  try { pages = JSON.parse(r.out); } catch {}
  const testPage = pages.find((p) => p.url === TEST_URL);
  check('pages include titles', r.code === 0 && testPage?.title === 'clicked' && testPage?.active === true, r.out.trim().slice(0, 240));

  // Active-tab tracking: switching must affect all following commands, not only
  // bring the selected window to the front.
  r = await runCli(['open', SECOND_URL]);
  check('open second tab', r.code === 0 && r.out.includes('Second Tab'), r.out.trim().slice(0, 160));
  r = await runCli(['pages']);
  try { pages = JSON.parse(r.out); } catch { pages = []; }
  const originalIndex = pages.find((p) => p.url === TEST_URL)?.index;
  const secondPage = pages.find((p) => p.title === 'Second Tab');
  check('second tab is active', secondPage?.active === true, r.out.trim().slice(0, 240));
  r = await runCli(['switch', String(originalIndex)]);
  check('switch original tab', r.code === 0 && r.out.includes('clicked'), r.out.trim());
  r = await runCli(['eval', 'window.__marker']);
  check('commands use switched tab', r.code === 0 && r.out.trim() === 'ready', r.out.trim());

  // teardown
  r = await runCli(['close']);
  check('close', r.code === 0, r.err.trim());
  r = await runCli(['daemon', 'stop']);
  check('daemon stop', r.code === 0 && r.out.includes('Daemon stopped'), r.out.trim());

  console.log('\n== MCP smoke test ==');
  const lines = await mcpHandshake();
  const toolList = lines.find((l) => l.id === 'tools-list');
  const toolCall = lines.find((l) => l.id === 'tool-call');
  const tools = toolList?.result?.tools ?? [];
  check('mcp initialize + tools/list', !!toolList && tools.length >= 8, `tools: ${tools.length}`);
  check('mcp has browser_navigate', tools.some((t) => t.name === 'browser_navigate'), tools.map((t) => t.name).join(','));
  check('mcp browser_status call', !!toolCall?.result?.content?.[0]?.text?.includes('running') || !!toolCall?.result?.content?.[0]?.text, JSON.stringify(toolCall?.result?.content?.[0]?.text ?? toolCall?.error).slice(0, 150));

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`);
  fs.rmSync(TEST_STATE_DIR, { recursive: true, force: true });
  fs.rmSync(TEST_PROFILE_DIR, { recursive: true, force: true });
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE CRASH:', err.message);
  process.exit(1);
});
