import { checkDistress, stepOutMessage } from "./safety.js";
import { DAYS, pickDay } from "./days.js";
import { createDemoEngine } from "./demo.js";
import { withFallback } from "./fallback.js";
import { createCloudflareEngine, outOfAllowance, speak } from "./cloudflare.js";

const DAY = 24 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function chooseEngine(env) {
  if (env.MARGARET_MODE === "demo") return createDemoEngine();
  if (env.ANTHROPIC_API_KEY) return (await import("./claude.js")).createClaudeEngine(env.ANTHROPIC_API_KEY);
  return withFallback(createCloudflareEngine(env), outOfAllowance);
}

const today = () => new Date().toISOString().slice(0, 10);
const voiceLimit = (env) => (env.AI && env.VOICE !== "browser" ? Number(env.VOICE_DAILY_CHARS) || 4800 : 0);

/** Is there enough of today's voice allowance left for most of a conversation? */
async function voiceAvailable(env) {
  const limit = voiceLimit(env);
  if (!limit) return false;
  const used = (await env.DB.prepare("SELECT chars FROM usage WHERE day = ?").bind(today()).first())?.chars ?? 0;
  return limit - used >= Math.min(800, limit / 2);
}

async function spendVoice(env, chars) {
  const spent = await env.DB.prepare(
    "INSERT INTO usage (day, chars) SELECT ?1, ?2 WHERE ?2 <= ?3 ON CONFLICT (day) DO UPDATE SET chars = chars + ?2 WHERE chars + ?2 <= ?3 RETURNING chars",
  )
    .bind(today(), chars, voiceLimit(env))
    .first();
  if (!spent) throw new HttpError(503, "Today's cloud voice allowance is used up.");
}

const digest = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

async function requireCode(expected, given, who) {
  // Stay shut rather than open if the code was never set.
  if (!expected) throw new HttpError(503, `The ${who} code hasn't been set up yet.`);
  const [a, b] = await Promise.all([digest(expected), digest(given ?? "")]);
  if (a.reduce((diff, v, i) => diff | (v ^ b[i]), 0)) throw new HttpError(401, `That ${who} code isn't right.`);
}

const row = (r) => ({ ...r, state: JSON.parse(r.state), log: JSON.parse(r.log) });

async function load(env, id) {
  const r = await env.DB.prepare("SELECT * FROM conversations WHERE id = ?").bind(String(id)).first();
  if (!r) throw new HttpError(404, "This session has ended. Please start again.");
  return row(r);
}

/** Runs work while holding the conversation, so two replies can't be made at once. */
async function hold(env, id, work) {
  const now = Date.now();
  const got = await env.DB.prepare("UPDATE conversations SET busy_until = ? WHERE id = ? AND busy_until < ? RETURNING *")
    .bind(now + 60_000, String(id), now)
    .first();
  if (!got) {
    await load(env, id);
    throw new HttpError(409, "Margaret is still thinking.");
  }
  try {
    return await work(row(got));
  } finally {
    await env.DB.prepare("UPDATE conversations SET busy_until = 0 WHERE id = ?").bind(String(id)).run();
  }
}

async function pause(env, id, level) {
  // A "danger" stop is never downgraded.
  await env.DB.prepare("UPDATE conversations SET paused = CASE WHEN paused = 'danger' THEN paused ELSE ? END WHERE id = ?")
    .bind(level, String(id))
    .run();
  return { type: "step_out", level, canResume: level !== "danger", text: stepOutMessage(level, env.TRAINER_CONTACT || "your trainer") };
}

const student = {
  async start(env, { save, seen }) {
    const engine = await chooseEngine(env);
    const id = crypto.randomUUID();
    const day = pickDay(seen);
    await env.DB.prepare("INSERT INTO conversations (id, started, save, mode, state, log) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, new Date().toISOString(), save === true ? 1 : 0, engine.name, JSON.stringify(engine.newState(day)), JSON.stringify([{ speaker: "margaret", text: day.opening }]))
      .run();
    return { session: id, mode: engine.name, day: day.id, text: day.opening, mood: day.mood, cloudVoice: await voiceAvailable(env) };
  },

  async say(env, { session, text }) {
    if (typeof text !== "string" || !text.trim()) throw new HttpError(400, "Nothing was said.");
    if (text.length > 2000) throw new HttpError(413, "That message is too long.");
    text = text.trim();

    // Before anything else, and without waiting for a reply in progress.
    const level = checkDistress(text);
    if (level !== "none") {
      await load(env, session);
      return pause(env, session, level);
    }
    return hold(env, session, async (c) => {
      if (c.paused) throw new HttpError(409, "The role-play is paused.");
      const engine = await chooseEngine(env);
      const turn = await engine.reply(c.state, text, { resumed: !!c.resumed, log: c.log });
      // Distressed words are never written to the database.
      if (turn.student_wellbeing !== "none") return pause(env, session, turn.student_wellbeing);
      c.log.push({ speaker: "student", text, approach: turn.approach });
      c.log.push({ speaker: "margaret", text: turn.reply, mood: turn.mood, shower: turn.shower });
      await env.DB.prepare("UPDATE conversations SET state = ?, log = ?, resumed = 0 WHERE id = ?")
        .bind(JSON.stringify(c.state), JSON.stringify(c.log), c.id)
        .run();
      return { type: "margaret", text: turn.reply, mood: turn.mood, scripted: !!turn.scripted };
    });
  },

  async pause(env, { session }) {
    return pause(env, session, "distress");
  },

  async resume(env, { session }) {
    const c = await load(env, session);
    if (c.paused === "danger") throw new HttpError(409, "Please speak to your trainer before continuing.");
    await env.DB.prepare("UPDATE conversations SET paused = NULL, resumed = 1 WHERE id = ?").bind(c.id).run();
    return { ok: true };
  },

  async finish(env, { session }) {
    return hold(env, session, async (c) => {
      const discard = () => env.DB.prepare("DELETE FROM conversations WHERE id = ?").bind(c.id).run();
      const said = c.log.filter((l) => l.speaker === "student");
      if (!said.length) {
        await discard();
        return { empty: true };
      }
      const feedback = await (await chooseEngine(env)).feedback(c.log);
      // Show only quotes the student really said.
      const spoken = said.map((l) => l.text.toLowerCase());
      for (const area of ["communication", "consent", "dignity"]) {
        const quote = feedback[area].quote.replace(/^["“]|["”]$/g, "").trim();
        feedback[area].quote = quote && spoken.some((x) => x.includes(quote.toLowerCase())) ? quote : "";
      }
      if (c.save) {
        await env.DB.prepare("UPDATE conversations SET feedback = ? WHERE id = ?").bind(JSON.stringify(feedback), c.id).run();
      } else await discard();
      return { feedback, saved: !!c.save };
    });
  },

  async speak(env, { text, who }) {
    // The page then uses the browser's own voice, which is free.
    if (!voiceLimit(env)) throw new HttpError(503, "The voice isn't available here.");
    if (typeof text !== "string" || !text.trim() || text.length > 600) throw new HttpError(400, "Nothing to say.");
    const trainer = env.TRAINER_CONTACT || "your trainer";
    const fixed = [...DAYS.map((d) => d.opening), stepOutMessage("danger", trainer)].some((line) => line.includes(text));
    const key = `${who === "trainer" ? "trainer" : "margaret"}:${text}`;
    let data;
    if (fixed) data = (await env.DB.prepare("SELECT data FROM audio WHERE key = ?").bind(key).first())?.data;
    if (!data) {
      await spendVoice(env, text.length);
      data = await speak(env, text, who);
      if (fixed) await env.DB.prepare("INSERT OR REPLACE INTO audio (key, data) VALUES (?, ?)").bind(key, data).run();
    }
    return new Response(new Uint8Array(data), { headers: { "content-type": "audio/mpeg", "cache-control": "no-store" } });
  },
};

const trainer = {
  async list(env) {
    const { results } = await env.DB.prepare("SELECT id, started, log FROM conversations WHERE save = 1 ORDER BY started DESC LIMIT 200").all();
    return {
      conversations: results
        .map((r) => ({ id: r.id, started: r.started, said: JSON.parse(r.log).filter((l) => l.speaker === "student") }))
        .filter((r) => r.said.length)
        .map(({ said, ...r }) => ({ ...r, turns: said.length, preview: said[0].text.slice(0, 90) })),
    };
  },
  async read(env, { id }) {
    const r = await env.DB.prepare("SELECT id, started, log, feedback FROM conversations WHERE id = ? AND save = 1").bind(String(id)).first();
    if (!r) throw new HttpError(404, "That conversation couldn't be found.");
    return { ...r, log: JSON.parse(r.log), feedback: JSON.parse(r.feedback ?? "null") };
  },
  async remove(env, { id }) {
    await env.DB.prepare("DELETE FROM conversations WHERE id = ?").bind(String(id)).run();
    return { ok: true };
  },
};

async function readJson(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new HttpError(415, "Expected JSON.");
  const body = await request.text();
  if (body.length > 10_000) throw new HttpError(413, "That message is too long.");
  try {
    return JSON.parse(body) ?? {};
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

export default {
  async fetch(request, env) {
    const reply = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
    try {
      const action = new URL(request.url).pathname.match(/^\/api\/(\w+)$/)?.[1];
      if (!action) return env.ASSETS.fetch(request);
      const forTrainer = Object.hasOwn(trainer, action);
      if (request.method !== "POST" || !(forTrainer || Object.hasOwn(student, action))) throw new HttpError(404, "Not found.");
      if (env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" })).success) {
        throw new HttpError(429, "Too many requests. Wait a minute and try again.");
      }
      const code = decodeURIComponent(request.headers.get("x-code") ?? "");
      await (forTrainer ? requireCode(env.TRAINER_CODE, code, "trainer") : requireCode(env.CLASS_CODE, code, "class"));
      const result = await (forTrainer ? trainer : student)[action](env, await readJson(request));
      return result instanceof Response ? result : reply(200, result);
    } catch (err) {
      if (err instanceof HttpError) return reply(err.status, { error: err.message });
      console.error(err.name, err.message.slice(0, 200));
      if (outOfAllowance(err)) return reply(503, { error: "Margaret has used up today's free allowance. It resets at midnight UTC." });
      return reply(502, { error: "Margaret couldn't answer just then. Please try again." });
    }
  },

  // Nightly: saved conversations expire, and abandoned unsaved ones go after a day.
  async scheduled(_, env) {
    const before = (days) => new Date(Date.now() - days * DAY).toISOString();
    await env.DB.prepare("DELETE FROM conversations WHERE started < ? OR (save = 0 AND started < ?)")
      .bind(before(Number(env.KEEP_DAYS) || 30), before(1))
      .run();
    await env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(before(7).slice(0, 10)).run();
  },
};
