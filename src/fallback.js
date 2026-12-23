// Keeps a conversation going when the AI's free allowance runs out part-way.
import { createDemoEngine } from "./demo.js";

/** Replays what was said so scripted Margaret knows the student's name, promises and tone. */
async function catchUp(log) {
  const engine = createDemoEngine();
  const state = engine.newState();
  for (const line of log) if (line.speaker === "student") await engine.reply(state, line.text);
  return state;
}

export function withFallback(engine, isSpent) {
  const demo = createDemoEngine();
  if (engine.name === "demo") return engine;
  return {
    name: engine.name,
    newState: engine.newState,
    async reply(state, text, options) {
      if (!state.scripted) {
        try {
          return await engine.reply(state, text, options);
        } catch (err) {
          if (!isSpent(err)) throw err;
          state.scripted = await catchUp(options.log);
        }
      }
      // Once switched, stay switched, so she doesn't change character back and forth.
      return { ...(await demo.reply(state.scripted, text)), scripted: true };
    },
    async feedback(log) {
      try {
        return await engine.feedback(log);
      } catch (err) {
        if (!isSpent(err)) throw err;
        return { ...(await demo.feedback(log)), scripted: true };
      }
    },
  };
}
