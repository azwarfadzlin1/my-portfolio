// Run against the local Next server, passing its port as the first argument.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

const origin = "http://localhost:" + Number(process.argv[2] || 3000);
const url = origin + "/api/chat";
const { token } = await (await fetch(url)).json();
const history = [];

async function ask(message, stream = true) {
  if (history.length) await wait(2700); // Respect the chat cooldown.
  const start = Date.now();
  const response = await fetch(url, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json", "x-chat-token": token },
    body: JSON.stringify({ message, history: history.slice(-32), stream }),
  });
  assert.equal(response.status, 200);
  let reply;
  if (stream) {
    const events = (await response.text()).trim().split("\n\n").map(line => JSON.parse(line.slice(6)));
    assert.match(events[0].mode, /^(?:cloudflare-|ollama$)/);
    assert.equal(events.at(-1).type, "done");
    reply = events.map(event => event.text).join("");
  } else {
    const data = await response.json();
    assert.match(data.mode, /^(?:cloudflare-|ollama$)/);
    reply = data.reply;
  }
  assert.ok(reply.trim());
  history.push({ role: "user", content: message }, { role: "assistant", content: reply });
  console.log(Date.now() - start, "ms", message.slice(-44), reply);
  return reply;
}

// Exercise behavior and constraints. Exact wording is deliberately unconstrained.
const first = await ask("Give me just one detail about Azwar away from work.");
const second = await ask("another, keep it short");
const third = await ask("others ?", false);
assert.equal(new Set([first, second, third]).size, 3);
assert.doesNotMatch([first, second, third].join(" "), /\bfiuu|experian|internship\b/i);
const correction = await ask("I'm talking about you, the bot. You keep repeating yourself.");
assert.doesNotMatch(correction, /\b(?:fiuu|experian|internship|badminton|valorant|hardware|motown|jackson|robotics)\b/i);
const comparison = await ask("For someone running in a park with no signal, which fits better, UniMove or JomEco? Explain the tradeoff.");
assert.match(comparison, /unimove/i);
assert.match(comparison, /run|gps|fitness/i);
assert.match(comparison, /confirm|unclear|unverified|check|not (?:sure|clear|documented)|don['’]t know|isn['’]t|can['’]t|doesn['’]t|unknown|no (?:info|mention)/i);
assert.doesNotMatch(comparison, /works? completely offline|can still record|full run record|^\|/im);
assert.doesNotMatch(comparison, /jomeco (?:might be|would be|is) (?:a |the )?(?:better|safer|best|right choice)/i);
const followUp = await ask("Which of those actually classifies things on the phone?");
assert.match(followUp, /jomeco/i);
const unknown = await ask("What did Azwar name his first bicycle?");
assert.doesNotMatch(unknown, /named (?:it|his first bicycle) [A-Z]/);
const malay = await ask("Dalam bahasa Melayu, ringkaskan perbualan kita dalam satu ayat.");
assert.match(malay, /\b(?:kita|dan|tentang|dengan|yang|perbualan|berbincang)\b/i);
console.log("Live conversation checks passed. Read the printed replies for quality.");
