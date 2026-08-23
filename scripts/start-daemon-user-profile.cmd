@echo off
setlocal
rem browser-agent daemon launcher for the dedicated Chrome CDP profile.
rem Requires start-chrome-user.cmd to have started Chrome on port 9222.
set BROWSER_AGENT_BROWSER=chrome
set "BROWSER_AGENT_PROFILE_DIR=%LOCALAPPDATA%\browser-agent\profiles\chrome-cdp"
set BROWSER_AGENT_CDP_URL=http://127.0.0.1:9222
cd /d "%~dp0.."
node src\server.mjs --daemon
endlocal
