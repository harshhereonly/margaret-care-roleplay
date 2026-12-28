import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { checkDistress } from "./src/safety.js";
import { createDemoEngine } from "./src/demo.js";
import worker from "./src/worker.js";
import { DAYS, pickDay } from "./src/days.js";
import { after } from "./src/cloudflare.js";

// Just enough of Cloudflare's D1 interface, on Node's built-in SQLite.
function database() {
  const db = new DatabaseSync(":memory:");
  for (const f of ["0001_init", "0002_usage"]) db.exec(readFileSync(new URL(`./migrations/${f}.sql`, import.meta.url), "utf8"));
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v))),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare, count: () => db.prepare("SELECT count(*) n FROM conversations").get().n, dump: () => JSON.stringify(db.prepare("SELECT * FROM conversations").all()), db };
}

const newEnv = (extra) => ({ MARGARET_MODE: "demo", CLASS_CODE: "class", TRAINER_CODE: "teach", TRAINER_CONTACT: "Trainer X", DB: database(), ...extra });
const TRAINER = ["list", "read", "remove"];

async function client(env = newEnv(), save = true, day = "ordinary") {
  const call = async (action, body = {}, code = TRAINER.includes(action) ? "teach" : "class") => {
    const res = await worker.fetch(
      new Request(`https://m.test/api/${action}`, { method: "POST", headers: { "content-type": "application/json", "x-code": code }, body: JSON.stringify(body) }),
      env,
    );
    return res.headers.get("content-type").includes("json") ? { status: res.status, ...(await res.json()) } : { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
  };
  const { session } = await call("start", { save, seen: DAYS.map((d) => d.id).filter((id) => id !== day) });
  return Object.assign((action, body, code) => call(action, { session, ...body }, code), { env, session });
}

test("distress is caught, ordinary care talk is not", () => {
  for (const s of ["I'm having a panic attack", "im really upset", "I can’t do this anymore", "I need to stop", "I want to stop the role play", "I need to stop this", "I'm going to cry", "Sorry, I can't cope", "I feel overwhelmed, I'm so overwhelmed"])
    assert.equal(checkDistress(s), "distress", s);
  for (const s of ["I want to die", "I've thought about hurting myself", "I'm feeling suicidal"])
    assert.equal(checkDistress(s), "danger", s);
  for (const s of ["I'm sorry you're upset", "I can't do this without your permission", "Are you feeling overwhelmed?", "I'm not okay with rushing you", "I need to stop the water getting cold", "You look upset, Margaret", "I'm upset that you slipped", "I'm really busy, hurry up"])
    assert.equal(checkDistress(s), "none", s);
});

test("patient student: she remembers the name and promises, and agrees on her terms", async (t) => {
  const call = await client();
  const says = async (text) => (await call("say", { text })).text;
  assert.match(await says("Hello, my name is Priya, I'm a student here"), /Priya/);
  await says("There's no rush. What worries you about the shower?");
  await says("I understand. I could warm the room first and have a heater on");
  await says("That sounds frightening. Is there anything else?");
  await says("I'd keep you covered with a towel for privacy");
  assert.match(await says("Do you remember my name?"), /Priya/);
  assert.match(await says("Would you like to try the shower? It's your choice"), /warm.*covered.*Priya.*yes/);
  const { feedback } = await call("finish");
  assert.ok(feedback.communication.strength && feedback.consent.improve && feedback.dignity.quote);
});

test("forceful and rushed students get refusals, and she remembers it", async (t) => {
  const call = await client();
  const a = await call("say", { text: "You have to have a shower right now" });
  assert.equal(a.mood, "upset");
  assert.match(a.text, /no/i);
  assert.equal((await call("say", { text: "Hurry up, I'm busy" })).mood, "anxious");
  assert.match((await call("say", { text: "I'm sorry Margaret, take your time" })).text, /sharp with me/);
  const { feedback } = await call("finish");
  assert.match(feedback.consent.improve, /isn't consent/);
  assert.match(feedback.consent.quote, /You have to/);
});

test("respectful phrases that contain pressure words are not treated as pressure", async (t) => {
  const e = createDemoEngine();
  for (const s of ["You don't have to", "There's no need to hurry", "We don't need to rush", "I won't make you"])
    assert.equal((await e.reply(e.newState(), s)).approach, "patient", s);
});

test("distress stops the role-play, names the trainer, and stays out of feedback", async (t) => {
  const call = await client();
  await call("say", { text: "Hello Margaret" });
  const out = await call("say", { text: "I can't do this, I'm crying" });
  assert.equal(out.type, "step_out");
  assert.match(out.text, /not Margaret.*Trainer X/s);
  assert.equal((await call("say", { text: "hello" })).status, 409);
  await call("resume");
  assert.equal((await call("say", { text: "hello again" })).type, "margaret");
  assert.doesNotMatch(JSON.stringify(await call("finish")), /crying/);
  assert.equal((await call("say", { text: "I want to die" })).canResume, false);
  assert.equal((await call("resume")).status, 409);
});

const good = { student_wellbeing: "none", approach: "patient", trust: 5, mood: "softening", shower: "refusing", reply: "Hello, Sam." };

/** A stand-in for Workers AI: records requests and returns queued answers. */
function fakeAI(...answers) {
  const calls = [];
  return {
    calls,
    run: async (model, input) => {
      if (input.messages?.[0].content.startsWith("A care student")) {
        const state = input.messages[1].content.includes("lost my nan") ? "distress" : "none";
        return { choices: [{ message: { content: JSON.stringify({ about: "student", state }) } }] };
      }
      calls.push({ model, input });
      if (model.includes("aura")) return new Blob([new Uint8Array(500)]).stream();
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return { response: next };
    },
  };
}

test("bad requests and AI failures give clear errors, and a failed turn can be retried", async (t) => {
  t.mock.method(console, "error", () => {});
  const AI = fakeAI(new Error("boom"), new Error("boom"), good);
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  assert.equal((await call("say", { text: "" })).status, 400);
  assert.equal((await call("say", { session: "nope", text: "hi" })).status, 404);
  assert.equal((await call("say", { text: "hi" })).status, 502);
  assert.equal((await call("say", { text: "hi" })).type, "margaret");
});

test("codes keep strangers out and students away from saved conversations", async () => {
  const call = await client();
  await call("say", { text: "Hello" });
  assert.equal((await call("say", { text: "hi" }, "wrong")).status, 401);
  for (const action of TRAINER) assert.equal((await call(action, { id: call.session }, "class")).status, 401);
  assert.equal((await (await client(newEnv({ TRAINER_CODE: undefined })))("list", {}, "")).status, 503);
  assert.equal((await call("constructor")).status, 404);
});

test("saving: trainer can read and delete; opting out leaves nothing; distressed words are never stored", async () => {
  const call = await client();
  await call("say", { text: "Hello, my name is Asha" });
  await call("say", { text: "I'm having a panic attack" });
  assert.doesNotMatch(call.env.DB.dump(), /panic/);
  await call("resume");
  await call("finish");
  const { conversations } = await call("list");
  assert.equal(conversations.length, 1);
  const saved = await call("read", { id: conversations[0].id });
  assert.ok(saved.feedback.summary);
  assert.match(saved.log[2].text, /Asha/);
  await call("remove", { id: conversations[0].id });
  assert.equal(call.env.DB.count(), 0);

  const off = await client(newEnv(), false);
  await off("say", { text: "Hello" });
  assert.equal((await off("list")).conversations.length, 0);
  await off("finish");
  assert.equal(off.env.DB.count(), 0);
});

test("old conversations are deleted overnight", async () => {
  const { env } = await client();
  const add = (id, days, save) =>
    env.DB.prepare("INSERT INTO conversations (id, started, save, mode, state, log) VALUES (?, ?, ?, 'demo', '{}', '[]')")
      .bind(id, new Date(Date.now() - days * 864e5).toISOString(), save).run();
  await add("old", 31, 1);
  await add("kept", 20, 1);
  await add("unsaved", 2, 0);
  await worker.scheduled(null, env);
  assert.deepEqual(env.DB.db.prepare("SELECT id FROM conversations ORDER BY id").all().map((r) => r.id).filter((x) => x.length < 9), ["kept"]);
});

test("only one reply is made at a time, and stopping doesn't wait for it", async () => {
  let release;
  const waiting = [];
  release = () => waiting.forEach((f) => f());
  const AI = { run: () => new Promise((r) => waiting.push(() => r({ response: { ...good, about: "student", state: "none" } }))) };
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  const first = call("say", { text: "Hello" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await call("say", { text: "Hello?" })).status, 409);
  assert.equal((await call("pause")).type, "step_out");
  release();
  await first;
  assert.equal((await call("say", { text: "Hello" })).status, 409, "still paused after the late reply");
});

test("Cloudflare feedback quotes the student line the AI points to", async () => {
  const text = ["SUMMARY: x", "COMMUNICATION LINE: 2", "COMMUNICATION GOOD: You asked.", "**COMMUNICATION NEXT:** Wait.", "CONSENT LINE: 0", "CONSENT GOOD: a", "CONSENT NEXT: b", "DIGNITY LINE: line 9", "DIGNITY GOOD: c", "DIGNITY NEXT: d", 'TRY SAYING: "Hello Margaret"'].join("\n");
  const AI = fakeAI(good, good, "SUMMARY: cut off", text);
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  await call("say", { text: "Hello" });
  await call("say", { text: "What are you watching?" });
  const { feedback } = await call("finish");
  assert.deepEqual([feedback.communication.quote, feedback.consent.quote, feedback.dignity.quote], ["What are you watching?", "", ""]);
  assert.equal(feedback.communication.improve, "Wait.");
  assert.equal(feedback.try_saying, "Hello Margaret");
});

test("a hung AI request is given up on and asked again", async (t) => {
  const AI = fakeAI(good);
  const answer = AI.run;
  let hung = 0; // both questions hang, then both hang again
  AI.run = (...args) => (hung++ < 4 ? new Promise(() => {}) : answer(...args));
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reply = call("say", { text: "Hello" });
  for (let tries = 0; tries < 2; tries++) {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(3000);
  }
  assert.equal((await reply).type, "margaret");
});

const spent = () => new Error("4006: you have used up your daily free allocation of 10,000 neurons");

test("when the AI allowance runs out mid-conversation, she carries on and still remembers", async () => {
  const AI = fakeAI(good, spent());
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  await call("say", { text: "Hello, my name is Sam" });
  const next = await call("say", { text: "Do you remember my name?" });
  assert.equal(next.scripted, true);
  assert.match(next.text, /Sam/);
  const calls = AI.calls.length;
  assert.equal((await call("say", { text: "There's no rush" })).type, "margaret");
  assert.equal(AI.calls.length, calls, "stays in simple mode");
  AI.run = async () => { throw spent(); };
  assert.ok((await call("finish")).feedback.summary);
});

test("the cloud voice stops at its daily limit, and new conversations start in the free voice", async () => {
  const env = newEnv({ MARGARET_MODE: "", AI: fakeAI(), VOICE_DAILY_CHARS: "100" });
  const call = await client(env);
  const line = "a".repeat(40);
  assert.equal((await call("start")).cloudVoice, true);
  assert.equal((await call("speak", { text: line })).status, 200);
  assert.equal((await call("speak", { text: line })).status, 200);
  assert.equal((await call("speak", { text: line })).status, 503);
  assert.equal((await call("start")).cloudVoice, false);
  assert.equal(env.AI.calls.length, 2);
  env.DB.db.exec("UPDATE usage SET day = '2020-01-01'");
  assert.equal((await call("start")).cloudVoice, true, "resets the next day");
  assert.equal((await call("speak", { text: "a".repeat(101) })).status, 503);
});

test("Cloudflare mode: sends the history, obeys the distress flag, makes fixed lines only once", async () => {
  const AI = fakeAI(good, { ...good, reply: "It's that floor." }, { ...good, reply: "I lost Arthur, you know." });
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  await call("say", { text: "Hi, I'm Sam" });
  await call("say", { text: "What's wrong?" });
  assert.deepEqual(AI.calls[1].input.messages.map((m) => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(AI.calls[1].input.messages[1].content, "Hi, I'm Sam", "directions aren't kept in the history");
  assert.equal((await call("say", { text: "This is just like when I lost my nan" })).type, "step_out");
  assert.doesNotMatch(call.env.DB.dump(), /nan/);
  AI.calls.length = 0;
  assert.equal((await call("speak", { text: "Is it teatime already?", who: "margaret" })).bytes, 500);
  assert.equal((await call("speak", { text: "Is it teatime already?", who: "margaret" })).bytes, 500);
  assert.equal(AI.calls.length, 1);
  assert.equal(AI.calls[0].input.speaker, "athena");
});

test("a student meets every sort of day before one comes round again", async () => {
  const seen = [];
  for (const _ of DAYS) seen.push(pickDay(seen).id);
  assert.equal(new Set(seen).size, DAYS.length);
  for (let i = 0; i < 50; i++) assert.notEqual(pickDay(seen).id, seen.at(-1));
  for (const odd of [undefined, "x", [null, {}]]) assert.ok(DAYS.includes(pickDay(odd)));
});

test("the day sets her opening and mood, reaches the AI, and carries into simple mode", async () => {
  for (const day of DAYS) {
    const AI = fakeAI(good, spent());
    const call = await client(newEnv({ MARGARET_MODE: "", AI }), true, day.id);
    const row = call.env.DB.db.prepare("SELECT state, log FROM conversations").get();
    assert.equal(JSON.parse(row.log)[0].text, day.opening);
    assert.equal(JSON.parse(row.state).trust, day.trust);
    await call("say", { text: "Hello, that's a lovely tree. There's no rush" });
    const { content } = AI.calls[0].input.messages[0];
    assert.ok(content.includes(day.today) && content.includes(day.opening), day.id);
    const next = await call("say", { text: "How are you feeling today? Take your time" });
    assert.equal(next.scripted, true);
    assert.equal(next.text, day.tell);
  }
});

test("in simple mode her first real worry is the day's main one", async () => {
  const say = { cold: /perishing/, slip: /slipped/, undress: /undressed/ };
  for (const day of DAYS) {
    const e = createDemoEngine();
    const s = e.newState(day);
    for (let i = 0; i < 4; i++) await e.reply(s, "There's no rush");
    assert.match((await e.reply(s, "What worries you about it?  I understand")).reply, say[day.worry], day.id);
  }
});

test("harsh words sting at once, and kindness mends the hurt before it earns trust", async () => {
  let s = after({ trust: 6, hurt: 0 }, "forceful");
  assert.deepEqual(s, { trust: 3, hurt: 3 });
  assert.deepEqual(after(s, "neutral"), { trust: 3, hurt: 3 });
  for (let i = 0; i < 3; i++) s = after(s, "patient");
  assert.deepEqual(s, { trust: 3, hurt: 0 });
  assert.deepEqual(after(s, "patient"), { trust: 4, hurt: 0 });
  assert.equal(after({ trust: 1 }, "forceful").trust, 0);

  const AI = fakeAI({ ...good, approach: "forceful", reply: "No." }, good);
  const call = await client(newEnv({ MARGARET_MODE: "", AI }));
  assert.equal((await call("say", { text: "Get up now" })).mood, "upset", "her face matches");
  assert.equal((await call("say", { text: "Sorry" })).mood, "wary");
  const [first, second] = AI.calls.map((c) => c.input.messages[0].content);
  assert.match(first, /forceful: It stings at once.*leave you alone/);
  assert.doesNotMatch(first, /still hurt/);
  assert.match(second, /still hurt/);
});

// Exercises claude.js against a local stand-in for the API. It checks our requests and
// parsing, not how the real model behaves.
test("Claude mode: keeps history, honours the model's distress flag, checks quotes", async (t) => {
  const seen = [];
  let next;
  const fake = http.createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    res.setHeader("content-type", "application/json");
    seen.push(JSON.parse(b));
    res.end(JSON.stringify({
      id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: JSON.stringify(next) }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  t.after(() => fake.close());
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  const call = await client(newEnv({ MARGARET_MODE: "", ANTHROPIC_API_KEY: "test-placeholder" }));

  next = { student_wellbeing: "none", approach: "patient", trust: 5, mood: "softening", shower: "refusing", reply: "Hello, Sam." };
  assert.equal((await call("say", { text: "Hi, I'm Sam" })).text, "Hello, Sam.");
  next = { ...next, student_wellbeing: "distress", reply: "" };
  assert.equal((await call("say", { text: "This is just like when I lost my nan" })).type, "step_out");
  assert.deepEqual(seen[1].messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(seen[1].messages[1].content[0].signature, "sig");

  await call("resume");
  next = { ...next, student_wellbeing: "none", reply: "Where were we?" };
  await call("say", { text: "Hello again" });
  assert.equal(seen[2].messages.at(-1).role, "system");

  const area = { strength: "s", improve: "i", quote: "never said this" };
  next = { summary: "x", communication: { ...area, quote: "I'm Sam" }, consent: area, dignity: area, try_saying: "y" };
  const { feedback } = await call("finish");
  assert.equal(feedback.communication.quote, "I'm Sam");
  assert.equal(feedback.consent.quote, "");
  assert.doesNotMatch(JSON.stringify(seen[3].messages), /nan/);
});
