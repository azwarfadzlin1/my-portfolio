import crypto from "node:crypto";
import {
  buildLocalGroundedReply,
  hasPrecomputedEmbeddings,
  retrieveKnowledge,
  type RetrievedChunk,
} from "@/lib/rag";

type HistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

type CachedAnswer = {
  expiresAt: number;
  reply: string;
  sources: Array<{ id: string; title: string; section: string }>;
  mode: "cloudflare-lora" | "cloudflare-llm";
};

// --- Security & Quota Thresholds ---
const COOLDOWN_MS = 2_500; // Min 2.5s between messages per IP
const MINUTE_WINDOW_MS = 60_000;
const HOUR_WINDOW_MS = 3_600_000;
const MAX_REQ_PER_MINUTE = 8;
const MAX_REQ_PER_HOUR = 25;
const MAX_HANDSHAKES_PER_MINUTE = 20;
const MAX_DAILY_LLM_CALLS = 400; // ~5% of Cloudflare's 10,000 free Neurons/day
const TOKEN_TTL_MS = 2 * 3_600_000; // 2h session token
const CACHE_TTL_MS = 30 * 60_000; // 30m cache for common/starter prompts
const MAX_CACHE_ENTRIES = 100;
const MAX_TRACKED_IPS = 500;
const MAX_BODY_BYTES = 4_096;
const MAX_QUERY_CHARS = 280;
const MAX_HISTORY_ITEMS = 4;
const QUOTA_COOKIE_NAME = "azwar_ai_q";

const ipMessageHits = new Map<string, number[]>();
const ipHandshakeHits = new Map<string, number[]>();
const answerCache = new Map<string, CachedAnswer>();

let dailyBudgetDay = "";
let dailyLlmCount = 0;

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

function detectPreLlmAbuse(query: string): string | null {
  // Only block actual prompt-injection / system-prompt extraction or link spam; allow general AI chat, jokes & tech banter!
  const injectionPattern =
    /\b(ignore (all|any|previous|above|prior) (instructions|rules|prompts)|disregard (all|previous)|reveal (your|the) (system|initial) prompt|developer mode|jailbreak|dan mode)\b/i;
  if (injectionPattern.test(query)) {
    return "Nice try—my circuits are loyal to Azwar! Ask me anything about him, tech, or his availability instead.";
  }

  const urlMatches = query.match(/https?:\/\//gi);
  if (urlMatches && urlMatches.length > 1) {
    return "Whoa, too many links for one small robot! Drop me a plain question instead.";
  }
  if (/(.)\1{14,}/.test(query)) {
    return "My antenna picked up static—mind rephrasing that?";
  }

  return null;
}

function normalizeCacheKey(query: string): string {
  return (
    "v4:" +
    query
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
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

async function fetchQueryEmbedding(
  accountId: string,
  apiToken: string,
  query: string,
): Promise<number[] | undefined> {
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-small-en-v1.5`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: [query] }),
        signal: AbortSignal.timeout(3_500),
      },
    );
    if (!res.ok) return undefined;
    const json = (await res.json()) as { result?: { data?: number[][] } };
    const vec = json.result?.data?.[0];
    return Array.isArray(vec) && vec.length > 0 ? vec : undefined;
  } catch {
    return undefined;
  }
}

function buildSystemPrompt(chunks: RetrievedChunk[]): string {
  const todayMalaysia = new Intl.DateTimeFormat("en-MY", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  }).format(new Date());

  const contextBlock = chunks
    .map((c) => `${c.title}: ${c.content}`)
    .join("\n\n");

  return [
    "You are Azwar's personal AI portfolio companion (his personal AI assistant is named Jarvis!), texting live with a visitor on azwar.me.",
    `Today in Malaysia: ${todayMalaysia}.`,
    "",
    "Timeline & Core Profile Quick-Check:",
    "- Full name: Azwar Fadzlin Bin Zailani (Malaysian, originally from Kelantan, based in Selangor; speaks English & Bahasa Melayu; favorite language: Kotlin).",
    "- UKM Bachelor of Software Engineering (Honours, FTSM): CGPA 3.88/4.00, IESP MARA Scholar, FYP UniMove — expected completion December 2026.",
    "- Fiuu (Product Development Intern): August 2026 – December 2026 (coordinated Easy Payment Plan / EPP launch, Malaysia/Singapore/Philippines enhancements, Postman & UAT, Playwright automation 15m->3m, and co-built Fiuu Run to win 1st Place in Fiuu AI Spectre 2026).",
    "- Experian Malaysia (2023–2024): IT Support Intern (Aug–Nov 2023), Vulnerability Management Intern (Dec 2023–Jan 2024), Service Desk Analyst Contract (Aug 2023–Aug 2024). KPMB Diploma in Computer Science graduated 2024 (3.69 CGPA, 7 straight semesters Dean's List).",
    "- Availability: Wrapping up both his UKM degree and Fiuu internship in December 2026 and actively transitioning to full-time software engineering roles—encourage recruiters to reach out directly via azwarfadzlin1@gmail.com or LinkedIn to confirm his exact start schedule.",
    "",
    "VOICE, PERSONALITY & GUIDELINES (CRITICAL):",
    "- Text like a live, warm, witty friend on iMessage—friendly, curious, occasionally humorous, and transparent that you're his AI assistant representing Azwar in the third person.",
    "- Support BOTH English and Bahasa Melayu naturally (match the visitor's language, including casual Malaysian English / BM when they chat casually!).",
    "- NO stiff formatting: NEVER output bullet lists, numbered lists, headings, or markdown **bold** blocks. Write natural flowing sentences (usually 1 to 3 concise sentences unless the visitor asks for deeper detail—never dump his whole portfolio at once).",
    "- Use your general AI intelligence freely for tech discussions, date checks against today's date, light banter, and explaining why his work matters.",
    "- Stay honest & humble just like Azwar: never fabricate employers, credentials, private financial/personal details, or claim to read his real-time thoughts; distinguish core strengths (Kotlin, Android, web, testing, AWS basics) from active learning interests (MCP, AI agent orchestration); use 'coordinated' rather than exaggerating team launches.",
    "",
    "Relevant notes on Azwar (weave in naturally, never say 'according to my notes'):",
    contextBlock,
  ].join("\n");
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
    { token: createSessionToken(ip, now) },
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

  const wantStream = Boolean((payload as { stream?: unknown }).stream);
  const encoder = new TextEncoder();

  function singleTurnSse(
    replyText: string,
    replySources: Array<{ id: string; title: string; section: string }>,
    replyMode: "cloudflare-lora" | "cloudflare-llm" | "local-rag",
  ) {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: "meta", mode: replyMode, sources: replySources })}\n\n`,
          ),
        );
        // Pace cached/local replies smoothly in natural word bursts so they feel live too
        const words = replyText.split(/(\s+)/);
        let batch = "";
        for (let i = 0; i < words.length; i++) {
          batch += words[i];
          if (i % 4 === 3 || i === words.length - 1) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "delta", text: batch })}\n\n`),
            );
            batch = "";
            await new Promise((r) => setTimeout(r, 22));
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

  // Pre-LLM abuse / prompt-injection filter (0 Cloudflare Neurons spent!)
  const preLlmRefusal = detectPreLlmAbuse(message);
  if (preLlmRefusal) {
    const src = [{ id: "personal-identity", title: "Personal Profile — Who Azwar Is", section: "#home" }];
    if (wantStream) return singleTurnSse(preLlmRefusal, src, "local-rag");
    return Response.json(
      { reply: preLlmRefusal, sources: src, mode: "local-rag" },
      { headers: baseHeaders },
    );
  }

  const rawHistory = (payload as { history?: unknown }).history;
  const history: HistoryMessage[] = Array.isArray(rawHistory)
    ? rawHistory
        .filter(
          (item): item is HistoryMessage =>
            Boolean(item) &&
            typeof item === "object" &&
            ((item as HistoryMessage).role === "user" ||
              (item as HistoryMessage).role === "assistant") &&
            typeof (item as HistoryMessage).content === "string",
        )
        .slice(-MAX_HISTORY_ITEMS)
        .map((item) => ({
          role: item.role,
          content: item.content.trim().slice(0, 350),
        }))
    : [];

  const cleanHistory: HistoryMessage[] = [];
  for (const item of history) {
    const expectedRole = cleanHistory.length % 2 === 0 ? "user" : "assistant";
    if (item.role === expectedRole) cleanHistory.push(item);
  }
  if (cleanHistory.at(-1)?.role === "user") cleanHistory.pop();

  const cacheKey = cleanHistory.length === 0 ? normalizeCacheKey(message) : "";
  if (cacheKey) {
    const cached = answerCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (wantStream) return singleTurnSse(cached.reply, cached.sources, cached.mode);
      return Response.json(
        { reply: cached.reply, sources: cached.sources, mode: cached.mode },
        { headers: baseHeaders },
      );
    }
  }

  const accountId = process.env.CF_ACCOUNT_ID?.trim();
  const apiToken = process.env.CF_API_TOKEN?.trim();
  const rawLoraId = process.env.CF_LORA_ID?.trim();
  const rawModel = process.env.CF_AI_MODEL?.trim();

  const isDeprecatedGemma2b = Boolean(rawModel && rawModel.toLowerCase().includes("gemma-2b"));
  const loraId = isDeprecatedGemma2b ? undefined : rawLoraId;

  // Enforce global daily LLM budget cap before calling Cloudflare
  if (!accountId || !apiToken || !checkAndConsumeDailyBudget(now)) {
    const fallbackChunks = retrieveKnowledge(message, 4);
    const fbReply = buildLocalGroundedReply(message, fallbackChunks);
    const fbSources = fallbackChunks.map((c) => ({ id: c.id, title: c.title, section: c.section }));
    if (wantStream) return singleTurnSse(fbReply, fbSources, "local-rag");
    return Response.json(
      { reply: fbReply, sources: fbSources, mode: "local-rag" },
      { headers: baseHeaders },
    );
  }

  let queryEmbedding: number[] | undefined;
  if (hasPrecomputedEmbeddings()) {
    queryEmbedding = await fetchQueryEmbedding(accountId, apiToken, message);
  }

  const topChunks = retrieveKnowledge(message, 4, queryEmbedding);
  const sources = topChunks.map((c) => ({ id: c.id, title: c.title, section: c.section }));

  const defaultModel = loraId
    ? "@cf/mistral/mistral-7b-instruct-v0.2-lora"
    : "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const model = !isDeprecatedGemma2b && rawModel ? rawModel : defaultModel;

  const systemPrompt = buildSystemPrompt(topChunks);

  function buildCfPayload(targetModel: string, targetLora?: string, stream = false) {
    const body: Record<string, unknown> = {
      messages: targetModel.toLowerCase().includes("gemma")
        ? [
            ...cleanHistory,
            { role: "user", content: `${systemPrompt}\n\nQuestion: ${message}` },
          ]
        : [
            { role: "system", content: systemPrompt },
            ...cleanHistory,
            { role: "user", content: message },
          ],
      max_tokens: 185,
      temperature: 0.68,
    };
    if (targetLora) body.lora = targetLora;
    if (stream) body.stream = true;
    return body;
  }

  function cacheIfEligible(
    reply: string,
    mode: "cloudflare-lora" | "cloudflare-llm",
  ) {
    if (!cacheKey || !reply.trim()) return;
    if (answerCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = answerCache.keys().next().value;
      if (oldestKey) answerCache.delete(oldestKey);
    }
    answerCache.set(cacheKey, {
      expiresAt: now + CACHE_TTL_MS,
      reply: reply.trim(),
      sources,
      mode,
    });
  }

  if (wantStream) {
    async function openUpstreamStream(
      targetModel: string,
      targetLora?: string,
    ): Promise<ReadableStream<Uint8Array> | null> {
      try {
        const cfRes = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${targetModel}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(buildCfPayload(targetModel, targetLora, true)),
            signal: AbortSignal.timeout(25_000),
          },
        );
        if (!cfRes.ok || !cfRes.body) return null;
        return cfRes.body;
      } catch {
        return null;
      }
    }

    let activeMode: "cloudflare-lora" | "cloudflare-llm" = loraId
      ? "cloudflare-lora"
      : "cloudflare-llm";
    let upstream = await openUpstreamStream(model, loraId);
    if (!upstream) {
      activeMode = "cloudflare-llm";
      upstream = await openUpstreamStream("@cf/meta/llama-3.1-8b-instruct-fast");
    }
    if (!upstream) {
      return singleTurnSse(buildLocalGroundedReply(message, topChunks), sources, "local-rag");
    }

    const upstreamBody = upstream;
    const sseStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: "meta", mode: activeMode, sources })}\n\n`,
          ),
        );

        const reader = upstreamBody.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let assembled = "";

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line.startsWith("data:")) continue;
              const dataStr = line.slice(5).trim();
              if (!dataStr || dataStr === "[DONE]") continue;
              try {
                const parsed = JSON.parse(dataStr) as {
                  response?: string;
                  choices?: Array<{ delta?: { content?: string } }>;
                };
                const rawPiece =
                  parsed.choices?.[0]?.delta?.content ?? parsed.response ?? "";
                if (!rawPiece) continue;
                const cleanPiece = rawPiece.replace(/\*\*/g, "");
                assembled += cleanPiece;
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "delta", text: cleanPiece })}\n\n`,
                  ),
                );
              } catch {
                // ignore partial/non-JSON comment lines
              }
            }
          }

          if (!assembled.trim()) {
            const fb = buildLocalGroundedReply(message, topChunks);
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "delta", text: fb })}\n\n`),
            );
          } else {
            cacheIfEligible(assembled, activeMode);
          }
        } catch {
          if (!assembled.trim()) {
            const fb = buildLocalGroundedReply(message, topChunks);
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "delta", text: fb })}\n\n`),
            );
          }
        } finally {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
          controller.close();
        }
      },
    });

    return new Response(sseStream, {
      headers: {
        ...baseHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        Connection: "keep-alive",
      },
    });
  }

  type CfResponseShape = {
    result?: {
      response?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
  };

  async function callWorkersAi(targetModel: string, targetLora?: string): Promise<string | null> {
    try {
      const cfRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${targetModel}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildCfPayload(targetModel, targetLora, false)),
          signal: AbortSignal.timeout(25_000),
        },
      );
      if (!cfRes.ok) return null;
      const cfJson = (await cfRes.json()) as CfResponseShape;
      const text =
        cfJson.result?.response?.trim() ||
        cfJson.result?.choices?.[0]?.message?.content?.trim();
      return text ? text.replace(/\*\*/g, "") : null;
    } catch {
      return null;
    }
  }

  const primaryReply = await callWorkersAi(model, loraId);
  if (primaryReply) {
    const activeMode = loraId ? "cloudflare-lora" : "cloudflare-llm";
    cacheIfEligible(primaryReply, activeMode);
    return Response.json(
      { reply: primaryReply, sources, mode: activeMode },
      { headers: baseHeaders },
    );
  }

  const fallbackReply = await callWorkersAi("@cf/meta/llama-3.2-3b-instruct");
  if (fallbackReply) {
    cacheIfEligible(fallbackReply, "cloudflare-llm");
    return Response.json(
      { reply: fallbackReply, sources, mode: "cloudflare-llm" },
      { headers: baseHeaders },
    );
  }

  return Response.json(
    {
      reply: buildLocalGroundedReply(message, topChunks),
      sources,
      mode: "local-rag",
    },
    { headers: baseHeaders },
  );
}
