// browser-agent/src/core.mjs
// BrowserCore — Playwright wrapper designed for AI agents.
//
// Design principles (from research-tasks/browser-agent-ecosystem-survey):
//   1. Filter before context: snapshots are token-bounded (maxChars) and can be
//      restricted to interactive elements only (interactiveOnly).
//   2. ARIA/semantic targeting instead of fragile CSS selectors: role=button name="Save",
//      text=..., label=..., placeholder=..., css=... (fallback).
//   3. Persistent session: cookies/logins survive across commands via a user data dir.
//   4. Local-only server with token guard (implemented in server.mjs).

import { chromium } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const INTERACTIVE_RE =
  /\b(button|link|textbox|checkbox|combobox|menuitem|radio|searchbox|spinbutton|slider|switch|tab|option|listbox|menu|dialog)\b/;

export function defaultProfileDir(browserName = 'auto') {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'browser-agent', 'profiles', browserName);
}

// ---------------------------------------------------------------------------
// Real-browser detection.
// We deliberately use REAL Chrome / Brave / Edge binaries (via executablePath),
// never Playwright's bundled Chromium, because many sites block the bundled
// build's fingerprint. Brave has no Playwright "channel", so path-based launch
// is the only portable way to drive it.
// ---------------------------------------------------------------------------

function browserCandidates() {
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const home = os.homedir();

  if (process.platform === 'win32') {
    return {
      chrome: [
        path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(pfx86, 'Google\\Chrome\\Application\\chrome.exe'),
        local && path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
      ],
      brave: [
        path.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
        path.join(pfx86, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
        local && path.join(local, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      ],
      edge: [
        path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
        path.join(pfx86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      ],
    };
  }
  if (process.platform === 'darwin') {
    return {
      chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      brave: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
      edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    };
  }
  // linux
  return {
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'],
    brave: ['/usr/bin/brave-browser', '/usr/bin/brave', '/opt/brave.com/brave/brave'],
    edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
  };
}

/**
 * Resolve which real browser to launch.
 * Priority: BROWSER_AGENT_EXECUTABLE_PATH > BROWSER_AGENT_BROWSER preference > chrome > brave > edge.
 * @returns {{name: string, executablePath: string}}
 */
export function resolveBrowser() {
  const explicit = process.env.BROWSER_AGENT_EXECUTABLE_PATH;
  if (explicit) {
    if (!fs.existsSync(explicit)) {
      throw new Error(`BROWSER_AGENT_EXECUTABLE_PATH does not exist: ${explicit}`);
    }
    return { name: process.env.BROWSER_AGENT_BROWSER || 'custom', executablePath: explicit };
  }

  const candidates = browserCandidates();
  const preferred = (process.env.BROWSER_AGENT_BROWSER || '').toLowerCase();
  const order = preferred && candidates[preferred]
    ? [preferred, 'chrome', 'brave', 'edge']
    : ['chrome', 'brave', 'edge'];

  for (const name of order) {
    for (const p of candidates[name] || []) {
      if (p && fs.existsSync(p)) return { name, executablePath: p };
    }
  }
  throw new Error(
    'No real browser (Chrome/Brave/Edge) found. Install Chrome or Brave, or set BROWSER_AGENT_EXECUTABLE_PATH.'
  );
}

export function availableBrowsers() {
  const out = [];
  for (const [name, paths] of Object.entries(browserCandidates())) {
    for (const p of paths || []) {
      if (p) out.push({ name, path: p, exists: fs.existsSync(p) });
    }
  }
  return out;
}

// Chromium flags + init script to reduce automation fingerprints.
const STEALTH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=IsolateOrigins,site-per-process,Translate',
  '--start-maximized',
];

const STEALTH_SCRIPT = `
  // navigator.webdriver -> undefined
  try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch (e) {}
  // realistic languages
  try { Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] }); } catch (e) {}
  // non-empty plugins array
  try {
    Object.defineProperty(navigator, 'plugins', {
      get: () => [1, 2, 3, 4, 5].map((i) => ({ name: 'Plugin ' + i })),
    });
  } catch (e) {}
  // window.chrome runtime stub
  try { if (!window.chrome) window.chrome = {}; if (!window.chrome.runtime) window.chrome.runtime = {}; } catch (e) {}
  // permissions.query notifications fix
  try {
    const orig = window.navigator.permissions && window.navigator.permissions.query;
    if (orig) {
      window.navigator.permissions.query = (params) =>
        params && params.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : orig(params);
    }
  } catch (e) {}
`;

/**
 * Parse an agent-friendly element target.
 * @param {string} target e.g. 'role=button name="Save"', 'text=Continue', 'label=Email', 'placeholder=Search', 'css=#submit'
 * @returns {import('playwright-core').Locator}
 */
function resolveTarget(page, target) {
  const m = target.match(/^(role|text|label|placeholder|css|title)=([\s\S]+)$/);
  if (!m) {
    throw new Error(
      `Invalid target: "${target}". Use one of: role=button name="Save" | text=Continue | label=Email | placeholder=Search | css=#submit`
    );
  }
  const [, kind, expr] = m;
  switch (kind) {
    case 'role': {
      const rm = expr.match(/^([\w-]+)\s+name=(?:"([^"]*)"|'([^']*)'|(\S+))/);
      if (!rm) throw new Error(`Invalid role target: "${target}". Use role=button name="Save"`);
      return page.getByRole(rm[1], { name: rm[2] ?? rm[3] ?? rm[4] });
    }
    case 'text':
      return page.getByText(expr);
    case 'label':
      return page.getByLabel(expr);
    case 'placeholder':
      return page.getByPlaceholder(expr);
    case 'title':
      return page.getByTitle(expr);
    case 'css':
      return page.locator(expr);
    default:
      throw new Error(`Unsupported target kind: ${kind}`);
  }
}

export class BrowserCore {
  constructor({ profileDir = process.env.BROWSER_AGENT_PROFILE_DIR || null } = {}) {
    this.profileDir = profileDir;
    this.browser = null;
    this.context = null;
    this.browserInfo = null;
    this.external = false;
    this.activePage = null;
  }

  get page() {
    if (!this.context) return null;
    if (this.activePage && !this.activePage.isClosed()) return this.activePage;
    const pages = this.context.pages();
    this.activePage = pages.length ? pages[pages.length - 1] : null;
    return this.activePage;
  }

  async start() {
    if (this.context) return;
    // External-Chrome mode: connectOverCDP instead of launchPersistentContext.
    // launchPersistentContext's --remote-debugging-pipe can stall indefinitely
    // against heavy real user profiles on newer Chrome builds; a manually
    // started Chrome (--remote-debugging-port) + connectOverCDP avoids that and
    // keeps the user's browser window alive (daemon only detaches on close).
    const cdpUrl = process.env.BROWSER_AGENT_CDP_URL;
    if (cdpUrl) {
      const browser = await chromium.connectOverCDP(cdpUrl);
      const contexts = browser.contexts();
      this.context = contexts[0] ?? (await browser.newContext());
      this.browser = browser;
      this.browserInfo = { name: 'chrome', executablePath: process.env.BROWSER_AGENT_EXECUTABLE_PATH || null };
      this.external = true;
      this.activePage = this.context.pages().at(-1) ?? null;
      return;
    }
    const browserInfo = resolveBrowser();
    // Use a per-browser profile so Chrome/Brave/Edge never share a user data dir.
    if (!this.profileDir) this.profileDir = defaultProfileDir(browserInfo.name);
    fs.mkdirSync(this.profileDir, { recursive: true });
    const headless = process.env.BROWSER_AGENT_HEADLESS === '1';
    try {
      // Persistent context keeps cookies/localStorage so agents stay logged in.
      // IMPORTANT: executablePath points at the user's REAL Chrome/Brave/Edge,
      // not Playwright's bundled Chromium.
      this.context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath: browserInfo.executablePath,
        headless,
        args: STEALTH_ARGS,
        ignoreDefaultArgs: ['--enable-automation'],
        viewport: headless ? { width: 1280, height: 900 } : null,
        acceptDownloads: true,
      });
      await this.context.addInitScript(STEALTH_SCRIPT);
      this.activePage = this.context.pages().at(-1) ?? null;
    } catch (err) {
      throw new Error(
        `Failed to launch real browser (${browserInfo.name}: ${browserInfo.executablePath}): ${err.message}. ` +
          `Set BROWSER_AGENT_BROWSER=chrome|brave|edge or BROWSER_AGENT_EXECUTABLE_PATH to a real browser binary.`
      );
    }
    this.browser = this.context.browser();
    this.browserInfo = browserInfo;
  }

  async close() {
    if (this.context) {
      if (this.external) {
        // External Chrome: detach only; the user's browser window stays open.
        await this.browser?.close().catch(() => {});
        this.context = null;
        this.browser = null;
        this.browserInfo = null;
        this.external = false;
        this.activePage = null;
        return;
      }
      await this.context.close().catch(() => {});
      this.context = null;
      this.browser = null;
      this.browserInfo = null;
      this.activePage = null;
    }
  }

  async status() {
    const pages = this.context ? this.context.pages() : [];
    return {
      running: !!this.context,
      mode: this.external ? 'external-cdp' : 'persistent-context',
      browser: this.browserInfo ? this.browserInfo.name : (process.env.BROWSER_AGENT_BROWSER || 'auto'),
      executablePath: this.browserInfo ? this.browserInfo.executablePath : null,
      pageCount: pages.length,
      currentUrl: this.page ? this.page.url() : null,
      currentTitle: this.page ? await this.page.title().catch(() => null) : null,
      profileDir: this.profileDir ?? defaultProfileDir(process.env.BROWSER_AGENT_BROWSER || 'auto'),
      headless: process.env.BROWSER_AGENT_HEADLESS === '1',
    };
  }

  async navigate(url) {
    await this.start();
    const page = this.page ?? (await this.context.newPage());
    this.activePage = page;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    return { url: page.url(), title: await page.title().catch(() => '') };
  }

  async openNewPage(url = 'about:blank') {
    await this.start();
    const page = await this.context.newPage();
    this.activePage = page;
    if (url && url !== 'about:blank') await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    return { url: page.url(), title: await page.title().catch(() => '') };
  }

  async listPages() {
    await this.start();
    const pages = this.context.pages();
    return Promise.all(
      pages.map(async (p, i) => ({
        index: i,
        url: p.url(),
        title: await p.title().catch(() => ''),
        active: p === this.page,
      }))
    );
  }

  async switchPage(index) {
    await this.start();
    const pages = this.context.pages();
    const page = pages[Number(index)];
    if (!page) throw new Error(`No page at index ${index}; have ${pages.length} pages`);
    this.activePage = page;
    await page.bringToFront().catch(() => {});
    return { url: page.url(), title: await page.title().catch(() => '') };
  }

  async back() {
    await this.requirePage();
    await this.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    return { url: this.page.url() };
  }

  async reload() {
    await this.requirePage();
    await this.page.reload({ waitUntil: 'domcontentloaded' });
    return { url: this.page.url() };
  }

  requirePage() {
    if (!this.page) throw new Error('No page open. Navigate first (e.g. open <url>).');
    return this.page;
  }

  /**
   * Accessibility snapshot of the current page.
   * @param {{interactiveOnly?: boolean, maxChars?: number, format?: 'text'|'json'}} opts
   */
  async snapshot({ interactiveOnly = false, maxChars = 8000, format = 'text' } = {}) {
    const page = this.requirePage();
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    let yaml = null;
    try {
      yaml = await page.locator('body').ariaSnapshot();
    } catch (err) {
      throw new Error(
        `ariaSnapshot() unavailable (${err.message}). Upgrade playwright-core to >=1.49 or use eval/extract instead.`
      );
    }
    const lines = yaml.split('\n');
    const filtered = interactiveOnly
      ? lines.filter((l) => INTERACTIVE_RE.test(l))
      : lines;
    let text = filtered.join('\n').trim();
    if (text.length > maxChars) text = text.slice(0, maxChars) + `\n...[truncated ${text.length - maxChars} chars]`;
    if (format === 'json') {
      const rows = [];
      for (const line of filtered) {
        const m = line.match(/^\s*-\s*([\w-]+)\s+"([^"]*)"/);
        if (m) rows.push({ role: m[1], name: m[2], raw: line.trim() });
      }
      return { interactiveOnly, truncated: text.includes('truncated'), count: rows.length, elements: rows.slice(0, 200) };
    }
    return { text, interactiveOnly, truncated: text.includes('truncated') };
  }

  async click(target) {
    const page = this.requirePage();
    const loc = resolveTarget(page, target);
    await loc.first().click({ timeout: 15000 });
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    return { clicked: target, url: page.url() };
  }

  async fill(target, value) {
    const page = this.requirePage();
    const loc = resolveTarget(page, target);
    await loc.first().fill(value, { timeout: 15000 });
    return { filled: target };
  }

  async extract(selector, { json = false, limit = 50 } = {}) {
    const page = this.requirePage();
    const loc = page.locator(selector);
    const count = await loc.count();
    const results = [];
    for (let i = 0; i < Math.min(count, limit); i++) {
      results.push((await loc.nth(i).innerText().catch(() => null))?.trim() ?? null);
    }
    const filtered = results.filter((r) => r && r.length > 0);
    return { selector, matchCount: count, extracted: filtered.slice(0, limit) };
  }

  async screenshot(filePath, { fullPage = false } = {}) {
    const page = this.requirePage();
    await page.screenshot({ path: filePath, fullPage });
    return { path: filePath };
  }

  async evaluate(script) {
    const page = this.requirePage();
    const result = await page.evaluate(script);
    return { result: typeof result === 'string' ? result.slice(0, 20000) : result };
  }

  async clickAt(x, y) {
    const page = this.requirePage();
    await page.mouse.click(x, y);
    return { x, y };
  }

  async type(target, value) {
    const page = this.requirePage();
    const loc = resolveTarget(page, target);
    await loc.first().click({ timeout: 15000 });
    await page.keyboard.type(value, { delay: 10 });
    return { typed: target };
  }

  async press(key) {
    const page = this.requirePage();
    await page.keyboard.press(key);
    return { key };
  }
}
