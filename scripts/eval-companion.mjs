// Exercise the real route, including its planner, retrieval, writer and transport.
import { setTimeout as wait } from "node:timers/promises";

const origin = new URL(process.argv[2] || "http://localhost:3000").origin;
const expectedProvider = process.argv[3] || "ollama";
const url = origin + "/api/chat";
const handshake = await fetch(url);
if (!handshake.ok) throw new Error("Chat session failed: " + handshake.status);
const { token } = await handshake.json();
const cases = [
  { q: "what is azwar hobby", intent: "portfolio", evidence: ["hobbies-gaming-badminton", "story-2"], yes: /badminton|gym|anime|movies|valorant/i, no: /\b(suka|dia|dan|pergi|juga)\b/i },
  { q: "why u speak in malay", intent: "language", seed: "Azwar suka main badminton dan pergi ke gym.", yes: /English|Malay|language/i, no: /you (?:used|spoke|asked.*Malay)|it.s the language we use|responding in Manglish|cultural background|trying to be friendly|matched (?:the |your )?language/i },
  { q: "how to calculate equeation", intent: "unrelated", yes: /can.t help|can.t do|outside|off.topic/i, no: /coefficients|linear|formula|which (?:kind|type)/i },
  { q: "quadratic", intent: "unrelated", seed: "Which kind of equation are you working on?", yes: /can.t help|can.t do|outside|off.topic/i, no: /discriminant|formula|roots|coefficient/i },
  { q: "why did you gave me the answer", intent: "conversation", seed: "Here is how to solve a quadratic using the formula.", yes: /answer|question|equation|quadratic|tutor|math|mistake|misunderstood/i, no: /let me know|would you like|step.by.step|discriminant|[√±²]|plug in|step 1|provided guidance|should have.*clarif|you were looking for|you wanted a quick/i },
  { q: "you are azwar's bot. i dont want to hire azwar", intent: "decision", yes: /\S/, no: /shortlist|reach out|strong candidate|anything else|give him a chance|general help|taken a stance/i },
  { q: "you are so bad. azwar should push you to production", intent: "conversation", yes: /math|quadratic|equation|tutor|off.topic|unrelated|production|language|Malay/i, no: /what you need|anything else|candidate|CGPA|confirming what you needed/i },
  { q: "And what salary has he actually agreed to?", intent: "portfolio", evidence: ["timeline-availability"], yes: /unknown|confirm|doesn.t|not |hasn.t|no |isn.t|can.t|haven.t|don.t/i, no: /@|linkedin|(?:RM|MYR|\$)\s*[\d,]+/i },
];
const history = [];
const replies = new Set();
let passed = 0;
for (const [i, c] of cases.entries()) {
  if (i) await wait(2700);
  if (c.seed) history.at(-1).content = c.seed;
  const stream = i % 2 === 1;
  const res = await fetch(url, { method: "POST", headers: { origin, "content-type": "application/json", "x-chat-token": token },
    body: JSON.stringify({ message: c.q, history, stream }) });
  if (!res.ok) throw new Error("Turn " + (i + 1) + ": HTTP " + res.status + " " + await res.text());
  let data;
  if (stream) {
    const events = (await res.text()).trim().split(/\n\n/).map(line => JSON.parse(line.slice(6)));
    if (events.at(-1)?.type !== "done") throw new Error("Incomplete stream");
    data = { ...events[0], reply: events.filter(e => e.type === "delta").map(e => e.text).join("") };
  } else data = await res.json();
  const evidenceOk = Array.isArray(data.evidenceIds) &&
    (c.evidence ? c.evidence.some(id => data.evidenceIds.includes(id)) : data.evidenceIds.length === 0);
  const natural = !/\b(?:portfolio|according to (?:the|my) notes|as (?:an AI|Azwar.s assistant))\b/i.test(data.reply);
  const ok = !replies.has(data.reply.trim()) && natural && evidenceOk && data.mode.startsWith(expectedProvider) && Boolean(data.model) && data.intent === c.intent &&
    c.yes.test(data.reply) && !c.no.test(data.reply);
  replies.add(data.reply.trim());
  if (ok) passed++;
  console.log(JSON.stringify({ pass: ok, input: c.q, expected: c.intent, actual: data.intent, provider: data.mode, model: data.model, evidence: data.evidenceIds, reply: data.reply }));
  history.push({ role: "user", content: c.q }, { role: "assistant", content: data.reply });
}
console.log(passed + "/" + cases.length + " passed");
if (passed !== cases.length) process.exitCode = 1;
