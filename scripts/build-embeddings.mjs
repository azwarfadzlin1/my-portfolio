import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const envPath = path.join(rootDir, ".env.local");
const knowledgePath = path.join(rootDir, "data", "knowledge.json");

function loadEnvLocal() {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();

const accountId = process.env.CF_ACCOUNT_ID?.trim();
const apiToken = process.env.CF_API_TOKEN?.trim();

if (!accountId || !apiToken) {
  console.error(
    "Missing CF_ACCOUNT_ID or CF_API_TOKEN in .env.local. Add them first, then rerun `npm run rag:embed`.",
  );
  process.exit(1);
}

const chunks = JSON.parse(fs.readFileSync(knowledgePath, "utf8"));
const texts = chunks.map((c) => `${c.title}. Keywords: ${c.tags.join(", ")}. ${c.content}`);

console.log(`Computing @cf/baai/bge-small-en-v1.5 embeddings for ${texts.length} chunks...`);

const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-small-en-v1.5`,
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  },
);

if (!response.ok) {
  const errText = await response.text();
  console.error(`Cloudflare Workers AI failed (${response.status}):`, errText);
  process.exit(1);
}

const json = await response.json();
const vectors = json?.result?.data;

if (!Array.isArray(vectors) || vectors.length !== chunks.length) {
  console.error("Unexpected embedding payload shape:", json);
  process.exit(1);
}

const updated = chunks.map((chunk, idx) => ({
  ...chunk,
  embedding: vectors[idx].map((v) => Number(v.toFixed(5))),
}));

fs.writeFileSync(knowledgePath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
console.log(`Saved ${updated.length} precomputed 384-dim embeddings to data/knowledge.json`);
