@echo off
setlocal
rem Launch Chrome with a dedicated, persistent browser-agent profile and CDP port.
rem Complete login or 2FA in this window once; cookies persist in the profile.
rem A non-default profile also avoids locking or modifying the normal Chrome profile.

set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" (
  echo Chrome was not found. Set CHROME_EXE in this script to the installed chrome.exe path.
  exit /b 1
)

set "BROWSER_AGENT_PROFILE_DIR=%LOCALAPPDATA%\browser-agent\profiles\chrome-cdp"
start "browser-agent Chrome" "%CHROME_EXE%" "--user-data-dir=%BROWSER_AGENT_PROFILE_DIR%" --remote-debugging-port=9222 --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled about:blank
endlocal
