@echo off
setlocal
rem Porneste agent-runner-ul. TOATA configurarea proiectului sta in:
rem   ..\.dev-pipeline\pipeline.config.json   (generat de wizard — vezi INIT.md)
rem Env vars raman override-uri OPTIONALE pentru experimente ad-hoc:
rem   PORT, CLAUDE_MODEL, CODEX_MODEL, CODEX_REASONING_EFFORT,
rem   TEST_CMD_<REPO>, DEFAULT_BRANCH_<REPO>, BACKLOG_PATH,
rem   CLAUDE_TIMEOUT_MS (default 30 min), CLI_TIMEOUT_MS (default 15 min).

node "%~dp0agent-runner.mjs"
