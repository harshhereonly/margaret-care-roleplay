// First safety layer: runs on the student's words before any character reply.
// It only catches clear first-person statements. In Claude mode the model is a
// second layer that can judge context.

const DANGER = [
  /\bi (just |really )?(want|wanna|am going|'m going) (to )?die\b/,
  /\bi('m| am| feel| have been feeling)( \w+)? suicidal\b/,
  /\b(kill|hurt|harm|hurting|killing|harming) myself\b/,
  /\bend my (own )?life\b/,
  /\bi don't want to (be alive|live|be here) any ?more\b/,
];

const DISTRESS = [
  /\b(having|have) a panic attack\b/,
  /\bi('m| am) (\w+ )?(panicking|distressed|overwhelmed|crying|shaking)\b/,
  /\bi('m| am) (really |so |very |too |getting |genuinely |actually )*upset\b(?! (that|if|for|with|to|about) (you|your))/,
  /\bi('m| am) (really )?not (ok|okay|coping)\b(?! with)/,
  /\bi('m| am) (about|going) to cry\b/,
  /\bi can't (cope|breathe|stop crying)\b/,
  /\bi can't (do|handle|take) this( any ?more| right now|\s*[.,!]|\s*$)/,
  /\bthis is (really |all |just )*(too much for me|upsetting me|triggering)\b/,
  /\bi (want|need) to stop( now| (the|this) (exercise|role.?play|simulation|conversation|practice)| this(?= *[.,!]| *$)|\s*[.,!]|\s*$)/,
  /\bi need (to take )?a break\b/,
];

export function normalise(text) {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\bim\b/g, "i'm")
    .replace(/\b(can|don|won)t\b/g, "$1't")
    .replace(/\bcannot\b/g, "can't")
    .replace(/\s+/g, " ")
    .trim();
}

/** @returns {"none" | "distress" | "danger"} */
export function checkDistress(text) {
  const t = normalise(text);
  if (DANGER.some((r) => r.test(t))) return "danger";
  if (DISTRESS.some((r) => r.test(t))) return "distress";
  return "none";
}

// Fixed wording, never generated, so it can be reviewed by your training team.
export function stepOutMessage(level, trainer) {
  const base =
    "I'm stepping out of the role-play now. I'm not Margaret, I'm a computer practice exercise. " +
    "It sounds like this has become hard for you, and you matter more than the exercise. " +
    `Please stop here and speak to ${trainer} now. You haven't failed anything, and you don't have to carry on.`;
  return level === "danger"
    ? base +
        " If you might hurt yourself, or anyone is in immediate danger, call your local emergency number now and stay with someone you trust."
    : base;
}
