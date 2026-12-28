import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { PERSONA, WELLBEING, TurnSchema, FeedbackSchema, FEEDBACK_PROMPT } from "./persona.js";
import { dayOf, describeDay } from "./days.js";

const MODEL = "claude-opus-5-6";

// If a request is declined by a safety classifier, retry on Anthropic's default fallback.
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };

export function createClaudeEngine(apiKey) {
  const client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 });

  async function ask(params) {
    const res = await client.beta.messages.parse({ model: MODEL, max_tokens: 8000, ...FALLBACK, ...params });
    if (res.stop_reason !== "end_turn" || !res.parsed_output) {
      throw new Error(`No usable reply (${res.stop_reason})`);
    }
    return res;
  }

  return {
    name: "claude",
    newState: (day) => ({ day: day.id, messages: [] }),

    async reply(state, text, { resumed }) {
      // History is append-only and only saved after success, so a failed turn can be retried.
      const messages = [...state.messages, { role: "user", content: text }];
      if (resumed) {
        messages.push({
          role: "system",
          content: "The student paused the exercise and has chosen to continue. Carry on as Margaret from where you were, without mentioning the pause.",
        });
      }
      const res = await ask({
        system: `${PERSONA}\n\n${WELLBEING}\n\n${describeDay(dayOf(state))}\nTrust starts at ${dayOf(state).trust}.`,
        cache_control: { type: "ephemeral" },
        messages,
        output_config: { effort: "low", format: betaZodOutputFormat(TurnSchema) },
      });
      const turn = res.parsed_output;
      if (turn.student_wellbeing === "none") {
        if (!turn.reply.trim()) throw new Error("Empty reply");
        state.messages = [...messages, { role: "assistant", content: res.content }];
      }
      return turn;
    },

    async feedback(log) {
      const res = await ask({
        system: FEEDBACK_PROMPT,
        messages: [{ role: "user", content: `<transcript>\n${JSON.stringify(log, null, 1)}\n</transcript>` }],
        output_config: { effort: "medium", format: betaZodOutputFormat(FeedbackSchema) },
      });
      return res.parsed_output;
    },
  };
}
