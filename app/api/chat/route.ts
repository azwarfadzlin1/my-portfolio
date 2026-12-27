import crypto from "node:crypto";
import { missingAnswer, buildMessages, recentConversation, retrieveLocalEvidence, planMessages, parsePlan, resolveIntent, scopeReply, replyLanguage, languageAcknowledgement } from "@/lib/companionConversation";
import { profileAnchorIndex, searchableNotes, projectSources } from "@/lib/rag";

// --- Security & Quota Thresholds ---
const COOLDOWN_MS = 2_500; // Min 2.5s between messages per IP
const MINUTE_WINDOW_MS = 60_000;
const HOUR_WINDOW_MS = 3_600_000;
const MAX_REQ_PER_MINUTE = 8;
const MAX_REQ_PER_HOUR = 25;
const MAX_HANDSHAKES_PER_MINUTE = 20;
const MAX_DAILY_LLM_CALLS = 400;
const TOKEN_TTL_MS = 2 * 3_600_000; // 2h session token
const MAX_TRACKED_IPS = 500;
const MAX_BODY_BYTES = 32_768;
const MAX_QUERY_CHARS = 1600;
const QUOTA_COOKIE_NAME = "azwar_ai_q";

const ipMessageHits = new Map<string, number[]>();
const ipHandshakeHits = new Map<string, number[]>();

let dailyBudgetDay = "";
let dailyLlmCount = 0;
let cloudUnavailableUntil = 0;

function getHmacSecret(): string {
  return (
    process.env.CHAT_HMAC_SECRET?.trim() ||
    process.env.CF_API_TOKEN?.trim() ||
    "azwar-portfolio-local-dev-secret"
  );
}

function hmacHex(payload: string): string {
  return crypto.createHmac("sha256", getHmacSecret()).update(payload).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "local";
}

function hashIp(ip: string): string {
  return hmacHex(`ip:${ip}`).slice(0, 20);
}

function isSameOriginAllowed(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") return false;

  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return true;
    // Allow local dev LAN origins configured in next.config.ts
    const originHost = new URL(origin).hostname;
    const reqHost = new URL(request.url).hostname;
    if (
      (reqHost === "localhost" || reqHost === "127.0.0.1") &&
      (originHost === "localhost" || originHost === "127.0.0.1" || originHost.startsWith("192.168."))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function createSessionToken(ip: string, now: number): string {
  const ipTag = hashIp(ip);
  const ts = String(now);
  const sig = hmacHex(`tok:${ipTag}:${ts}`).slice(0, 32);
  return `${ts}.${sig}`;
}

function verifySessionToken(token: string | null, ip: string, now: number): "ok" | "expired" | "invalid" {
  if (!token) return "invalid";
  const parts = token.split(".");
  if (parts.length !== 2) return "invalid";
  const [tsStr, sig] = parts;
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || ts <= 0) return "invalid";

  const expected = hmacHex(`tok:${hashIp(ip)}:${tsStr}`).slice(0, 32);
  if (!safeEqualHex(sig, expected)) return "invalid";
  if (now - ts > TOKEN_TTL_MS || ts > now + 60_000) return "expired";
  return "ok";
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

function readHourlyCookieCount(request: Request, hourBucket: number): number {
  const cookies = parseCookies(request.headers.get("cookie"));
  const raw = cookies[QUOTA_COOKIE_NAME];
  if (!raw) return 0;
  const parts = raw.split(".");
  if (parts.length !== 3) return 0;
  const [bStr, cStr, sig] = parts;
  const b = Number(bStr);
  const c = Number(cStr);
  if (!Number.isInteger(b) || !Number.isInteger(c) || c < 0) return 0;
  const expected = hmacHex(`q:${bStr}:${cStr}`).slice(0, 28);
  if (!safeEqualHex(sig, expected)) return 0;
  return b === hourBucket ? c : 0;
}

function buildHourlyCookieHeader(hourBucket: number, count: number, isSecure: boolean): string {
  const bStr = String(hourBucket);
  const cStr = String(count);
  const sig = hmacHex(`q:${bStr}:${cStr}`).slice(0, 28);
  const flags = [
    `${QUOTA_COOKIE_NAME}=${bStr}.${cStr}.${sig}`,
    "Path=/api/chat",
    "Max-Age=3600",
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (isSecure) flags.push("Secure");
  return flags.join("; ");
}

function checkRateTiers(
  ip: string,
  now: number,
  cookieHourCount: number,
): { limited: false } | { limited: true; retryAfter: number; message: string } {
  if (ipMessageHits.size > MAX_TRACKED_IPS && !ipMessageHits.has(ip)) {
    ipMessageHits.clear();
  }

  const hourCutoff = now - HOUR_WINDOW_MS;
  const history = (ipMessageHits.get(ip) ?? []).filter((ts) => ts > hourCutoff);

  const lastHit = history.at(-1);
  if (lastHit && now - lastHit < COOLDOWN_MS) {
    return {
      limited: true,
      retryAfter: 3,
      message: "Please wait a couple of seconds between messages.",
    };
  }

  const minCutoff = now - MINUTE_WINDOW_MS;
  const lastMinuteCount = history.filter((ts) => ts > minCutoff).length;
  if (lastMinuteCount >= MAX_REQ_PER_MINUTE) {
    return {
      limited: true,
      retryAfter: 60,
      message: "Rate limit reached (8 messages/min). Please wait a minute.",
    };
  }

  const effectiveHourCount = Math.max(history.length, cookieHourCount);
  if (effectiveHourCount >= MAX_REQ_PER_HOUR) {
    return {
      limited: true,
      retryAfter: 900,
      message: "Hourly chat limit (25 messages) reached. Feel free to email Azwar at azwarfadzlin1@gmail.com!",
    };
  }

  history.push(now);
  ipMessageHits.set(ip, history);
  return { limited: false };
}

function checkAndConsumeDailyBudget(now: number): boolean {
  const utcDay = new Date(now).toISOString().slice(0, 10);
  if (utcDay !== dailyBudgetDay) {
    dailyBudgetDay = utcDay;
    dailyLlmCount = 0;
  }
  if (dailyLlmCount >= MAX_DAILY_LLM_CALLS) {
    return false;
  }
  dailyLlmCount += 1;
  return true;
}

function prefersOllama(request: Request) {
  return process.env.NODE_ENV === "development" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname) &&
    process.env.COMPANION_PROVIDER !== "cloudflare";
}

function ollamaModel() {
  return process.env.OLLAMA_MODEL?.trim() || "llama3:8b";
}

export async function GET(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  }

  const now = Date.now();
  const ip = getClientIp(request);
  if (ipHandshakeHits.size > MAX_TRACKED_IPS && !ipHandshakeHits.has(ip)) {
    ipHandshakeHits.clear();
  }
  const recent = (ipHandshakeHits.get(ip) ?? []).filter((ts) => ts > now - MINUTE_WINDOW_MS);
  if (recent.length >= MAX_HANDSHAKES_PER_MINUTE) {
    return Response.json(
      { error: "Too many session requests. Please wait a minute." },
      { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } },
    );
  }
  recent.push(now);
  ipHandshakeHits.set(ip, recent);

  return Response.json(
    { token: createSessionToken(ip, now), ...(prefersOllama(request) ? { configuredModel: ollamaModel() } : {}) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (!isSameOriginAllowed(request)) {
    return Response.json(
      { error: "Forbidden origin." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return Response.json({ error: "Expected application/json." }, { status: 415 });
  }

  const now = Date.now();
  const ip = getClientIp(request);

  const tokenStatus = verifySessionToken(request.headers.get("x-chat-token"), ip, now);
  if (tokenStatus === "expired") {
    return Response.json(
      { error: "Chat session expired. Refreshing session…", code: "TOKEN_EXPIRED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (tokenStatus !== "ok") {
    return Response.json(
      { error: "Invalid chat session token." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (rawText.length > MAX_BODY_BYTES) {
    return Response.json({ error: "Request payload too large." }, { status: 413 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return Response.json({ error: "Malformed JSON." }, { status: 400 });
  }

  if (!payload || typeof payload !== "object") {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  // Honeypot trap: bots filling hidden fields are rejected at 0 Neurons
  const honeypot = (payload as { website?: unknown }).website;
  if (typeof honeypot === "string" && honeypot.trim().length > 0) {
    return Response.json({ error: "Automated submission rejected." }, { status: 403 });
  }

  const rawMessage = (payload as { message?: unknown }).message;
  if (typeof rawMessage !== "string") {
    return Response.json({ error: "Message is required." }, { status: 400 });
  }

  const message = rawMessage.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, "").trim();
  if (!message || message.length > MAX_QUERY_CHARS) {
    return Response.json(
      { error: `Message must be between 1 and ${MAX_QUERY_CHARS} characters.` },
      { status: 400 },
    );
  }

  const hourBucket = Math.floor(now / HOUR_WINDOW_MS);
  const cookieCount = readHourlyCookieCount(request, hourBucket);
  const rateCheck = checkRateTiers(ip, now, cookieCount);
  if (rateCheck.limited) {
    return Response.json(
      { error: rateCheck.message },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rateCheck.retryAfter),
        },
      },
    );
  }

  const isSecure = new URL(request.url).protocol === "https:";
  const setCookieHeader = buildHourlyCookieHeader(hourBucket, cookieCount + 1, isSecure);
  const baseHeaders = {
    "Cache-Control": "no-store",
    "Set-Cookie": setCookieHeader,
  };

  const showDiagnostics = process.env.NODE_ENV === "development";
  const wantStream = Boolean((payload as { stream?: unknown }).stream);
  const encoder = new TextEncoder();

  function singleTurnSse(
    replyText: string,
    replySources: Array<{ id: string; title: string; section: string }>,
    replyMode: string, modelId: string, intent: string, evidenceIds: string[],
  ) {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: "meta", ...(showDiagnostics ? { mode: replyMode, model: modelId, intent, evidenceIds } : {}), sources: replySources })}\n\n`,
          ),
        );
        // Deliver only a complete, validated model answer.
        const words = replyText.split(/(\s+)/);
        let batch = "";
        for (let i = 0; i < words.length; i++) {
          batch += words[i];
          if (i % 4 === 3 || i === words.length - 1) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "delta", text: batch })}\n\n`),
            );
            batch = "";
          }
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
        controller.close();
      },
    });

    return new Response(body, {
      headers: {
        ...baseHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        Connection: "keep-alive",
      },
    });
  }

  const accountId = process.env.CF_ACCOUNT_ID?.trim();
  const apiToken = process.env.CF_API_TOKEN?.trim();
  const configured = process.env.CF_AI_MODEL?.trim();
  const deprecated = configured?.includes("gemma-2b");
  const loraId = deprecated ? undefined : process.env.CF_LORA_ID?.trim();
  const llama = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const legacy = deprecated ? undefined : configured;
  const model = loraId
    ? legacy || "@cf/mistral/mistral-7b-instruct-v0.2-lora"
    : process.env.CF_CHAT_MODEL?.trim() || "@cf/openai/gpt-oss-120b";

  function unavailable() {
    return Response.json(
      { error: "The AI is unavailable right now. Please try again later." },
      { status: 503, headers: baseHeaders },
    );
  }

  const history = recentConversation((payload as { history?: unknown }).history);
  const today = new Intl.DateTimeFormat("en-MY", {
    dateStyle: "long", timeZone: "Asia/Kuala_Lumpur",
  }).format(now);


  // Validate the whole answer before sending it to the visitor.
  type Completion = {
    response?: string;
    finish_reason?: string;
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  };

  async function callWorkersAi(targetModel: string, messages: { role: string; content: string }[], targetLora?: string, selecting = false): Promise<string | null> {
    if (!accountId || !apiToken || Date.now() < cloudUnavailableUntil ||
        !checkAndConsumeDailyBudget(Date.now())) return null;
    try {
      const useChatApi = targetModel.startsWith("@cf/openai/");
      const endpoint = useChatApi ? "v1/chat/completions" : "run/" + targetModel;
      const cfRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/${endpoint}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messages,
            ...(useChatApi
              ? { model: targetModel, reasoning_effort: "low", max_tokens: 1200 }
              : { max_tokens: selecting ? 160 : 512, temperature: selecting ? 0 : 0.5 }),
            ...(targetLora ? { lora: targetLora } : {}),
          }),
          signal: AbortSignal.timeout(25_000),
        },
      );
      if (!cfRes.ok) {
        if (cfRes.status === 429) {
          const body = await cfRes.json().catch(() => null);
          const daily = body?.errors?.some((error: { code: number }) => error.code === 4006);
          cloudUnavailableUntil = daily
            ? (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000
            : Date.now() + 60_000;
        }
        console.warn("Chat inference failed", targetModel, cfRes.status);
        return null;
      }
      const data = (await cfRes.json()) as Completion & { result?: Completion };
      const result = data.result ?? data;
      const text = result.response?.trim() || result.choices?.[0]?.message?.content?.trim();
      const reason = result.finish_reason ?? result.choices?.[0]?.finish_reason;
      if (!text || (reason && !["stop", "eos", "end_turn"].includes(reason))) return null;
      const plain = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "").trim();
      if (!plain || (!reason && plain.length > 1400 && !/[.!?…]["'”’)]?$/.test(plain))) return null;
      return plain;
    } catch {
      return null;
    }
  }

  // Only local development can use a model already installed on this computer.
  // Never forward credentials, download models or expose the local service in production.
  const localModel = ollamaModel();
  let localModelId = localModel;
  async function localAnswer(inputMessages: { role: string; content: string }[], planning = false): Promise<string | null> {
    if (process.env.COMPANION_PROVIDER === "cloudflare" || process.env.NODE_ENV !== "development" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)) return null;
    try {
      const response = await fetch("http://127.0.0.1:11434/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: localModel,
          ...(planning ? { format: {
            type: "object",
            properties: {
              intent: { enum: ["portfolio", "conversation", "language", "decision", "unrelated"] },
              language: { enum: ["English", "Malay", "Manglish"] },
              topic: { type: "string" }, allowLore: { type: "boolean" },
            },
            required: ["intent", "language", "topic", "allowLore"],
            additionalProperties: false,
          } } : {}),
          messages: inputMessages,
          stream: false,
          options: { num_ctx: 8192, num_predict: planning ? 150 : 384, temperature: planning ? 0 : 0.25 },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) return null;
      const data = await response.json();
      if (typeof data.model === "string") localModelId = data.model;
      return data.done && data.done_reason !== "length" ? data.message?.content?.trim() : null;
    } catch {
      return null;
    }
  }

  const backup = loraId ? llama : legacy || llama;
  const localOnly = prefersOllama(request);
  const planner = planMessages(history, message);
  let plannerId = backup;
  let cloudPlan = localOnly ? null : parsePlan(await callWorkersAi(backup, planner, undefined, true));
  if (!localOnly && !cloudPlan && model !== backup) {
    cloudPlan = parsePlan(await callWorkersAi(model, planner, undefined, true));
    plannerId = model;
  }
  const plan = cloudPlan ?? parsePlan(await localAnswer(planner, true));
  if (!plan) return unavailable();
  plan.language = replyLanguage(message, history, plan.language);

  plan.intent = resolveIntent(plan, message, profileAnchorIndex, history);

  let mode = cloudPlan ? "cloudflare-llm" : "ollama";
  let modelId = cloudPlan ? plannerId : localModelId;
  let answer: string | null;
  let evidenceIds: string[] = [];
  if (plan.intent === "unrelated") {
    answer = scopeReply(plan.language, history);
  } else if (plan.intent === "language") {
    answer = languageAcknowledgement(plan.language);
  } else {
    let notes = "";
    if (plan.intent === "portfolio") {
      const catalog = searchableNotes(Boolean(plan.allowLore));
      // The planner resolves references from history. Use history to rank follow-ups.
      notes = retrieveLocalEvidence(catalog.profile, catalog.index, history, message + " " + plan.topic);
      evidenceIds = notes.split("\n").flatMap(line => catalog.ids.get(line) ?? []);
    }
    const messages = buildMessages(notes, history, message, today, plan);
    answer = cloudPlan ? await callWorkersAi(model, messages, loraId) : null;
    if (answer) {
      mode = loraId ? "cloudflare-lora" : "cloudflare-llm";
      modelId = model;
    } else {
      if (cloudPlan && backup !== model) {
        answer = await callWorkersAi(backup, messages);
        modelId = backup;
      }
      if (!answer) {
        answer = await localAnswer(messages);
        mode = "ollama";
        modelId = localModelId;
      }
    }
    if (missingAnswer(plan.intent, answer)) {
      messages[0].content += "\nAnswer the latest request directly. If it is ambiguous, ask a specific clarifying question. An acknowledgement alone is insufficient.";
      if (mode === "ollama") {
        answer = await localAnswer(messages);
      } else {
        answer = await callWorkersAi(backup, messages);
        mode = "cloudflare-llm";
        modelId = backup;
      }
      if (missingAnswer(plan.intent, answer)) {
        answer = plan.language === "English"
          ? "I missed your question. Could you rephrase it?"
          : "Saya kurang jelas. Boleh tanya dengan cara lain?";
      }
    }
  }
  if (!answer) return unavailable();
  const sources = plan.intent === "portfolio" ? projectSources(answer).filter(source => evidenceIds.includes(source.id)) : [];
  if (wantStream) return singleTurnSse(answer, sources, mode, modelId, plan.intent, evidenceIds);
  return Response.json({ reply: answer, sources, ...(showDiagnostics ? { mode, model: modelId, intent: plan.intent, evidenceIds } : {}) }, { headers: baseHeaders });
}
