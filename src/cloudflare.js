// Margaret's replies and voice on Cloudflare Workers AI.
import { z } from "zod";
import { PERSONA, OPENING, TurnSchema, FeedbackSchema, FEEDBACK_PROMPT } from "./persona.js";

const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const SPEAKERS = { margaret: "athena", trainer: "helios" }; // both British

export function createCloudflareEngine(env) {
  async function ask(schema, messages, options) {
    let problem;
    // JSON mode isn't guaranteed to match the schema, so check it and try once more.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { response } = await env.AI.run(env.MODEL || DEFAULT_MODEL, {
          messages,
          response_format: { type: "json_schema", json_schema: z.toJSONSchema(schema) },
          ...options,
        });
        return schema.parse(typeof response === "string" ? JSON.parse(response) : response);
      } catch (err) {
        problem = err;
        if (outOfAllowance(err)) break;
      }
    }
    throw problem;
  }

  return {
    name: "cloudflare",
    newState: () => ({ messages: [] }),

    async reply(state, text, { resumed }) {
      const messages = [...state.messages, { role: "user", content: text }];
      const turn = await ask(
        TurnSchema,
        [
          { role: "system", content: `${PERSONA}\n\nYou opened the conversation by saying: "${OPENING}"${resumed ? "\n\nThe student paused the exercise and chose to continue. Carry on without mentioning it." : ""}` },
          ...messages,
        ],
        { max_tokens: 400, temperature: 0.8 },
      );
      if (turn.student_wellbeing === "none") {
        if (!turn.reply.trim()) throw new Error("Empty reply");
        state.messages = [...messages, { role: "assistant", content: JSON.stringify(turn) }];
      }
      return turn;
    },

    feedback: (log) =>
      ask(
        FeedbackSchema,
        [
          { role: "system", content: FEEDBACK_PROMPT },
          { role: "user", content: `<transcript>\n${JSON.stringify(log)}\n</transcript>` },
        ],
        { max_tokens: 900, temperature: 0.3 },
      ),
  };
}

export const outOfAllowance = (err) => /neuron|daily (free )?allocation|\b4006\b/i.test(err?.message ?? "");

/** @returns {Promise<ArrayBuffer>} MP3 audio */
export async function speak(env, text, who) {
  const audio = await env.AI.run("@cf/deepgram/aura-1", { text, speaker: SPEAKERS[who] ?? SPEAKERS.margaret, encoding: "mp3" });
  return new Response(audio).arrayBuffer();
}
