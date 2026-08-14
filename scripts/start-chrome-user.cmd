@echo off
rem Launch the user's real Chrome with a CDP port for browser-agent.
rem Port mode is used instead of Playwright's pipe because launchPersistentContext
rem can stall indefinitely on heavy real user profiles (Chrome >= 15x).
rem Started detached (WMI / task scheduler / double-click) so bash does not wait.
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir=C:\Users\eda\AppData\Local\Google\Chrome\User Data --remote-debugging-port=9222 --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled about:blank
