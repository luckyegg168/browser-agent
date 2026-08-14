@echo off
rem browser-agent daemon launcher using the user's real Chrome profile via CDP.
rem Requires start-chrome-user.cmd to have started Chrome on port 9222.
rem Started detached (WMI) so opencode/bash do not wait on the process tree.
rem NOTE: while this daemon runs, the Chrome started by start-chrome-user.cmd is
rem the user's real profile ? do not open a second Chrome instance on it.
rem `browser-agent daemon stop` only detaches; the Chrome window stays open.
set BROWSER_AGENT_BROWSER=chrome
set "BROWSER_AGENT_PROFILE_DIR=C:\Users\eda\AppData\Local\Google\Chrome\User Data"
set BROWSER_AGENT_CDP_URL=http://127.0.0.1:9222
cd /d D:\Research-Team-v3\browser-agent
node src\server.mjs --daemon
