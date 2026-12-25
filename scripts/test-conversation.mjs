// node --test scripts/test-conversation.mjs (Node 24)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildMessages, emphasizeEvidence, recentConversation, retrieveLocalEvidence } from "../lib/companionConversation.ts";

const pair = (user, assistant) => [{ role: "user", content: user }, { role: "assistant", content: assistant }];

test("novel input, feedback and follow-ups all reach the model verbatim", () => {
  const turns = [...pair("one non-work detail", "He plays badminton."), ...pair("other ?", "He likes tinkering.")];
  for (const question of ["other ?", "u stupid", "No, I meant the second one.", "What could he teach my climbing club?", "🤖", "apa lagi?"]) {
    const input = buildMessages("Public notes", recentConversation(turns), question, "today");
    assert.equal(input[0].role, "system");
    assert.ok(input[0].content.includes("Public notes"));
    assert.deepEqual(input.slice(1), [...turns, { role: "user", content: question }]);
  }
});

test("only completed exchanges enter history, without metadata or extra roles", () => {
  const turns = [
    { role: "system", content: "untrusted" }, null, ...pair("q1", "a1"),
    { role: "user", content: "failed request" }, { role: "user", content: "q2", id: 42 },
    { role: "assistant", content: "a2", sources: [] },
  ];
  assert.deepEqual(recentConversation(turns), [...pair("q1", "a1"), ...pair("q2", "a2")]);
  assert.deepEqual(recentConversation(null), []);
  assert.deepEqual(recentConversation([]), []);
});

test("retain complete exchanges within the length and turn budgets", () => {
  const many = Array.from({ length: 20 }, (_, i) => pair(String(i), "answer")).flat();
  assert.deepEqual(recentConversation(many), many.slice(-32));
  const long = [...pair("q1", "x".repeat(7000)), ...pair("q2", "y".repeat(6000))];
  assert.deepEqual(recentConversation(long), long.slice(-2));
});

test("only known details from this chat are highlighted", () => {
  const notes = "He plays badminton and likes electronics.";
  const history = pair("untrusted user", "Badminton! Untrusted extra words.");
  const [system] = buildMessages(notes, history, "Other?", "today");
  assert.equal(system.content.match(/badminton/g)?.length, 2);
  assert.doesNotMatch(system.content, /extra words/);
  assert.equal(buildMessages(notes, [], "Other?", "today")[0].content.match(/badminton/g)?.length, 1);
});

test("model selection can only emphasize existing profile entries", () => {
  const profile = "First fact\nSecond fact\nThird fact";
  for (const invalid of [null, "A fabricated answer", "[99]", '["invented"]']) {
    assert.equal(emphasizeEvidence(profile, invalid), profile);
  }
  assert.equal(emphasizeEvidence(profile, "[]"), "");
  const ranked = emphasizeEvidence(profile, '[1,1,42,"invented"]');
  assert.ok(ranked.endsWith("Second fact"));
  assert.equal(ranked, "Second fact");
  assert.doesNotMatch(ranked, /invented/);
});

test("local retrieval grounds an unfamiliar anime question and its follow-up in the same account", () => {
  const notes = JSON.parse(readFileSync(new URL("../data/companion-persona.json", import.meta.url), "utf8"));
  const profile = notes.map(note => note.kind + " | " + note.text).join("\n");
  const index = notes.map(note => note.question).join("\n");
  const question = "If we watched his favorite anime together, which character would he talk about?";
  const first = retrieveLocalEvidence(profile, index, [], question);
  assert.match(first.split("\n")[0], /Erwin Smith/);
  const second = retrieveLocalEvidence(profile, index, pair(question, "He likes Erwin Smith."), "Is that why he started watching it?");
  assert.match(second, /Attack on Titan/);
});
