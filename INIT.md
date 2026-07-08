# INIT.md — wizard de inițializare a pipeline-ului pe un proiect nou

> **Pentru agent (Claude Code / Codex).** Utilizatorul te-a pornit în folderul `pipeline/` (clona repo-ului `flowise-dev-pipeline`) dintr-un workspace de proiect și ți-a cerut să inițializezi pipeline-ul. Urmează pașii de mai jos. **Scanează întâi determinist; pune întrebări DOAR unde nu ești sigur — grupate, nu una câte una.** La final confirmă utilizatorului ce ai salvat.

## Context: ce configurezi

- `ROOT` = folderul **părinte** al lui `pipeline/` (workspace-ul proiectului). Toate căile din config sunt relative la ROOT.
- Ținta ta este să scrii `ROOT/.dev-pipeline/pipeline.config.json` (creezi folderul dacă lipsește), să te asiguri că există `ROOT/AGENTS.md` cu regulile pentru agenți, și să generezi flow-ul Flowise al proiectului.
- Dacă `pipeline.config.json` EXISTĂ deja: arată-l utilizatorului pe scurt și întreabă-l dacă vrea reconfigurare sau doar verificare. Nu suprascrie fără confirmare.

## Pasul 1 — Scanează workspace-ul (determinist, fără întrebări)

1. **Repo-urile git**: caută foldere cu `.git` valid la 1 și la 2 niveluri sub ROOT (există layout-uri cu dublare de folder, ex. `hai-in-sat/hai-in-sat/`). Verifică cu `git -C <dir> rev-parse --is-inside-work-tree`. Ignoră folderele `pipeline`, `flowise`, `node_modules`, `.dev-pipeline`, `.git` goale.
2. **Per repo detectează**:
   - *Stack*: `package.json` cu `@angular/core` → Angular (`testCmd` propus: `npx ng test --watch=false` + `--browsers=ChromeHeadless` dacă folosește Karma; dacă folosește vitest, fără flag de browser); `pom.xml`/`mvnw` → Java/Maven (`testCmd` propus: `.\mvnw.cmd -q test`); `build.gradle` → Gradle; altfel notează ce vezi.
   - *Branch principal*: `git -C <dir> for-each-ref --format="%(refname:short)" refs/heads`. **ATENȚIE, lecție învățată pe pielea noastră**: dacă există ȘI `main` ȘI `master` local, NU ghici — arată utilizatorului `git log --oneline -3` din fiecare și **întreabă-l care e cel real** (la hai-in-sat, `main` era o istorie abandonată aproape goală și pipeline-ul a creat branch-uri și PR-uri pe baza greșită). Branch-ul ales se scrie EXPLICIT în config (`defaultBranch`) — nu lăsa „auto".
   - *Rol*: backend/frontend/unic — după stack; dace e ambiguu, întrebi la Pasul 2.
3. **Backlog-ul**: caută un folder `backlog/` (de obicei în repo-ul de frontend sau în repo-ul unic) cu structura Backlog.md (`tasks/`, `completed/`, `config.yml`). Dacă nu găsești, întrebi.
4. **Port liber**: pornește de la 8787 și verifică ce e ocupat (`netstat -ano | findstr LISTENING | findstr ":87"`) ȘI ce porturi folosesc alte proiecte cu pipeline de pe mașină, dacă utilizatorul le știe. Propune primul liber (8787, 8788, 8789...) și confirmă-l la Pasul 2 — două runnere nu pot împărți un port.

## Pasul 2 — Întrebări (DOAR ce n-ai putut deduce; grupat, cu propunerile tale ca default)

Template de întrebări — sari peste tot ce ai aflat cert la scanare:
1. Scurtă descriere a proiectului (o frază; intră în promptul agenților ca și context).
2. Care repo e backend / care frontend (dacă rolurile sunt ambigue)? Numele scurte din config (`name`) devin etichetele din prompturi și din variabilele env (`TEST_CMD_<NAME>`).
3. Branch-ul principal per repo (doar dacă `main`+`master` coexistă sau nu există niciunul).
4. Comenzile de test per repo (arată propunerea ta; acceptă „fără teste").
5. Portul runner-ului (propune primul liber).
6. Numele flow-ului în Flowise (propune `<numele proiectului> pipeline`).

## Pasul 3 — Scrie configul

Scrie `ROOT/.dev-pipeline/pipeline.config.json` cu EXACT această schemă (fără câmpuri inventate):

```json
{
  "projectName": "numele-proiectului",
  "port": 8789,
  "flowName": "numele-proiectului pipeline",
  "repos": [
    { "name": "backend",  "dir": "cale/relativa/la/ROOT", "defaultBranch": "master", "testCmd": ".\\mvnw.cmd -q test" },
    { "name": "frontend", "dir": "alta/cale",             "defaultBranch": "master", "testCmd": "npx ng test --watch=false" }
  ],
  "backlogPath": "alta/cale/backlog",
  "claudeModel": "opus",
  "codexModel": "gpt-5.5",
  "codexReasoningEffort": "xhigh",
  "context": "o fraza optionala despre proiect, injectata in prompturile agentilor"
}
```

Note:
- `repos` poate avea 1 sau mai multe intrări; `name` scurt, lowercase, fără spații.
- `backlogPath` e folderul backlog (sau un fișier unic `backlog.md`, dacă proiectul așa lucrează).
- `defaultBranch` OBLIGATORIU explicit per repo (vezi lecția de la Pasul 1).
- Modelele: lasă default-urile de mai sus dacă utilizatorul nu cere altceva.

## Pasul 4 — AGENTS.md la ROOT

Dacă `ROOT/AGENTS.md` NU există, creează-l cu conținutul de mai jos (adaptat la numele proiectului); dacă există, doar verifică să conțină regula „no deploy" și las-o cum e.

```markdown
# AGENTS.md — reguli pentru agenții automați (Claude Code, Codex)

Acest folder e workspace-ul pipeline-ului `pipeline/agent-runner.mjs` pentru proiectul **<NUME>**.

## NU face deploy — NICIODATĂ

Agenții **NU au voie să facă deploy** sub nicio formă: `gcloud app deploy`, `firebase deploy`,
`vercel`, `netlify deploy`, `npm publish` sau orice comandă care publică în producție.

**Sarcina ta se oprește la: modificările pe branch-ul `ticket/...` + Pull Request.** Atât.
Deploy-ul îl face omul, manual, după ce aprobă PR-ul. Dacă un task pare să ceară deploy,
oprește-te la PR și menționează că deploy-ul rămâne în sarcina omului.
```

## Pasul 5 — Flow-ul Flowise

1. Rulează `node import-flow.mjs` (din folderul `pipeline/`). Scriptul generează `ROOT/.dev-pipeline/agentflow.generated.json` cu portul din config.
2. Dacă Flowise rulează (localhost:3000), încearcă `node import-flow.mjs --import`. Dacă API-ul refuză, spune utilizatorului pașii manuali: Flowise → Agentflows → Add New → trage fișierul generat peste canvas → Save cu numele din config.
3. Dacă Flowise nu e instalat pe mașină: instalarea e partajată între proiecte (o singură instanță). Indică utilizatorului `start-flowise.bat` (editează calea din el dacă instalarea e în alt loc) și memoria de instalare: Flowise 3.1.2 cere **Node 20**, nu 22.

## Pasul 6 — Verificare finală (fă-o, nu doar o recomanda)

1. `npm install` în `pipeline/` dacă lipsește `node_modules/`.
2. Pornește runner-ul pe un port de test: `PORT=8799 node agent-runner.mjs` (oprește-l după).
3. `POST /branch` cu un taskId INEXISTENT → trebuie să întorci eroarea „nu exista in backlog" (fail-fast-ul funcționează = configul backlog-ului e corect).
4. Arată utilizatorului rezumatul: configul scris, flow-ul generat/importat, cum pornește totul:
   - `.\start-flowise.bat` (o dată per mașină)
   - `.\pipeline\start-runner.cmd` (per proiect)
   - în chat-ul flow-ului din Flowise se scrie ID-ul taskului (ex. `task-001`).

## Reguli pentru tine

- NU modifica nimic în repo-urile proiectului (doar `.dev-pipeline/`, `AGENTS.md` la ROOT și fișiere din `pipeline/` dacă e cazul).
- NU face commit/push nicăieri.
- Dacă workspace-ul are deja un config al altui sistem (`.dev-pipeline/project.md` de la pluginurile dev-pipeline), citește-l — conține răspunsuri gata date (branch principal, comenzi de test) și trebuie să rămână CONSISTENT cu ce scrii tu în `pipeline.config.json`.
