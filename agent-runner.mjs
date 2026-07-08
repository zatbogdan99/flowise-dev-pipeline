// agent-runner.mjs — punte între Flowise și CLI-urile de cod (claude/codex), pe abonamente.
// Runner UNIFICAT, configurabil per proiect: 1..N repo-uri git sub un folder părinte (ROOT).
//
// Așezare pe disc (repo-ul flowise-dev-pipeline clonat ca subfolder al workspace-ului):
//   <ROOT>/                                  <- workspace-ul proiectului (NU e neapărat repo git)
//     pipeline/                              <- clona acestui repo (agent-runner.mjs, INIT.md, ...)
//     .dev-pipeline/pipeline.config.json     <- configul proiectului (generat de wizard — vezi INIT.md)
//     <repo-urile git ale proiectului>
//
// Roluri (pașii pipeline-ului; fiecare e un endpoint HTTP apelat de un nod Flowise):
//   step 0 /branch → (cod determinist, fara agent) : creează branch-ul ticket în TOATE repo-urile
//   /plan          → Claude Code (read-only)       : plan detaliat de implementare
//   /implement     → Claude Code (scrie)           : implementează planul
//   /review        → Codex (read-only)             : review pe diff-ul combinat, cu severități
//   /fix           → Claude Code (scrie)           : repară ce a semnalat review-ul
//   /verify        → Codex (read-only)             : criterii de acceptare; testele rulează separat, per repo
//   /done          → Codex (danger-full-access)    : backlog -> Done + commit/push/PR per repo modificat
//   /flag-incomplete → Codex (workspace-write)     : notează în backlog statusul parțial
//
// Pornire:  .\start-runner.cmd  (din folderul pipeline/ sau prin shim-ul din ROOT)
// Necesită instalate și AUTENTIFICATE: claude, codex, git, gh (pentru PR).

import express from "express";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);

// --- configurare: ROOT = părintele folderului pipeline/; config = <ROOT>/.dev-pipeline/pipeline.config.json ---
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT || path.resolve(SCRIPT_DIR, "..");
const CONFIG_PATH = process.env.PIPELINE_CONFIG || path.join(ROOT, ".dev-pipeline", "pipeline.config.json");

let CFG;
try {
  CFG = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8"));
} catch (e) {
  console.error(
    `\nNu am putut citi configul pipeline-ului: ${CONFIG_PATH}\n(${e.message})\n\n` +
    `La un proiect NOU, ruleaza intai wizard-ul de initializare:\n` +
    `  1. deschide un terminal in folderul pipeline/\n` +
    `  2. porneste \`claude\` si cere-i: "citeste INIT.md si initializeaza pipeline-ul"\n` +
    `Wizard-ul scaneaza workspace-ul, iti pune intrebari unde nu e sigur si scrie configul.\n`);
  process.exit(1);
}

// nume env sigur derivat din numele repo-ului: "frontend" -> TEST_CMD_FRONTEND / DEFAULT_BRANCH_FRONTEND
const envKey = (prefix, name) => `${prefix}_${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

// repo-urile proiectului, din config (env vars raman override-uri optionale, per repo)
// defaultBranch: fixat explicit in config — detectia automata poate insela (ex. un `main` local
// abandonat a facut /branch sa porneasca din istoria gresita).
const REPOS = (CFG.repos || []).map(r => ({
  name: r.name,
  dir: path.resolve(ROOT, r.dir),
  testCmd: process.env[envKey("TEST_CMD", r.name)] ?? r.testCmd ?? "",
  defaultBranch: process.env[envKey("DEFAULT_BRANCH", r.name)] ?? r.defaultBranch ?? "",
}));
if (!REPOS.length) {
  console.error(`Configul ${CONFIG_PATH} nu are "repos": [] — adauga cel putin un repo (vezi INIT.md).`);
  process.exit(1);
}
const repoLabel = (repo) => path.relative(ROOT, repo.dir) || path.basename(repo.dir);

const PORT = Number(process.env.PORT || CFG.port || 8787);
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || CFG.claudeModel || "opus"; // alias sigur; id-urile exacte pot da "unavailable"
const CODEX_MODEL = process.env.CODEX_MODEL || CFG.codexModel || "gpt-5.5";
const CODEX_REASONING_EFFORT = process.env.CODEX_REASONING_EFFORT || CFG.codexReasoningEffort || "xhigh";

// rulează un executabil; cwd implicit = ROOT (CLI-urile văd toate repo-urile proiectului)
// - stdin inchis imediat: lansate fara terminal, unele CLI-uri asteapta input la nesfarsit
// - timeout configurabil: un blocaj devine eroare vizibila, nu bulina galbena eterna. Default 15 min
//   pentru pasii usori; pasii grei de cod (plan/implement/fix via Claude) primesc 30 min (CLAUDE_TIMEOUT_MS).
const CLI_TIMEOUT_MS = Number(process.env.CLI_TIMEOUT_MS || CFG.cliTimeoutMs || 15 * 60 * 1000);
const CLAUDE_TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || CFG.claudeTimeoutMs || 30 * 60 * 1000);

const app = express();
app.use(express.json({ limit: "10mb" }));

// logging: vezi in consola fiecare pas, cand a pornit si cat a durat
app.use((req, res, nextMw) => {
  const t0 = Date.now();
  console.log(`\n> ${new Date().toLocaleTimeString()}  ${req.method} ${req.url}  body=${JSON.stringify(req.body).slice(0, 200)}`);
  res.on("finish", () =>
    console.log(`# ${req.url} terminat in ${((Date.now() - t0) / 1000).toFixed(1)}s (status ${res.statusCode})`));
  nextMw();
});

// Doar shim-urile .cmd au nevoie de shell (Node refuza sa lanseze .cmd direct, post CVE-2024-27980).
// claude/codex/gh sunt binare NATIVE .exe -> le lansam FARA shell, ca argumentele
// (prompturi multi-linie, ghilimele, |) sa ajunga INTACTE la proces. Cu shell:true, cmd.exe
// TRUNCHIA argumentul la primul newline -> agentii primeau doar repoContext-ul (fara ce task!)
// si improvizau, ajungand sa lucreze alt task. git deja rula fara shell si mergea.
const NEEDS_SHELL = new Set(["npm"]); // doar npm a ramas shim .cmd
async function cli(cmd, args, cwd = ROOT, stdinData = null, timeoutMs = CLI_TIMEOUT_MS) {
  const useShell = process.platform === "win32" && NEEDS_SHELL.has(cmd);
  // cu shell:true argumentele cu spatii/ghilimele trebuie citate, altfel shell-ul le rupe
  const finalArgs = useShell
    ? args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`)
    : args;
  try {
    const pending = exec(cmd, finalArgs, {
      cwd,
      maxBuffer: 50 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      shell: useShell,
      windowsHide: true,
    });
    // fara handler de error, un EPIPE (CLI-ul moare in timp ce ii scriem stdin-ul) ar omori runner-ul
    pending.child?.stdin?.on("error", () => {});
    if (stdinData != null) {
      pending.child?.stdin?.write(stdinData);
    }
    pending.child?.stdin?.end();
    const { stdout } = await pending;
    return stdout.trim();
  } catch (e) {
    // eroarea reala, vizibila in consola runner-ului (nu doar in raspunsul HTTP)
    const detail = (e.stderr || "") + (e.stdout || "");
    console.error(`  ✗ EROARE la "${cmd} ${args[0] ?? ""}": ${e.message}${detail ? `\n${detail.slice(-1500)}` : ""}`);
    throw new Error(`${cmd} a esuat: ${e.message}${detail ? ` | ${detail.slice(-400)}` : ""}`);
  }
}

async function shell(command, cwd = ROOT) {
  const isWindows = process.platform === "win32";
  const cmd = isWindows ? "powershell.exe" : "bash";
  const args = isWindows
    ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command]
    : ["-lc", command];
  const pending = exec(cmd, args, {
    cwd,
    maxBuffer: 50 * 1024 * 1024,
    timeout: CLI_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  pending.child?.stdin?.end();
  const { stdout, stderr } = await pending;
  return `${stdout}${stderr ? `\n${stderr}` : ""}`.trim();
}

// extrage JSON dintr-un raspuns de agent: curata gardurile ```json si ia ULTIMUL obiect {...} balansat
// (agentii pun deseori proza inainte, apoi JSON-ul final)
function extractJson(text) {
  if (!text) return null;
  let s = String(text);
  // 1) incearca continutul unui bloc ```json ... ``` (ultimul, daca sunt mai multe)
  const fences = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(m => m[1].trim());
  const candidates = [...fences];
  // 2) plus toate obiectele {...} balansate din tot textul
  let depth = 0, start = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}") { depth--; if (depth === 0 && start !== -1) { candidates.push(s.slice(start, i + 1)); start = -1; } }
  }
  // incearca de la ultimul candidat spre primul; primul care contine cheile asteptate castiga
  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(candidates[i]);
      if (obj && typeof obj === "object") return obj;
    } catch { /* incearca urmatorul */ }
  }
  return null;
}

// rezumat scurt in consola: ce a facut/intors un agent (trunchiat ca sa nu inunde terminalul)
function summarize(label, text, max = 500) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  console.log(`  ~ ${label}: ${t.length > max ? t.slice(0, max) + " […]" : t || "(gol)"}`);
}

// loghează un text INTEGRAL (ex. planul), netrunchiat: in consola intre delimitatori + intr-un
// fisier sub runner-logs/, ca sa-l poti citi linistit dupa ce pasul s-a terminat.
async function logFull(label, taskId, text, fileBase) {
  const body = String(text ?? "");
  console.log(`\n========== ${label} COMPLET — ${taskId} ==========\n${body}\n========== SFARSIT ${label} (${taskId}) ==========\n`);
  try {
    const dir = path.join(ROOT, "runner-logs");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${fileBase}.txt`);
    await fs.writeFile(file, body, "utf8");
    console.log(`  ~ ${label} salvat integral in: ${path.relative(ROOT, file)}`);
  } catch (e) {
    console.error(`  ✗ nu am putut salva ${label} in fisier: ${e.message}`);
  }
}

// --- wrappere pe CLI-uri (toate neinteractive, pornite din ROOT) ---
// NB: agy/Gemini NU merge headless: `agy models` se blocheaza, iar `agy -p` iese cu cod 0
// dar fara stdout (depinde de sesiunea/proxy-ul Antigravity). De aceea pasii de verificare
// ruleaza pe Codex.

// Permisiuni Claude Code in mod headless (-p): --permission-mode explicit, forma documentata.
// - claudeRead: bypass, dar fortat read-only prin --disallowedTools (uneltele de scriere nici
//   nu exista in sesiune) -> /plan nu poate modifica nimic.
// - claudeWrite: bypass complet, are voie sa editeze.
const claudeRead = (prompt) =>
  cli("claude", ["-p", prompt, "--model", CLAUDE_MODEL,
    "--permission-mode", "bypassPermissions",
    "--disallowedTools", "Edit,Write,MultiEdit,NotebookEdit"], ROOT, null, CLAUDE_TIMEOUT_MS);

const claudeWrite = (prompt, stdinData = null) =>
  cli("claude", ["-p", prompt, "--model", CLAUDE_MODEL,
    "--permission-mode", "bypassPermissions"], ROOT, stdinData, CLAUDE_TIMEOUT_MS);

// Codex (neinteractiv, din ROOT care nu e repo git -> --skip-git-repo-check). Instructiunea ca
// argument; textul mare (diff/verdict) pe stdin (evita ENAMETOOLONG pe Windows).
// Sandbox per rol: read-only (review/verify), workspace-write (flag-incomplete scrie in backlog),
// danger-full-access (done: git push + gh PR au nevoie de retea + credentialele gh din afara workspace).
const codexExec = (sandbox, prompt, stdinData = null) =>
  cli("codex", [
    "exec",
    "--sandbox", sandbox,
    "--skip-git-repo-check",
    "--model", CODEX_MODEL,
    "--config", `model_reasoning_effort="${CODEX_REASONING_EFFORT}"`,
    prompt,
  ], ROOT, stdinData);

const codexReview = (prompt, diff) => codexExec("read-only", prompt, diff);                       // /review
const codexVerify = (prompt) => codexExec("read-only", prompt);                                   // /verify
const codexFlag = (prompt, stdinData = null) => codexExec("workspace-write", prompt, stdinData);  // /flag-incomplete (scrie in backlog)
const codexDone = (prompt) => codexExec("danger-full-access", prompt);                            // /done (git push + gh PR)

// --- git pe mai multe repo-uri ---
const git = (repo, args) => cli("git", args, repo.dir);

// branch-ul principal al unui repo: intai cel fixat prin config/env, apoi detectie main/master (silentios)
async function defaultBranch(repo) {
  if (repo.defaultBranch) return repo.defaultBranch; // setat explicit in pipeline.config.json sau env
  const refs = await git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(() => "");
  const locals = refs.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (locals.includes("main")) return "main";
  if (locals.includes("master")) return "master";
  try {
    const ref = await git(repo, ["symbolic-ref", "refs/remotes/origin/HEAD"]); // refs/remotes/origin/main
    return ref.split("/").pop();
  } catch { return locals[0] || "master"; }
}

// transforma un nume in slug sigur pentru branch
function slugifyBranch(name) {
  return String(name)
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "") // scoate diacriticele
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "task";
}

// deriva un slug din titlul task-ului (din numele fisierului real), determinist, fara agent
async function slugFromTask(taskId) {
  const f = await taskFilePath(taskId);
  if (f) {
    const base = path.basename(f).replace(/\.[^.]+$/, "");
    const idLow = taskId.toLowerCase();
    const afterId = base.toLowerCase().includes(idLow) ? base.toLowerCase().split(idLow)[1] : base;
    return slugifyBranch(afterId).split("-").slice(0, 6).join("-");
  }
  // fallback: backlog ca fisier unic -> caut linia titlului
  if (BACKLOG_IS_FILE) {
    try {
      const backlogAbs = path.isAbsolute(BACKLOG) ? BACKLOG : path.join(ROOT, BACKLOG);
      const content = await fs.readFile(backlogAbs, "utf8");
      const re = new RegExp(`^.*${taskId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`, "im");
      const line = content.match(re)?.[0] || "";
      const afterId = line.toLowerCase().split(taskId.toLowerCase())[1] || line;
      return slugifyBranch(afterId).split("-").slice(0, 6).join("-");
    } catch { /* nimic */ }
  }
  return "";
}

// creeaza/reutilizeaza branch-ul ticket intr-un repo, pornit din branch-ul principal la zi (determinist)
async function ensureBranch(repo, branchName) {
  const base = await defaultBranch(repo);
  await git(repo, ["checkout", base]);
  try { await git(repo, ["pull", "--ff-only"]); } catch { /* fara remote / offline: continuam */ }
  const exists = await git(repo, ["branch", "--list", branchName]);
  if (exists.trim()) {
    await git(repo, ["checkout", branchName]); // exista deja -> doar ne mutam, pastram ce e pe el
  } else {
    await git(repo, ["checkout", "-b", branchName]);
  }
  return git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

async function currentBranches() {
  const out = {};
  for (const r of REPOS) out[r.name] = await git(r, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return out;
}

// diff combinat, etichetat per repo; întoarce și lista repo-urilor cu modificări
async function combinedDiff() {
  let diff = "", changed = [];
  for (const r of REPOS) {
    // `git diff` NU vede fisierele NOI (untracked) — iar implementer-ul nu face commit, deci
    // componentele/serviciile noi ar fi invizibile la review si la detectia repo-urilor atinse.
    // intent-to-add le face vizibile in diff fara sa le stage-uiasca (respecta .gitignore).
    await git(r, ["add", "--intent-to-add", "."]).catch(() => {});
    const d = await git(r, ["diff"]);
    if (d) { changed.push(r.name); diff += `\n===== DIFF ${r.name.toUpperCase()} =====\n${d}\n`; }
  }
  return { diff: diff.trim(), changed };
}

// calea backlog-ului, relativa la ROOT
const BACKLOG = process.env.BACKLOG_PATH || CFG.backlogPath ||
  path.join(path.relative(ROOT, REPOS[0].dir), "backlog");
const BACKLOG_IS_FILE = /\.[^\\/]+$/.test(path.basename(BACKLOG));
const BACKLOG_TARGET = BACKLOG_IS_FILE ? `fisierul "${BACKLOG}"` : `directorul "${BACKLOG}"`;

// repo-ul care GAZDUIESTE backlog-ul (mutarea taskului in Done modifica fisiere din el,
// deci /done il include mereu in lista de commit). Calculat din cai, fara config in plus.
const BACKLOG_ABS = path.isAbsolute(BACKLOG) ? BACKLOG : path.join(ROOT, BACKLOG);
const BACKLOG_REPO = REPOS.find(r => {
  const rel = path.relative(r.dir, BACKLOG_ABS);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}) || null;

function backlogDoneInstruction(taskId) {
  const inRepo = BACKLOG_REPO ? ` (face parte din repo-ul ${BACKLOG_REPO.name})` : "";
  if (BACKLOG_IS_FILE) {
    return `1) Muta task-ul "${taskId}" in sectiunea Done din "${BACKLOG}"${inRepo}.`;
  }
  return `1) Marcheaza task-ul "${taskId}" ca Done in backlog-ul din "${BACKLOG}"${inRepo}: actualizeaza status: Done in front matter si muta fisierul taskului din "tasks" in "completed", pastrand continutul.`;
}

function backlogIncompleteInstruction(taskId) {
  if (BACKLOG_IS_FILE) {
    return `Task-ul "${taskId}" NU a trecut verificarea. In "${BACKLOG}", la acest task, adauga o nota de status partial.`;
  }
  return `Task-ul "${taskId}" NU a trecut verificarea. In fisierul taskului din "${BACKLOG}", adauga o nota de status partial si lasa statusul in To Do sau In Progress.`;
}

// gaseste calea EXACTA a fisierului unui task in folderul backlog (sursa adevarata, fara halucinatie)
async function taskFilePath(taskId) {
  if (BACKLOG_IS_FILE) return null; // backlog e un singur fisier -> nu exista fisier per task
  const root = path.isAbsolute(BACKLOG) ? BACKLOG : path.join(ROOT, BACKLOG);
  const idLow = taskId.toLowerCase();
  for (const sub of ["tasks", "completed", "archive", "drafts", "wont-do", "manual", ""]) {
    const dir = path.join(root, sub);
    try {
      const files = await fs.readdir(dir);
      const match = files.find(f => f.toLowerCase().startsWith(idLow + " ") || f.toLowerCase().startsWith(idLow + "-") || f.toLowerCase() === `${idLow}.md`);
      if (match) return path.relative(ROOT, path.join(dir, match));
    } catch { /* folderul nu exista, continuam */ }
  }
  return null;
}

// referinta clara catre task pentru prompturi: calea fisierului exact daca exista, altfel backlog-ul
async function taskRef(taskId) {
  const f = await taskFilePath(taskId);
  return f
    ? `fisierul task-ului, aflat EXACT la calea "${f}" (citeste DOAR acest fisier pentru cerinta)`
    : `task-ul "${taskId}" din ${BACKLOG_TARGET}`;
}

// --- sesiune per task: runner-ul tine minte starea intre pasi (plan, diff, review, branch) ---
// Astfel nodurile Flowise trimit doar {"taskId": "..."}; textele mari nu mai trec prin template-uri JSON.
const sessions = new Map();
const S = (taskId) => {
  if (!sessions.has(taskId)) sessions.set(taskId, {});
  return sessions.get(taskId);
};

// contextul de proiect injectat in fiecare prompt: generat din config (1 repo vs mai multe),
// plus textul liber optional din config ("context")
const MULTI = REPOS.length > 1;
const repoNames = REPOS.map(r => r.name).join("|");
const repoContext =
  (MULTI
    ? `Lucrezi intr-un folder care contine ${REPOS.length} repo-uri git separate: ` +
      REPOS.map(r => `"${repoLabel(r)}" (${r.name})`).join(" si ") +
      `. Task-urile sunt in ${BACKLOG_TARGET} (cale relativa la folderul curent)` +
      (BACKLOG_REPO ? `, care face parte din repo-ul de ${BACKLOG_REPO.name} si e versionat acolo` : "") +
      `. Un task poate cere modificari in oricare dintre repo-uri sau in toate.`
    : `Lucrezi in repo-ul git "${repoLabel(REPOS[0])}". ` +
      `Task-urile sunt in ${BACKLOG_TARGET} (cale relativa la folderul curent), versionate in acest repo. ` +
      `Toate modificarile se fac in acest singur repo.`) +
  (CFG.context ? ` ${String(CFG.context).trim()}` : "");

// step 0) BRANCH — nume derivat DETERMINIST din titlul task-ului; git real in toate repo-urile
app.post("/branch", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const force = req.body.force === true; // {"force":true} sare peste verificarile de mai jos (doar manual)

    // 0a) fail-fast: taskul trebuie sa EXISTE in backlog — altfel un ID gresit in chat
    //     (ex. "TASK-16" vs "task-016") ii lasa pe agenti sa improvizeze pe alt task.
    if (!force) {
      if (!BACKLOG_IS_FILE) {
        const f = await taskFilePath(taskId);
        if (!f) throw new Error(`Task-ul "${taskId}" nu exista in ${BACKLOG_TARGET}. Verifica ID-ul exact din numele fisierului (ex. "task-016", nu "TASK-16").`);
      } else {
        const content = await fs.readFile(BACKLOG_ABS, "utf8").catch(() => "");
        if (!content.toLowerCase().includes(String(taskId).toLowerCase()))
          throw new Error(`Task-ul "${taskId}" nu apare in ${BACKLOG_TARGET}. Verifica ID-ul.`);
      }
    }

    // 0b) working tree curat peste tot: modificarile orfane dintr-un run esuat ar fi carate
    //     in branch-ul noului task si commit-uite de /done in PR-ul gresit.
    if (!force) {
      for (const r of REPOS) {
        const status = await git(r, ["status", "--porcelain"]);
        if (status.trim()) throw new Error(
          `Repo "${r.name}" are modificari necommise — commit/stash inainte de un task nou (sau {"force":true}):\n${status.trim().slice(0, 800)}`);
      }
    }

    // 1) slug din titlul task-ului, citit direct din backlog (fara agent: instant si fiabil)
    const slug = await slugFromTask(taskId);
    const branchName = `ticket/${slugifyBranch(taskId)}${slug ? `-${slug}` : ""}`;
    console.log(`  ~ BRANCH slug derivat din task: "${slug || "(negasit, folosesc doar id-ul)"}"`);

    // 2) runner-ul: git determinist in TOATE repo-urile (acelasi nume, din branch-ul principal corect)
    const branches = {};
    for (const r of REPOS) branches[r.name] = await ensureBranch(r, branchName);

    const names = Object.values(branches);
    const consistent = names.every(b => b === branchName);
    S(taskId).branch = branchName;
    console.log(`  ~ BRANCH: ${branchName} | per repo: ${JSON.stringify(branches)} | consistent=${consistent}`);
    res.json({ branch: branchName, branches, consistent });
  } catch (e) { next(e); }
});

// /plan — Claude, read-only, peste toate repo-urile proiectului
app.post("/plan", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const plan = await claudeRead(
      `Ultrathink. ${repoContext}\n` +
      `Citeste ${await taskRef(taskId)} si codul relevant din ${MULTI ? "repo-uri" : "repo"}. ` +
      `Fa un plan de implementare detaliat, pas cu pas` +
      (MULTI ? `, precizand clar ce se schimba in fiecare repo atins (${repoNames})` : ``) +
      `. NU modifica niciun fisier.`
    );
    S(taskId).plan = plan;
    summarize("PLAN (Claude)", plan);                                    // rezumat scurt pentru scanare rapida
    await logFull("PLAN", taskId, plan, `plan-${slugifyBranch(taskId)}`); // planul INTEGRAL: consola + runner-logs/plan-<task>.txt
    res.json({ plan });
  } catch (e) { next(e); }
});

// /implement — Claude, scrie unde e nevoie
app.post("/implement", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const plan = req.body.plan || S(taskId).plan;
    if (!plan) throw new Error(`Nu exista plan pentru task-ul "${taskId}" - ruleaza intai /plan`);
    const summary = await claudeWrite(
      `Ultrathink. ${repoContext}\n` +
      `Pe STDIN primesti un plan de implementare. Implementeaza-l exact, fara sa iesi din scope si FARA commit.`,
      `===== PLAN DE IMPLEMENTAT =====\n${plan}\n===== SFARSIT PLAN =====`
    );
    const { diff, changed } = await combinedDiff();
    S(taskId).diff = diff;
    summarize("IMPLEMENT (Claude)", summary);
    console.log(`  ~ IMPLEMENT a atins: ${changed.length ? changed.join(", ") : "(niciun fisier modificat?!)"}`);
    res.json({ summary, diff, changedRepos: changed });
  } catch (e) { next(e); }
});

// /review — Codex, read-only, pe diff-ul combinat
app.post("/review", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const diff = req.body.diff || S(taskId).diff;
    if (!diff) throw new Error(`Nu exista diff pentru task-ul "${taskId}" - ruleaza intai /implement`);
    const raw = await codexReview(
      `Esti reviewer senior. ${repoContext}\n` +
      `Pe STDIN primesti un diff${MULTI ? " (sectiuni separate per repo)" : ""}. Revizuieste-l fata de criteriile de acceptare ale ` +
      `task-ului, citind ${await taskRef(taskId)}.` +
      (MULTI ? ` Verifica si coerenta intre repo-uri (contracte API, modele de date).` : ``) + `\n` +
      `Raspunde DOAR JSON: {"issues":[{"severity":"blocker|major|nit","repo":"${repoNames}","file":"...","note":"..."}]}`,
      `===== DIFF DE REVIZUIT =====\n${diff}\n===== SFARSIT DIFF =====`
    );
    const parsed = extractJson(raw) || { issues: [] };
    parsed.blockers = (parsed.issues || []).filter(i => i.severity === "blocker").length;
    S(taskId).review = parsed;
    const bySev = (parsed.issues || []).reduce((a, i) => (a[i.severity] = (a[i.severity] || 0) + 1, a), {});
    console.log(`  ~ REVIEW (Codex): ${(parsed.issues || []).length} probleme — ${JSON.stringify(bySev)}`);
    res.json(parsed);
  } catch (e) { next(e); }
});

// /fix — Claude, scrie
app.post("/fix", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const review = req.body.review || S(taskId).review;
    if (!review) throw new Error(`Nu exista review pentru task-ul "${taskId}" - ruleaza intai /review`);
    const summary = await claudeWrite(
      `Ultrathink. ${repoContext}\n` +
      `Pe STDIN primesti un review in JSON. Rezolva problemele de tip blocker si major${MULTI ? ` (campul "repo" iti spune unde)` : ``}. ` +
      `Pe cele de tip nit le poti amana doar cu justificare. FARA commit.`,
      `===== REVIEW DE REZOLVAT =====\n${JSON.stringify(review, null, 2)}\n===== SFARSIT REVIEW =====`
    );
    const { diff, changed } = await combinedDiff();
    S(taskId).diff = diff;
    summarize("FIX (Claude)", summary);
    res.json({ summary, diff, changedRepos: changed });
  } catch (e) { next(e); }
});

// /verify — accentul pe criteriile din backlog; testele doar daca exista si sunt relevante
app.post("/verify", async (req, res, next) => {
  try {
    const { taskId } = req.body;

    // testele ruleaza DOAR in repo-urile chiar atinse de acest task (si care au comanda de test)
    const { changed } = await combinedDiff();
    const tests = {};
    for (const r of REPOS) {
      const wasChanged = changed.includes(r.name); // r.name, nu basename (folderele pot avea acelasi basename)
      if (!r.testCmd || !wasChanged) {
        tests[r.name] = { status: !r.testCmd ? "fara comanda de test" : "neatins de acest task", relevant: false };
        continue;
      }
      try {
        const out = await shell(r.testCmd, r.dir);
        // "no specs found" = proiectul n-are teste pentru zona asta -> neutru, nu esec
        const noSpecs = /no specs found|0 of 0|executed 0 of 0/i.test(out);
        tests[r.name] = noSpecs
          ? { status: "fara teste relevante (no specs)", pass: null, relevant: false, tail: out.slice(-600) }
          : { status: "rulat", pass: true, relevant: true, tail: out.slice(-800) };
      } catch (e) {
        const tail = ((e.stdout || "") + (e.stderr || "")).slice(-1500);
        const noSpecs = /no specs found|0 of 0|executed 0 of 0/i.test(tail);
        tests[r.name] = noSpecs
          ? { status: "fara teste relevante (no specs)", pass: null, relevant: false, tail }
          : { status: "rulat", pass: false, relevant: true, tail };
      }
    }

    // testele relevante care chiar au picat (ignoram cele neutre/no-specs)
    const failedRelevant = Object.entries(tests)
      .filter(([, t]) => t.relevant && t.pass === false)
      .map(([name]) => name);

    const raw = await codexVerify(
      `${repoContext}\n` +
      `Esti verificator riguros. Sarcina ta PRINCIPALA: citeste ${await taskRef(taskId)} si stabileste, ` +
      `criteriu cu criteriu, daca fiecare criteriu de acceptare si tot ce e specificat in task a fost INTR-ADEVAR implementat in cod. ` +
      `Inspecteaza codul real din ${MULTI ? "repo-uri" : "repo"}, nu te baza pe presupuneri. ` +
      `Testele automate sunt doar un semnal secundar (multe zone pot sa nu aiba teste, ceea ce e acceptabil): ` +
      `teste care au picat efectiv: ${failedRelevant.length ? failedRelevant.join(", ") : "niciunul"}. ` +
      `Un task e indeplinit daca toate criteriile din backlog sunt acoperite de implementare, chiar daca nu exista teste. ` +
      `NU modifica fisiere. ` +
      `IMPORTANT: raspunde cu UN SINGUR obiect JSON valid si NIMIC altceva — fara text inainte sau dupa, fara explicatii, fara blocuri \`\`\`. ` +
      `Foloseste EXACT aceasta structura, inlocuind valorile cu ale tale (allCriteriaMet trebuie sa fie true sau false, nu alt text): ` +
      `{"allCriteriaMet": false, "missing": ["criteriul #2 nu e acoperit pentru ca..."], "notes": "observatii scurte"}`
    );
    summarize("VERIFY raw (Codex)", raw);                                           // rezumat scurt al raspunsului brut
    await logFull("VERIFY-RAW", taskId, raw, `verify-raw-${slugifyBranch(taskId)}`); // raspunsul BRUT al verificatorului: consola + runner-logs/verify-raw-<task>.txt
    const v = extractJson(raw) || { allCriteriaMet: false, missing: ["raspuns ne-parsabil de la verificator"] };
    // un test relevant picat blocheaza oricum trecerea, indiferent de verdictul pe criterii
    if (failedRelevant.length) {
      v.allCriteriaMet = false;
      v.missing = [...(v.missing || []), `teste picate in: ${failedRelevant.join(", ")}`];
    }
    S(taskId).verify = {
      ...v,
      failedTests: failedRelevant,
      testsRun: failedRelevant.length > 0 || Object.values(tests).some(t => t.relevant),
    };
    console.log(`  ~ VERIFY (Codex): allCriteriaMet=${v.allCriteriaMet}` +
      (v.missing?.length ? ` | lipsesc: ${v.missing.join("; ").slice(0, 400)}` : "") +
      (v.notes ? ` | note: ${String(v.notes).slice(0, 200)}` : ""));
    res.json({ ...v, tests });
  } catch (e) { next(e); }
});

// /done — Codex (danger-full-access): backlog -> Done; commit + push + PR DOAR in repo-urile cu modificari
app.post("/done", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const branch = req.body.branch || S(taskId).branch || "branch-ul curent";
    // detectam intai unde sunt modificari (inclusiv fisiere noi);
    // repo-ul backlog-ului e inclus MEREU, fiindca mutarea task-ului in Done modifica fisiere din el
    const dirty = [];
    for (const r of REPOS) {
      const status = await git(r, ["status", "--porcelain"]);
      if (status) dirty.push(r.name); // r.name, nu basename (folderele pot avea acelasi basename)
    }
    if (BACKLOG_REPO && !dirty.includes(BACKLOG_REPO.name)) dirty.push(BACKLOG_REPO.name);
    // baza PR-ului per repo (main sau master), ca sa nu presupunem gresit
    const bases = {};
    for (const r of REPOS) bases[r.name] = await defaultBranch(r);
    const basesText = Object.entries(bases).map(([d, b]) => `${d}->${b}`).join(", ");
    const summary = await codexDone(
      `${repoContext}\n` +
      `${backlogDoneInstruction(taskId)}\n` +
      `2) Repo-urile cu modificari sunt: ${dirty.join(", ") || "niciunul"}. ` +
      `In FIECARE dintre ele: fa commit la toate modificarile pe branch-ul curent (${branch}), apoi push pe origin.\n` +
      `3) Tot in fiecare dintre ele, deschide un Pull Request din ${branch} catre branch-ul principal al acelui repo ` +
      `(bazele per repo: ${basesText}) folosind gh CLI, cu titlu si descriere care rezuma modificarile pentru "${taskId}".\n` +
      `La final tipareste URL-urile PR-urilor create.`
    );
    summarize("DONE (Codex) — commit/push/PR", summary);
    console.log(`  ~ DONE: PR-uri in ${dirty.join(", ")}`);
    res.json({ summary, prRepos: dirty });
  } catch (e) { next(e); }
});

// /flag-incomplete — Codex (workspace-write): scrie in task de ce NU a trecut; NU muta in Done
app.post("/flag-incomplete", async (req, res, next) => {
  try {
    const { taskId } = req.body;
    const v = S(taskId).verify || {};
    const missing = req.body.missing || v.missing || [];
    const notes = v.notes || "";
    const failedTests = v.failedTests || [];

    const verdict =
      `Criterii neindeplinite:\n` +
      (missing.length ? missing.map((m, i) => `  ${i + 1}. ${m}`).join("\n") : "  (nespecificate)") +
      (failedTests.length ? `\nTeste picate in: ${failedTests.join(", ")}` : "") +
      (notes ? `\nObservatiile verificatorului: ${notes}` : "");

    const summary = await codexFlag(
      `${repoContext}\n` +
      `Task-ul "${taskId}" NU a trecut verificarea. ${backlogIncompleteInstruction(taskId)} ` +
      `Pe STDIN primesti verdictul verificatorului. La FINALUL descrierii task-ului din backlog, adauga o sectiune ` +
      `clara intitulata "## Verificare esuata (data curenta)" in care explici, cu amanunte si in cuvintele tale, ` +
      `DE CE nu au fost considerate indeplinite criteriile: ce s-a implementat, ce lipseste concret, ` +
      `ce anume trebuie revizuit, si la ce fisiere/zone sa se uite cineva care reia task-ul. ` +
      `Fii specific, ca eu sa pot citi direct in task ce a mers prost, fara sa rulez nimic. ` +
      `Lasa task-ul in sectiunea curenta (NU il muta in Done). Nu face commit.`,
      `===== VERDICT VERIFICARE =====\n${verdict}\n===== SFARSIT VERDICT =====`
    );
    summarize("FLAG-INCOMPLETE (Codex) — scris in task", summary);
    res.json({ summary, writtenToBacklog: true, missing, notes });
  } catch (e) { next(e); }
});

app.use((err, _req, res, _next) => res.status(500).json({ error: String(err.message || err) }));
app.listen(PORT, "127.0.0.1", () => {
  console.log(`agent-runner pe http://localhost:${PORT}`);
  console.log(`  config: ${CONFIG_PATH}`);
  console.log(`  ROOT:   ${ROOT}`);
  for (const r of REPOS)
    console.log(`  repo ${r.name}: ${r.dir}  (branch principal: ${r.defaultBranch || "auto"}${r.testCmd ? `; teste: ${r.testCmd}` : "; fara teste"})`);
  console.log(`  backlog: ${BACKLOG}${BACKLOG_REPO ? `  (in repo-ul ${BACKLOG_REPO.name})` : ""}`);
  console.log(`  modele: claude=${CLAUDE_MODEL} | codex=${CODEX_MODEL} (${CODEX_REASONING_EFFORT})`);
});
