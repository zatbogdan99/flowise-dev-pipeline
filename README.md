# flowise-dev-pipeline

Pipeline multi-agent refolosibil care duce un task din backlog **cap-coadă, headless**:
`branch → plan → implement → review → (fix) → verify → PR` — sau, dacă verificarea pică,
notează în task exact ce lipsește.

Orchestrarea o face **Flowise** (AgentFlow V2, în browser); munca reală o fac **CLI-urile de
agenți** (Claude Code + Codex, pe abonamente, NU chei API), apelate de un serviciu local
Node — **runner-ul** — care e puntea HTTP:

```
Flowise (noduri HTTP) → HTTP → agent-runner.mjs (127.0.0.1:<port>) → claude / codex → repo-urile git
```

| Pas | Endpoint | Cine | Mod |
|-----|----------|------|-----|
| 0 | `/branch` | cod determinist (fără agent) | refuză task inexistent / working tree murdar; creează `ticket/<id>-<slug>` în toate repo-urile, din branch-ul principal |
| 1 | `/plan` | Claude Code | read-only (`--disallowedTools`) |
| 2 | `/implement` | Claude Code | scrie, fără commit |
| 3 | `/review` | Codex | `--sandbox read-only`, JSON cu severități |
| 4 | `/fix` | Claude Code | scrie, fără commit |
| 5 | `/verify` | Codex | `--sandbox read-only`; criteriile din task + testele repo-urilor atinse |
| 6 | `/done` | Codex | `danger-full-access`: backlog→Done, commit, push, **deschide** PR (nu face merge — merge-ul e al omului) |
| 6b | `/flag-incomplete` | Codex | `workspace-write`: scrie în task de ce NU a trecut |

Starea (plan, diff, review) trăiește **în runner**, per task — nodurile Flowise trimit doar
`{"taskId": "..."}`. Dacă repornești runner-ul la mijloc, reia de la `/branch`.

## Instalare pe un proiect NOU

```powershell
cd <workspace-ul proiectului>          # folderul care contine repo-urile git
git clone https://github.com/zatbogdan99/flowise-dev-pipeline pipeline
cd pipeline
npm install
# wizard-ul de configurare (agentul scaneaza, intreaba ce nu poate deduce, scrie configul):
claude   # apoi cere-i: "citeste INIT.md si initializeaza pipeline-ul"
```

Wizard-ul produce:
- `<workspace>/.dev-pipeline/pipeline.config.json` — configul proiectului (repo-uri, port, backlog, teste)
- `<workspace>/AGENTS.md` — regulile pentru agenți (no deploy etc.), dacă nu exista
- `<workspace>/.dev-pipeline/agentflow.generated.json` — flow-ul Flowise cu portul proiectului (importat automat prin API dacă Flowise rulează, altfel îl tragi manual peste un canvas gol)

Apoi, zi de zi:
```powershell
.\pipeline\start-flowise.bat     # o data per masina (instanta e PARTAJATA intre proiecte)
.\pipeline\start-runner.cmd      # per proiect; reporneste-l dupa orice git pull in pipeline/
# in chat-ul flow-ului din Flowise scrii ID-ul taskului (ex. task-001) si pipeline-ul curge singur
```

## Configul proiectului

`<workspace>/.dev-pipeline/pipeline.config.json` — vezi schema completă în [INIT.md](INIT.md).
NU face parte din acest repo (e per proiect); repo-ul se actualizează cu `git pull` fără să-ți
atingă configul. Env vars (`PORT`, `TEST_CMD_<REPO>`, `DEFAULT_BRANCH_<REPO>`, `CLAUDE_MODEL`,
`CODEX_MODEL`, ...) rămân override-uri opționale peste config.

**`defaultBranch` se fixează explicit per repo.** Detecția automată există doar ca fallback —
un `main` local abandonat a păcălit-o o dată și pipeline-ul a lucrat pe istoria greșită.

## Gotchas (plătite cu debugging, nu le regresa)

1. **CLI-urile native (claude/codex/gh) se lansează FĂRĂ shell** — `shell:true` + cmd.exe
   trunchiază argumentul la primul newline → agentul primește promptul fără task și improvizează.
   Doar `npm` rămâne shim `.cmd` (vezi `NEEDS_SHELL`).
2. Textele mari (plan/diff/verdict) merg pe **stdin**, nu ca argument (ENAMETOOLONG pe Windows).
3. Referințele Flowise la output-ul altui nod trebuie să conțină literal `.output.`:
   `{{ httpAgentflow_5.output.http.data.allCriteriaMet }}`. Condițiile au tipul valorii
   (boolean/number), NU „string".
4. API-ul Flowise cere header-ul `x-request-from: internal`, altfel „Unauthorized Access".
5. Flowise 3.1.x cere **Node 20** (nu 22) și `HTTP_SECURITY_CHECK=false` ca nodurile HTTP să
   poată lovi localhost.
6. `git diff` NU vede fișierele noi — runner-ul face `git add --intent-to-add .` înainte
   (altfel reviewer-ul nu vede exact codul scris de la zero).
7. `/branch` cere working tree curat și task existent în backlog (fail-fast); `{"force":true}`
   sare verificările, doar pentru rulări manuale.
8. Gemini/`agy` NU funcționează headless (stdout gol la `agy -p`) — de-asta verificarea e pe Codex.

## Fișiere

- `agent-runner.mjs` — runner-ul unificat (1..N repo-uri, config-driven)
- `agentflow.template.json` — flow-ul Flowise cu `__PORT__` placeholder
- `import-flow.mjs` — generează/importă flow-ul proiectului
- `INIT.md` — wizard-ul de inițializare (îl rulează un agent)
- `start-runner.cmd`, `start-flowise.bat` — pornire
- `legacy/` — (doar în istoric git) runnerele originale pre-unificare

## Proiecte care îl folosesc

- `hai-in-sat` (multi-repo: backend Spring Boot + frontend Angular) — port 8787, flow „Dev pipeline agentflow"
- `cresa-rm-valcea` (single-repo: Angular SSR) — port 8788, flow „cresa agentflow"
