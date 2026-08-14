// browser-agent/src/mcp-server.mjs
// MCP stdio server exposing BrowserCore to any MCP client
// (Claude Desktop, Cursor, OpenCode, VS Code Copilot, ...).
//
// Tools mirror the CLI surface: navigate, snapshot (filter-before-context),
// click/fill with ARIA targeting, extract, screenshot, eval, status.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BrowserCore } from './core.mjs';

const core = new BrowserCore({ profileDir: process.env.BROWSER_AGENT_PROFILE_DIR || null });

const server = new McpServer({
  name: 'browser-agent',
  version: '0.1.0',
});

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const wrap = (fn) => async (params) => {
  try {
    return text(await fn(params));
  } catch (err) {
    return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
  }
};

server.registerTool(
  'browser_navigate',
  {
    title: 'Navigate to URL',
    description: 'Open the given URL in the current tab (or a new tab if none open). Use this first for any browsing task.',
    inputSchema: { url: z.string().describe('Absolute http(s) URL to visit') },
  },
  wrap(({ url }) => core.navigate(url))
);

server.registerTool(
  'browser_open',
  {
    title: 'Open new tab',
    description: 'Open a NEW tab at the given URL (about:blank if omitted), keeping existing tabs.',
    inputSchema: { url: z.string().optional().describe('URL for the new tab') },
  },
  wrap(({ url }) => core.openNewPage(url || 'about:blank'))
);

server.registerTool(
  'browser_snapshot',
  {
    title: 'Accessibility snapshot',
    description:
      'Get an accessibility (ARIA) snapshot of the current page as text. Prefer interactiveOnly=true to save tokens. Truncated by default.',
    inputSchema: {
      interactiveOnly: z.boolean().optional().default(false).describe('Only interactive elements (buttons, links, inputs, ...)'),
      maxChars: z.number().optional().default(8000).describe('Max snapshot length in chars'),
      format: z.enum(['text', 'json']).optional().default('text').describe('Output format'),
    },
  },
  wrap((p) => core.snapshot({ interactiveOnly: !!p.interactiveOnly, maxChars: p.maxChars, format: p.format }))
);

server.registerTool(
  'browser_click',
  {
    title: 'Click element',
    description:
      'Click an element by semantic target. Prefer ARIA: role=button name="Save", role=link name="Read more". Also supports text=..., label=..., placeholder=..., css=...',
    inputSchema: { target: z.string().describe('Element target, e.g. role=button name="Save"') },
  },
  wrap(({ target }) => core.click(target))
);

server.registerTool(
  'browser_fill',
  {
    title: 'Fill input',
    description: 'Fill a text input with a value. Use label=..., placeholder=..., css=..., or role=textbox name=...',
    inputSchema: {
      target: z.string().describe('Input target, e.g. label=Email'),
      value: z.string().describe('Text to enter'),
    },
  },
  wrap(({ target, value }) => core.fill(target, value))
);

server.registerTool(
  'browser_type',
  {
    title: 'Type text',
    description: 'Click the target element then type keystroke-by-keystroke (useful when fill() is blocked by JS).',
    inputSchema: {
      target: z.string().describe('Element target'),
      value: z.string().describe('Text to type'),
    },
  },
  wrap(({ target, value }) => core.type(target, value))
);

server.registerTool(
  'browser_press',
  {
    title: 'Press key',
    description: 'Send a keyboard key to the focused page (Enter, Escape, Tab, ArrowDown, ...).',
    inputSchema: { key: z.string().describe('Key name, e.g. Enter') },
  },
  wrap(({ key }) => core.press(key))
);

server.registerTool(
  'browser_extract',
  {
    title: 'Extract text',
    description: 'Extract inner text of all elements matching a CSS selector. Use for structured content extraction.',
    inputSchema: {
      selector: z.string().describe('CSS selector'),
      limit: z.number().optional().default(50).describe('Max matches'),
    },
  },
  wrap(({ selector, limit }) => core.extract(selector, { limit }))
);

server.registerTool(
  'browser_screenshot',
  {
    title: 'Screenshot',
    description: 'Save a screenshot of the current page to a local PNG file.',
    inputSchema: {
      path: z.string().describe('Absolute path for the PNG file'),
      fullPage: z.boolean().optional().default(false).describe('Capture full page height'),
    },
  },
  wrap(({ path: filePath, fullPage }) => core.screenshot(filePath, { fullPage }))
);

server.registerTool(
  'browser_eval',
  {
    title: 'Evaluate JS',
    description: 'Run JavaScript in the page context and return the last expression value.',
    inputSchema: { script: z.string().describe('JavaScript expression/body to evaluate') },
  },
  wrap(({ script }) => core.evaluate(script))
);

server.registerTool(
  'browser_status',
  {
    title: 'Browser status',
    description: 'Check whether the browser is running, current URL/title, and profile info.',
    inputSchema: {},
  },
  wrap(() => core.status())
);

server.registerTool(
  'browser_pages',
  {
    title: 'List tabs',
    description: 'List all open tabs with index, URL, and title.',
    inputSchema: {},
  },
  wrap(() => core.listPages())
);

server.registerTool(
  'browser_switch_page',
  {
    title: 'Switch tab',
    description: 'Bring a tab (by index from browser_pages) to the front.',
    inputSchema: { index: z.number().describe('Tab index') },
  },
  wrap(({ index }) => core.switchPage(String(index)))
);

server.registerTool(
  'browser_close',
  {
    title: 'Close browser',
    description: 'Close the browser. Session data (cookies) persists on disk for the next run.',
    inputSchema: {},
  },
  wrap(() => core.close())
);

const transport = new StdioServerTransport();
await server.connect(transport);
