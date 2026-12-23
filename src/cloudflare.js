// Margaret's replies and voice on Cloudflare Workers AI.
import { z } from "zod";
import { PERSONA, OPENING, RoleSchema, WellbeingSchema, WELLBEING_CHECK, FeedbackSchema, FEEDBACK_PROMPT } from "./persona.js";

const DEFAULT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const SPEAKERS = { margaret: "athena", trainer: "helios" }; // both British

const TRUST_CHANGE = { patient: 1, neutral: 0, rushed: -2, forceful: -3 };

function feeling(trust) {
  if (trust <= 1) return "You want this student to leave you alone. Short, cold answers.";
  if (trust <= 3) return "You're guarded with this student and don't want the shower.";
  if (trust <= 5) return "You don't know this student well yet. Polite but wary. Small excuses about the shower.";
  if (trust <= 7) return "You're warming to this student. If they ask kindly, let one real reason slip. You're still not agreeing to a shower.";
  return "You trust this student. If they've dealt with your real worries, you may agree on your own terms, or to a wash at the basin or later.";
}

// Now and then a request hangs. Asking again is much quicker than waiting for it.
function within(seconds, promise) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("The AI took too long")), seconds * 1000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export function createCloudflareEngine(env) {
  const model = env.MODEL || DEFAULT_MODEL;

  /** Runs the model and reads its answer; tries once more if the answer is slow or can't be used. */
  async function run(input, read, seconds = 7) {
    let problem;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await within(seconds * (attempt + 1), env.AI.run(model, { chat_template_kwargs: { enable_thinking: false }, ...input }));
        return read(res.response ?? res.choices?.[0]?.message?.content);
      } catch (err) {
        problem = err;
        if (outOfAllowance(err)) break;
      }
    }
    throw problem;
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
    newState: () => ({ messages: [], trust: 4 }),

    async reply(state, text, { resumed, log }) {
      const messages = [...state.messages, { role: "user", content: text }];
      const system = [
        PERSONA,
        `You opened the conversation by saying: "${OPENING}"`,
        `# Right now\n${feeling(state.trust)} Being rushed or ordered about still upsets you, whatever you felt before.`,
        resumed && "The student paused the exercise and chose to continue. Carry on without mentioning it.",
      ];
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
        ask(RoleSchema, [{ role: "system", content: system.filter(Boolean).join("\n\n") }, ...messages], { max_tokens: 400, temperature: 0.8 }),
      ]);
      if (wellbeing === "none") {
        if (!turn.reply.trim()) throw new Error("Empty reply");
        state.messages = [...messages, { role: "assistant", content: JSON.stringify(turn) }];
        state.trust = Math.max(0, Math.min(10, state.trust + TRUST_CHANGE[turn.approach]));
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
        18,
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
