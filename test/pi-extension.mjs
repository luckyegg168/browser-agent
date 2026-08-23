import { createJiti } from 'jiti';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-agent-pi-profile-'));
const screenshotPath = path.join(os.tmpdir(), `browser-agent-pi-${Date.now()}.png`);
process.env.BROWSER_AGENT_HEADLESS = '1';
process.env.BROWSER_AGENT_PROFILE_DIR = profileDir;

let failures = 0;
function check(name, condition, extra = '') {
  const ok = Boolean(condition);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

const tools = new Map();
const handlers = new Map();
const fakePi = {
  registerTool(tool) {
    if (tools.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`);
    tools.set(tool.name, tool);
  },
  on(event, handler) {
    handlers.set(event, handler);
  },
};

function findPiPackage() {
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    if (!entry) continue;
    const nodeModules = path.basename(entry).toLowerCase() === '.bin'
      ? path.dirname(entry)
      : path.join(entry, 'node_modules');
    const candidate = path.join(nodeModules, '@earendil-works', 'pi-coding-agent');
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  throw new Error('Pi is required for this integration test. Install Pi and ensure `pi` is on PATH.');
}

const piPackage = findPiPackage();
const piDependencies = path.join(piPackage, 'node_modules');
const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  alias: {
    '@earendil-works/pi-ai': path.join(piDependencies, '@earendil-works', 'pi-ai', 'dist', 'index.js'),
    '@earendil-works/pi-coding-agent': path.join(piPackage, 'dist', 'index.js'),
    typebox: path.join(piDependencies, 'typebox', 'build', 'index.mjs'),
  },
});
const extension = await jiti.import(path.join(ROOT, 'extensions', 'pi-browser-agent.ts'), { default: true });
extension(fakePi);

check('registers all native Pi tools', tools.size === 18, `tools: ${tools.size}`);
for (const required of ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_screenshot', 'browser_close']) {
  check(`registers ${required}`, tools.has(required));
}
check('registers session cleanup', handlers.has('session_shutdown'));

const signal = new AbortController().signal;
const ctx = { cwd: ROOT };
async function call(name, params = {}) {
  return tools.get(name).execute(`test-${name}`, params, signal, undefined, ctx);
}
function text(result) {
  return result.content.find((item) => item.type === 'text')?.text ?? '';
}

const html = Buffer.from(`<!doctype html><title>Pi browser test</title>
  <h1>Pi Extension</h1>
  <button onclick="document.title='clicked by pi'">Save</button>
  <label for="q">Search</label><input id="q">
  <p class="result">Portable browser result</p>`).toString('base64');
const url = `data:text/html;base64,${html}`;

try {
  let result = await call('browser_navigate', { url });
  check('navigates a real headless browser', text(result).includes('Pi browser test'), text(result).slice(0, 120));

  result = await call('browser_snapshot', { interactiveOnly: true, maxChars: 4000, format: 'text' });
  check('returns bounded interactive snapshot', text(result).includes('button') && text(result).includes('textbox'));

  await call('browser_click', { target: 'role=button name="Save"' });
  result = await call('browser_eval', { script: 'document.title' });
  check('click changes actual page state', text(result).includes('clicked by pi'), text(result));

  await call('browser_fill', { target: 'label=Search', value: 'hello from pi' });
  result = await call('browser_eval', { script: 'document.getElementById("q").value' });
  check('fills an actual input', text(result).includes('hello from pi'), text(result));

  result = await call('browser_extract', { selector: '.result', limit: 5 });
  check('extracts page text', text(result).includes('Portable browser result'), text(result));

  result = await call('browser_screenshot', { path: screenshotPath, fullPage: false });
  const image = result.content.find((item) => item.type === 'image');
  check('writes screenshot', fs.existsSync(screenshotPath) && fs.statSync(screenshotPath).size > 100, screenshotPath);
  check('returns screenshot image to Pi', image?.mimeType === 'image/png' && image.data.length > 100);

  await handlers.get('session_shutdown')();
  result = await call('browser_status');
  check('session shutdown closes browser', text(result).includes('"running": false'), text(result).slice(0, 120));
} finally {
  try { await call('browser_close'); } catch {}
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(screenshotPath, { force: true });
}

console.log(`\n${failures === 0 ? 'PI EXTENSION ALL PASS' : `${failures} PI EXTENSION FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
