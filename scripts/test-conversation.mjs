// node --test scripts/test-conversation.mjs (Node 24)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { missingAnswer, scopeReply, buildMessages, parsePlan, replyLanguage, resolveIntent, recentConversation, retrieveLocalEvidence } from "../lib/companionConversation.ts";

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

test("only valid planner decisions can reach a writer", () => {
  for (const raw of [null, "[]", "{}", '{"intent":"unrelated","language":"German","topic":""}']) {
    assert.equal(parsePlan(raw), null);
  }
  const plan = { intent: "conversation", language: "English", topic: "", allowLore: false };
  assert.deepEqual(parsePlan(JSON.stringify(plan)), plan);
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

test("language corrections and informal English override a mistaken model guess", () => {
  assert.equal(replyLanguage("why u speak in malay", [], "Manglish"), "English");
  assert.equal(replyLanguage("what is azwar hobby", [], "Malay"), "English");
  assert.equal(replyLanguage("Reply in Malay please", [], "English"), "Malay");
  assert.equal(replyLanguage("another?", pair("Please use Manglish", "Okay."), "English"), "Manglish");
  assert.equal(replyLanguage("English please", pair("Dalam bahasa Melayu", "Baik."), "Malay"), "English");
});

test("contradictory plans cannot turn an unrelated task into a portfolio fact", () => {
  const index = "Azwar likes badminton and has an internship";
  const wrong = { intent: "portfolio", language: "English", topic: "badminton" };
  assert.equal(resolveIntent(wrong, "how to calculate equeation", index, pair("his hobbies?", "badminton")), "unrelated");
  assert.equal(resolveIntent(wrong, "quadratic", index, pair("how to calculate equeation", "Which equation?")), "unrelated");
  assert.equal(resolveIntent({ ...wrong, intent: "decision" }, "What did he agree to?", index, []), "portfolio");
  assert.equal(resolveIntent({ ...wrong, intent: "decision" }, "you got that wrong", index, []), "conversation");
});

test("criticism keeps the actual incident in the dialogue without forcing a generic correction", () => {
  const history = [
    ...pair("quadratic", "Here is how to solve a quadratic using the formula."),
    ...pair("I don't want to hire Azwar", "Understood."),
  ];
  const plan = { intent: "conversation", language: "English", topic: "" };
  const [system, ...turns] = buildMessages("Unrelated biography", history, "You missed my point", "today", plan);
  const context = JSON.parse(turns.at(-1).content);
  assert.deepEqual(context.exchange, history.slice(0, 2));
  assert.equal(context.feedback, "You missed my point");
  assert.doesNotMatch(system.content, /Unrelated biography|portfolio|quadratic/i);
  assert.notEqual(scopeReply("English", []), scopeReply("English", pair("task", scopeReply("English", []))));
});

test("a decision guess must not silence a question or follow-up", () => {
  const plan = { intent: "decision", language: "English", topic: "" };
  const history = pair("Tell me about UniMove", "It tracks runs.");
  for (const message of ["Who built UniMove", "Could you explain his role", "Apa projek dia", "How does it work", "UniMove?"]) {
    assert.equal(resolveIntent(plan, message, "UniMove", history), "portfolio", message);
  }
  assert.equal(resolveIntent(plan, "I don't want to hire him", "UniMove", history), "decision");
  assert.equal(missingAnswer("portfolio", " Understood. "), true);
  assert.equal(missingAnswer("portfolio", "Faham!"), true);
  assert.equal(missingAnswer("portfolio", "Understood. He used Kotlin."), false);
  assert.equal(missingAnswer("decision", "Understood."), false);
});
