@echo off
setlocal

set "ROOT=C:\Users\Bogd\Desktop\site cresa"
set "FRONTEND_DIR=cresa-rm-valcea"
set "BACKLOG_PATH=cresa-rm-valcea\backlog"
rem branch-ul principal, fixat EXPLICIT (detectia automata poate fi pacalita de branch-uri abandonate)
set "DEFAULT_BRANCH_FRONTEND=master"
set "TEST_CMD_FRONTEND=npx ng test --watch=false"
set "PORT=8788"
set "HTTP_SECURITY_CHECK=false"
set "CLAUDE_MODEL=opus"
set "CODEX_MODEL=gpt-5.5"
set "CODEX_REASONING_EFFORT=xhigh"

echo Pornesc agent-runner (cresa)...
echo   ROOT:      %ROOT%
echo   frontend:  %FRONTEND_DIR%
echo   backlog:   %BACKLOG_PATH%
echo   port:      %PORT%
echo   claude:    %CLAUDE_MODEL%  ^| codex: %CODEX_MODEL%

node "%~dp0agent-runner.mjs"
