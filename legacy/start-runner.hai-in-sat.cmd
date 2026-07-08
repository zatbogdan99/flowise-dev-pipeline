@echo off
setlocal

set "ROOT=C:\Users\Bogd\Desktop\Hai in sat\HAI IN SAT PROIECTE"
set "BACKEND_DIR=java.hai-in-sat\hai-in-sat"
set "FRONTEND_DIR=hai-in-sat\hai-in-sat"
set "BACKLOG_PATH=hai-in-sat\hai-in-sat\backlog"
rem branch-urile principale, fixate EXPLICIT (backend-ul a avut un `main` abandonat care pacalea detectia)
set "DEFAULT_BRANCH_BACKEND=master"
set "DEFAULT_BRANCH_FRONTEND=master"
set "TEST_CMD_BACKEND=.\mvnw.cmd -q test"
set "TEST_CMD_FRONTEND=npx ng test --watch=false --browsers=ChromeHeadless"
set "HTTP_SECURITY_CHECK=false"
set "CLAUDE_MODEL=opus"
set "CODEX_MODEL=gpt-5.5"
set "CODEX_REASONING_EFFORT=xhigh"

echo Pornesc agent-runner...
echo   ROOT:      %ROOT%
echo   backend:   %BACKEND_DIR%
echo   frontend:  %FRONTEND_DIR%
echo   backlog:   %BACKLOG_PATH%
echo   claude:    %CLAUDE_MODEL%  ^| codex: %CODEX_MODEL%

node "%~dp0agent-runner.mjs"
