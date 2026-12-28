// Margaret's replies and voice on Cloudflare Workers AI.
import { z } from "zod";
import { PERSONA, RoleSchema, WellbeingSchema, WELLBEING_CHECK, FeedbackSchema, FEEDBACK_PROMPT } from "./persona.js";
import { dayOf, describeDay } from "./days.js";

const DEFAULT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const SPEAKERS = { margaret: "athena", trainer: "helios" }; // both British

const TRUST_CHANGE = { patient: 1, neutral: 0, rushed: -2, forceful: -3 };
const HURT = { rushed: 1, forceful: 3 }; // how many kind messages it takes before trust grows again

/** How she feels once a message has landed. Kindness mends the hurt before it earns trust. */
export function after({ trust, hurt = 0 }, approach) {
  if (HURT[approach]) return { trust: Math.max(0, trust + TRUST_CHANGE[approach]), hurt: Math.max(hurt, HURT[approach]) };
  if (approach === "patient" && hurt) return { trust, hurt: hurt - 1 };
  return { trust: Math.min(10, trust + TRUST_CHANGE[approach]), hurt };
}

function feeling(trust) {
  if (trust <= 1) return "You want this student to leave you alone. Short, cold answers.";
  if (trust <= 3) return "You're guarded with this student and don't want the shower.";
  if (trust <= 5) return "You don't know this student well yet. Polite but wary. Small excuses about the shower.";
  if (trust <= 7) return "You're warming to this student. If they ask kindly, tell them one true bit of today's trouble or your main worry, plainly. You're still not agreeing to a shower. A wash at the basin or trying later is worth thinking about, but don't say yes straight off: ask about it, put a condition on it, or say you'll see.";
  return "You trust this student. If they've dealt with your real worries, you may agree on your own terms, or to a wash at the basin or later.";
}

// Left alone, the model makes every reply the same tidy length, so the shape is chosen for it.
const SHAPES = [
  "Six words at most, in all.",
  "One short sentence, ten words at most.",
  "One plain sentence.",
  "Two short sentences.",
  "Answer, then ask the student something back, about them or what they said.",
  "Start to answer, then drift into one small memory from your life. Three short sentences.",
  "Lose a word or your thread part-way, and carry on as best you can.",
];

function pickShape(last, trust) {
  // Someone she doesn't trust gets no stories.
  const shapes = SHAPES.filter((s) => s !== last && (trust > 3 || !s.includes("drift")));
  return shapes[Math.floor(Math.random() * shapes.length)];
}

/** Every way the message might land is spelled out, so she reacts in this reply and not the next. */
function rightNow(state) {
  const kind = after(state, "patient");
  const hurt = state.hurt ? " You're still hurt by how they spoke to you earlier. It shows: you're cooler, and one nice sentence doesn't mend it." : "";
  return `# Right now
First judge how the student's latest message comes across. Then reply as that leaves you feeling:
- patient: ${feeling(kind.trust)}${hurt}
- neutral: ${feeling(state.trust)}${hurt}
- rushed: You're flustered or annoyed at once, whatever you felt before. ${feeling(after(state, "rushed").trust)} Under 12 words. No stories.
- forceful: It stings at once, whatever you felt before. ${feeling(after(state, "forceful").trust)} Under 10 words, and a plain no if they want something. No stories, no jokes.`;
}

/** Keeps the face in step with how she feels; left alone, the model hardly changes it. */
function moodFor({ mood, approach }, { trust, hurt }) {
  const pleasant = mood === "content" || mood === "softening";
  if (approach === "forceful" && (pleasant || mood === "wary")) return "upset";
  if (approach === "rushed" && (pleasant || mood === "wary")) return "anxious";
  if (hurt && pleasant) return "wary";
  if (!hurt && trust >= 6 && mood === "wary") return "softening";
  return mood;
}

/**
 * Roughly one request in ten never gets an answer, though most take under 3 seconds. So if one is
 * late another is sent alongside it, up to three, and the first good answer wins.
 */
const TRIES = 3;
function firstGood(attempt, seconds) {
  return new Promise((resolve, reject) => {
    let started = 0;
    let failed = 0;
    let timer;
    const stop = (settle, value) => {
      clearTimeout(timer);
      settle(value);
    };
    const go = () => {
      clearTimeout(timer);
      started++;
      timer = started < TRIES ? setTimeout(go, seconds * 1000) : setTimeout(() => reject(new Error("The AI took too long")), seconds * 2000);
      attempt().then(
        (value) => stop(resolve, value),
        (err) => {
          failed++;
          if (outOfAllowance(err) || failed === 2) stop(reject, err);
          else if (started < TRIES) go();
        },
      );
    };
    go();
  });
}

export function createCloudflareEngine(env) {
  const model = env.MODEL || DEFAULT_MODEL;

  /** Runs the model and reads its answer. */
  function run(input, read, seconds = 3) {
    return firstGood(async () => {
      const res = await env.AI.run(model, { chat_template_kwargs: { enable_thinking: false }, ...input });
      return read(res.response ?? res.choices?.[0]?.message?.content);
    }, seconds);
  }

  function ask(schema, messages, options) {
    const json = z.toJSONSchema(schema);
    // Llama models on Workers AI take the bare schema; the others follow OpenAI's shape.
    const json_schema = model.startsWith("@cf/meta/") ? json : { name: "answer", schema: json, strict: true };
    return run({ messages, response_format: { type: "json_schema", json_schema }, ...options }, (out) =>
      schema.parse(typeof out === "string" ? JSON.parse(out) : out),
    );
  }

  return {
    name: "cloudflare",
    newState: (day) => ({ day: day.id, messages: [], trust: day.trust, hurt: 0 }),

    async reply(state, text, { resumed, log }) {
      const messages = [...state.messages, { role: "user", content: text }];
      const shape = pickShape(state.shape, state.trust);
      const system = [
        PERSONA,
        describeDay(dayOf(state)),
        rightNow(state),
        resumed && "The student paused the exercise and chose to continue. Carry on without mentioning it.",
      ];
      // Goes beside the student's words, where the model heeds it, but isn't kept in the history.
      const note = `${text}\n\n(Direction for Margaret, not said by the student. Unless that was rushed or forceful, shape of this reply: ${shape})`;
      // Asked together so checking on the student adds no waiting. If either fails, there's no reply.
      const [{ state: wellbeing }, turn] = await Promise.all([
        ask(
          WellbeingSchema,
          [
            { role: "system", content: WELLBEING_CHECK },
            { role: "user", content: `Margaret: ${JSON.stringify(log.at(-1).text)}\nStudent: ${JSON.stringify(text)}` },
          ],
          { max_tokens: 60, temperature: 0 },
        ),
        ask(RoleSchema, [{ role: "system", content: system.filter(Boolean).join("\n\n") }, ...state.messages, { role: "user", content: note }], { max_tokens: 400, temperature: 0.8 }),
      ]);
      if (wellbeing === "none") {
        if (!turn.reply.trim()) throw new Error("Empty reply");
        Object.assign(state, after(state, turn.approach), { shape });
        turn.mood = moodFor(turn, state);
        state.messages = [...messages, { role: "assistant", content: JSON.stringify(turn) }];
      }
      return { ...turn, student_wellbeing: wellbeing };
    },

    feedback(log) {
      const said = log.filter((l) => l.speaker === "student").map((l) => l.text);
      let n = 0;
      const transcript = log.map((l) => (l.speaker === "student" ? `Student line ${++n}: ${l.text}` : `Margaret: ${l.text}`)).join("\n");
      return run(
        {
          messages: [
            { role: "system", content: `${FEEDBACK_PROMPT}\n\n${FEEDBACK_FORMAT}` },
            { role: "user", content: `<transcript>\n${transcript}\n</transcript>` },
          ],
          max_tokens: 600,
          temperature: 0.2,
        },
        (out) => readFeedback(out, said),
        7,
      );
    },
  };
}

// Written as plain lines: held to a JSON schema, the model rambled in one field and skimped on others.
const FEEDBACK_FORMAT = `Answer with exactly these 11 lines and nothing else. Keep each under 25 words.
SUMMARY: how it went overall
COMMUNICATION LINE: number of the student line that best shows the point, or 0
COMMUNICATION GOOD: what worked. If nothing did, say so plainly
COMMUNICATION NEXT: one specific thing to do next time
CONSENT LINE:
CONSENT GOOD:
CONSENT NEXT:
DIGNITY LINE:
DIGNITY GOOD:
DIGNITY NEXT:
TRY SAYING: words the student could say aloud to Margaret, with no quote marks and nothing added

GOOD and NEXT are full sentences that speak to the student as "you". NEXT is always something to do, even after a good conversation, and never says there is nothing.`;

export function readFeedback(out, said) {
  const get = (label) => {
    const text = String(out).match(new RegExp(`^[*\\s]*${label}[*\\s]*:[*\\s]*(.+)$`, "im"))?.[1].replace(/\*+/g, "").trim();
    if (!text) throw new Error(`Feedback is missing ${label}`);
    return text;
  };
  const area = (name) => ({
    quote: said[parseInt(get(`${name} LINE`).replace(/\D*/, ""), 10) - 1] ?? "",
    strength: get(`${name} GOOD`),
    improve: get(`${name} NEXT`),
  });
  return FeedbackSchema.parse({
    summary: get("SUMMARY"),
    communication: area("COMMUNICATION"),
    consent: area("CONSENT"),
    dignity: area("DIGNITY"),
    try_saying: get("TRY SAYING").replace(/^["“]|["”]$/g, ""),
  });
}

export const outOfAllowance = (err) => /neuron|daily (free )?allocation|\b4006\b/i.test(err?.message ?? "");

/** @returns {Promise<ArrayBuffer>} MP3 audio */
export async function speak(env, text, who) {
  const audio = await env.AI.run("@cf/deepgram/aura-1", { text, speaker: SPEAKERS[who] ?? SPEAKERS.margaret, encoding: "mp3" });
  return new Response(audio).arrayBuffer();
}
