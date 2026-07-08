// import-flow.mjs — generează flow-ul Flowise al proiectului din agentflow.template.json
// (înlocuiește __PORT__ cu portul din pipeline.config.json) și, opțional, îl importă
// direct în Flowise prin API.
//
//   node import-flow.mjs            -> scrie <ROOT>/.dev-pipeline/agentflow.generated.json
//   node import-flow.mjs --import   -> în plus, creează flow-ul în Flowise (localhost:3000)
//
// Dacă importul prin API nu merge (Flowise oprit / auth), importă manual:
// Flowise -> Agentflows -> Add New -> trage fișierul generat peste canvas -> Save.

import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT || path.resolve(SCRIPT_DIR, "..");
const CONFIG_PATH = process.env.PIPELINE_CONFIG || path.join(ROOT, ".dev-pipeline", "pipeline.config.json");
const FLOWISE_URL = process.env.FLOWISE_URL || "http://localhost:3000";

const cfg = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8"));
const port = Number(process.env.PORT || cfg.port || 8787);
const flowName = cfg.flowName || `${cfg.projectName || path.basename(ROOT)} pipeline`;

const template = await fs.readFile(path.join(SCRIPT_DIR, "agentflow.template.json"), "utf8");
const flowData = template.replace(/__PORT__/g, String(port));
JSON.parse(flowData); // sanity: e tot JSON valid dupa inlocuire

const outPath = path.join(ROOT, ".dev-pipeline", "agentflow.generated.json");
await fs.writeFile(outPath, flowData, "utf8");
console.log(`Flow generat pentru "${flowName}" (port ${port}):\n  ${outPath}`);

if (process.argv.includes("--import")) {
  // Gotcha Flowise 3.1+: API-ul intern cere header-ul x-request-from: internal, altfel „Unauthorized Access".
  try {
    const res = await fetch(`${FLOWISE_URL}/api/v1/chatflows`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-request-from": "internal" },
      body: JSON.stringify({ name: flowName, flowData, type: "AGENTFLOW", deployed: false }),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
    const created = JSON.parse(body);
    console.log(`Importat in Flowise: "${created.name}" (id ${created.id})`);
    console.log(`  deschide: ${FLOWISE_URL}/v2/agentcanvas/${created.id}`);
  } catch (e) {
    console.error(`\nImportul prin API a esuat (${e.message}).`);
    console.error(`Importa manual: Flowise -> Agentflows -> Add New -> trage fisierul generat peste canvas -> Save cu numele "${flowName}".`);
    process.exitCode = 1;
  }
} else {
  console.log(`\nPentru import automat in Flowise (daca ruleaza pe ${FLOWISE_URL}):  node import-flow.mjs --import`);
  console.log(`Sau manual: Flowise -> Agentflows -> Add New -> trage fisierul generat peste canvas -> Save cu numele "${flowName}".`);
}
