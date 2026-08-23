# browser-agent — 通用瀏覽器自動化（Pi + Skill + CLI + MCP）

基於 `research-tasks/browser-agent-ecosystem-survey` 社群調查（2026-08-14）的決策輸出 C010 實作。
四層設計：**Pi extension** 提供原生工具、**CLI** 提供可稽核且 token-efficient 的命令列入口、
**Skill** 教導程序知識與安全邊界、**MCP server** 提供跨 client 的標準協議入口。所有入口共用
同一個 `BrowserCore`，適用於 Windows、macOS 與 Linux。

## 架構

```
browser-agent/
├── extensions/
│   └── pi-browser-agent.ts # Pi 原生 browser_* tools
├── src/
│   ├── core.mjs             # BrowserCore：驅動真實 Chrome/Brave/Edge（共用核心）
│   ├── server.mjs           # HTTP JSON-RPC daemon（127.0.0.1 + token + idle 自動關閉）
│   ├── cli.mjs              # CLI 用戶端（自動啟動 daemon、filter-before-context）
│   └── mcp-server.mjs       # MCP stdio server（包裝同一 core）
├── skills/browser-agent/SKILL.md   # Agent Skills 標準 skill
└── test/                           # CLI、MCP 與 Pi extension 測試
```

## 設計原則（來自社群調查）

1. **Filter before context**：snapshot 有 `--interactive-only` 與 `--max-chars` 上限，避免 MCP 式的 context pollution。
2. **ARIA 語意定位**：`role=button name="Save"`、`text=`、`label=` 優先；`css=` 為最後手段（SPA 的 DOM/ID 頻繁變動）。
3. **Session 持久化**：cookies/localStorage 存於各瀏覽器的專用 profile（`%LOCALAPPDATA%\browser-agent\profiles\<browser>`），跨命令保持登入。
4. **本機安全**：daemon 只 bind `127.0.0.1`，隨機 bearer token 防護，15 分鐘 idle 自動關閉（`BROWSER_AGENT_IDLE_MS=0` 停用）。
5. **不疊加高權限工具**：使用時不要在同一 workflow 疊加 shell/filesystem 存取（見 SKILL.md 安全規則）。

## 安裝

### Pi Agent（建議）

此 repository 是標準 Pi package；一個命令會安裝 runtime dependencies、原生 extension 與 skill：

```sh
pi install https://github.com/luckyegg168/browser-agent.git
```

安裝後開新 session（或執行 `/reload`）。Pi 會直接取得 `browser_navigate`、
`browser_snapshot`、`browser_click`、`browser_screenshot` 等原生工具，不需要另設 MCP 或透過 shell。
更新與移除：

```sh
pi update --extensions
pi remove https://github.com/luckyegg168/browser-agent.git
```

如要先測試而不寫入設定：

```sh
pi -e https://github.com/luckyegg168/browser-agent.git
```

### 通用 CLI / MCP

```sh
git clone https://github.com/luckyegg168/browser-agent.git
cd browser-agent
npm install
```

Node.js 需為 18 以上。CLI、MCP 與 Agent Skills 相容的 harness 均可使用。

瀏覽器：**使用系統安裝的真實 Chrome / Brave / Edge**（透過 `executablePath`），
**不使用 Playwright 內建的 chromium**（其指紋常被網站封鎖）。自動偵測順序：
Chrome → Brave → Edge。可用環境變數覆寫：

```powershell
# 指定偏好瀏覽器
$env:BROWSER_AGENT_BROWSER = "brave"        # chrome | brave | edge
# 或直接指定執行檔
$env:BROWSER_AGENT_EXECUTABLE_PATH = "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
# 預設開真實視窗；要無頭執行：
$env:BROWSER_AGENT_HEADLESS = "1"
# 測試或多實例需要隔離 daemon 狀態時：
$env:BROWSER_AGENT_STATE_DIR = "C:\path\to\isolated-state"
```

確認偵測到的瀏覽器：`node src/cli.mjs browsers`

上述環境變數適用所有平台。在 PowerShell 使用 `$env:NAME = "value"`；在 bash/zsh 使用
`export NAME=value`。Pi package、CLI 與 MCP 都讀取相同設定。

### 登入並保存工作階段

一般用法只要以可見模式開啟登入頁，接著在瀏覽器視窗中自行完成密碼與 2FA：

```powershell
node src/cli.mjs open https://example.com/login
```

登入 cookie 會保留在 browser-agent 的專用 profile；不要把密碼或驗證碼放進命令列。
如需連接到一個保持開啟的 Chrome 視窗，依序執行
`scripts\start-chrome-user.cmd` 與 `scripts\start-daemon-user-profile.cmd`。這些腳本會自動使用目前的 Windows 使用者路徑，且不會碰觸日常 Chrome profile。

## CLI 用法

```powershell
node src/cli.mjs open https://example.com
node src/cli.mjs snapshot --interactive-only --max-chars 4000
node src/cli.mjs click 'role=button name="Save"'
node src/cli.mjs fill 'label=Email' user@example.com
node src/cli.mjs extract 'article h2' --limit 10
node src/cli.mjs screenshot out.png --full-page
node src/cli.mjs eval 'document.title'
node src/cli.mjs status / pages / switch <index>
node src/cli.mjs close / daemon start|stop|status
```

daemon 會在第一次指令時自動背景啟動；全部指令皆可 pipe 再過濾。

## MCP 使用

```jsonc
// opencode.jsonc
"mcp": {
  "browser-agent": {
    "type": "local",
    "command": ["node", "C:/path/to/browser-agent/src/mcp-server.mjs"],
    "enabled": true
  }
}
```

工具：`browser_navigate / browser_open / browser_snapshot / browser_click /
browser_fill / browser_type / browser_press / browser_extract /
browser_screenshot / browser_eval / browser_status / browser_pages /
browser_switch_page / browser_close`（14 個）。

## Skill 使用

Skill 位於 `skills/browser-agent/SKILL.md`，符合 Agent Skills 標準。Pi package 會自動載入；其他支援
Agent Skills 的 harness 可直接加入此目錄。內容涵蓋 Pi tools、CLI、MCP、target 語法、安全規則
（含 prompt injection）與故障處理。

## 驗證

```sh
npm test          # CLI 全流程 + 分頁切換 + MCP initialize/tools/list/call
npm run test:pi   # Pi extension 註冊 + 真實 headless browser 操作 + screenshot（需 pi 在 PATH）
```

## 場景分工（調查結論 C010）

| 場景 | 使用 |
|---|---|
| Pi Agent 內的網頁操作與畫面驗收 | 本專案 Pi extension + skill |
| shell 型 agent、批次作業 | 本專案 CLI + skill |
| 標準 MCP 協議入口（其他 client） | 本專案 MCP server |
| 前端測試 / 跨瀏覽器 QA | 外部 Playwright MCP |
| 線上除錯（console/network/效能） | 外部 Chrome DevTools MCP |
| 登入牆 / 2FA / 個人 dashboard | 外部 mcp-chrome（extension 型） |

## 限制與後續

- 未做正式 benchmark（CLI vs MCP token 成本/成功率）：規劃為獨立任務（見 survey 的 benchmark_plan.md）。
- `browser_eval` 允許頁面 context JS 執行：僅限頁面內，但受 prompt injection 影響的輸出需人工二次確認。
- MCP 協議 2026-07-28 已轉 stateless：SDK 升級時需重新驗證握手。
