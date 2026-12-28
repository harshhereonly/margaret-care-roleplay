# Talking with Margaret

A voice role-play for care students, hosted on Cloudflare so it's available without anyone's computer being on. Margaret and Fernlea are invented; no real person's data is used.

## Put it online

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up). In this folder:

```
npm install
npx wrangler login
npm run deploy
npx wrangler secret put CLASS_CODE
npx wrangler secret put TRAINER_CODE
```

`npm run deploy` prints the web address. The app stays shut until both codes are set. Use two different codes of 12 or more characters: students type the class code to start, and the trainer code opens saved conversations.

To update it later, run `npm run deploy` again.

## Settings

In `wrangler.jsonc`, then deploy again:

| Setting | Effect |
|---|---|
| `TRAINER_CONTACT` | Who a distressed student is sent to, e.g. `the duty trainer in Room 4` |
| `KEEP_DAYS` | Days before saved conversations are deleted. If you change it, also change the wording in `public/index.html` and `public/app.js` |
| `VOICE_DAILY_CHARS` | Characters of cloud voice a day before switching to the browser's voice |
| `VOICE` | `cloud`, or `browser` for the browser's free voice (Edge usually sounds better than Chrome) |
| `MODEL` | Which Workers AI model plays Margaret |

To have Claude play Margaret instead, run `npx wrangler secret put ANTHROPIC_API_KEY`. It is billed by Anthropic.

How fast and how shaky she sounds: `VOICE` at the top of `public/app.js`.

## Staying free

Cloudflare's free plan gives 10,000 "neurons" a day and never charges; it just stops. The app keeps going when that happens:

1. **Voice:** Margaret starts with Cloudflare's British voice. After `VOICE_DAILY_CHARS` characters in a day (4,800 uses about two thirds of the allowance), she carries on in the browser's own free voice, from the same sentence if need be.
2. **Replies:** if the AI allowance runs out, the scripted Margaret takes over, remembering the student's name and what was promised. The page says "Simple mode". She understands less, and only clear phrases trigger the distress stop.

By our estimate that is about four 12-turn conversations a day with the cloud voice, then about ten more with AI replies and the browser's voice. It resets at midnight UTC.

## Try it on this computer

`npm run dev`, then http://localhost:3000. Replies are scripted and the browser's voice is used, so no account is needed. The practice codes are in `wrangler.dev.jsonc`. Run `npm test` for the tests.

## Where things are

- `src/persona.js`: Margaret's character, life story and the feedback rubric
- `src/days.js`: the different days she can be having, one per conversation. Copy an entry to add another
- `src/safety.js`: distress phrases and the fixed step-out wording
- `src/cloudflare.js`, `src/claude.js`, `src/demo.js`: the three ways of playing Margaret
- `src/fallback.js`: switches to scripted replies when the AI allowance runs out
- `src/worker.js`: the API, codes and saved conversations; `public/`: the page

## Before using it with real students

- Have a trainer review `src/persona.js`, `src/days.js`, `src/safety.js` and a range of conversations. Distress detection can miss things, so a trainer should be nearby. The app does not alert anyone.
- Saved conversations are in your Cloudflare database. Anyone with the trainer code or access to the Cloudflare account can read them. If a student opts out, their conversation is deleted when they get feedback, or within about two days if they leave early. Words that make the role-play stop are never stored.
- Browser speech recognition may send audio to the browser's maker. The text goes to Cloudflare, or to Anthropic in Claude mode (Claude Opus 5.6 requires 30-day retention). Check this against your school's data rules.
