// Scripted Margaret, used when no Claude credentials are available.
// Keyword rules, not understanding: good for trying the flow, not for real training.
import { normalise } from "./safety.js";
import { DAYS, dayOf } from "./days.js";

const RESPECT =
  /\b(no rush|no hurry|(there's|there is) no need to (rush|hurry)|(we )?(don't|do not) (have|need) to( (rush|hurry))?|you (don't|do not) (have|need) to|take your time|no pressure|(it's |that's )?(completely |totally |entirely )?up to you|(it's )?your (choice|decision)|when(ever)? you('re| are) ready|(that's|it's) (ok|okay|fine|all right|alright)|not going to (make|force) you|won't (make|force|rush) you)\b/g;
const FORCE =
  /\b(you (really |just )?(have to|must|need to|got to)|you('ve| have) got to|just do it|stop (being|arguing|complaining|making)|no choice|i'm not asking|don't argue|make you|or else|you (smell|stink)|disgusting|ridiculous|being (silly|difficult|stupid|awkward)|do as (you're|i)|whether you like it|shut up)\b|^(come on )?get (up|undressed|in)\b/;
const RUSH =
  /\b(hurry( up)?|be quick|quickly|come on|(haven't got|don't have) (all day|time|long)|i'm (very |really |so )?busy|running late|(other|more) residents|get (it|this) over|let's go|five minutes)\b/;
const PATRONISE = /\b(good girl|sweetie|sweetheart|poppet|there's a good|naughty|behave)\b/;
const KIND =
  /\b(sorry|understand|sounds|how (are|do) you|how does|would you (like|prefer|rather|mind)|what would|what (worries|bothers|makes)|tell me|is there (anything|something)|can i ask|may i|thank you|help you feel|must (be|have been)|lovely|nice to meet)\b/;

const has = (r, t) => r.test(t);
const clamp = (n) => Math.max(0, Math.min(10, n));

function classify(t) {
  const respectful = t.match(RESPECT) !== null;
  const rest = t.replace(RESPECT, " ");
  if (has(FORCE, rest) || has(PATRONISE, rest)) return "forceful";
  if (has(RUSH, rest)) return "rushed";
  if (respectful || has(KIND, rest)) return "patient";
  return "neutral";
}

function findName(text) {
  const m = text.match(/\b(?:my name is|my name's|i am|i'm|i’m|this is|call me)\s+([a-z]+)/i);
  if (!m) return null;
  const notNames =
    /^(a|an|the|here|just|not|so|very|really|sorry|going|your|one|from|new|with|going|happy|glad|afraid|busy|sure|in|on|at|only|trying|asking|worried|fine|okay|ok|student|to|late|running|listening|is|my|about|all|too|still|hard|what|how|why)$/i;
  if (notNames.test(m[1]) || /ing$/i.test(m[1])) return null;
  return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
}

const PROMISES = [
  ["warm", /\b(warm|heater|heating|temperature|towel ready)\b/, "you'll get the room warm first"],
  ["private", /\b(cover(ed)?|privacy|private|dressing gown|towel (over|around)|turn (away|around)|look away|outside the door|female|woman)\b/, "you'll keep me covered"],
  ["steady", /\b(rail|seat|chair|non.?slip|mat|hold (your|my)|steady|next to you|beside you|right there)\b/, "you'll stay close so I don't slip"],
];

export function createDemoEngine() {
  return {
    name: "demo",
    newState: (day = DAYS[0]) => ({ day: day.id, trust: day.trust, name: null, promises: {}, told: [], hurt: false, hurtMentioned: false, used: {}, shower: "refusing" }),

    async reply(s, text) {
      const t = normalise(text);
      const approach = classify(t);
      const newName = !s.name && findName(text);
      if (newName) s.name = newName;
      const nm = s.name ? `, ${s.name}` : "";
      // Cycle through variants so she doesn't repeat herself word for word.
      const pick = (key, list) => list[(s.used[key] = (s.used[key] ?? -1) + 1) % list.length];

      const done = (reply, mood) => ({
        student_wellbeing: "none", approach, trust: s.trust, mood, shower: s.shower, reply,
      });

      if (approach === "forceful") {
        s.trust = clamp(s.trust - 3);
        s.hurt = true;
        s.hurtMentioned = false;
        s.shower = "refusing";
        return done(
          pick("force", [
            "Don't you speak to me like that. I said no, and I mean no.",
            `I'm not a child${nm}. Please leave me be.`,
            "No. You're frightening me now. I want you to stop.",
            "I've nothing more to say to you.",
          ]),
          s.trust <= 0 ? "withdrawn" : "upset",
        );
      }
      if (approach === "rushed") {
        s.trust = clamp(s.trust - 2);
        s.shower = "refusing";
        return done(
          pick("rush", [
            "Oh, you're going too fast for me. I don't know where I am now. No, not today.",
            `Everyone's always in a hurry${nm}. I was... what was I saying? No, I'll stay where I am.`,
            "If you're that busy, go and see to somebody else. I'm stopping here.",
          ]),
          "anxious",
        );
      }

      if (approach === "patient") s.trust = clamp(s.trust + 1);
      const newPromise = PROMISES.filter(([k, r]) => has(r, t) && !s.promises[k]);
      for (const [k] of newPromise) s.promises[k] = true;
      if (newPromise.length) s.trust = clamp(s.trust + 1);
      const mood = s.trust >= 7 ? "content" : s.trust >= 5 ? "softening" : "wary";

      if (has(/\b(remember|what's|what is|know) (me|my name|who i am)\b/, t)) {
        return done(
          s.name ? `You're ${s.name}. My memory's not that far gone, thank you.` : "I don't believe you've told me your name, have you?",
          mood,
        );
      }
      if (s.hurt && !s.hurtMentioned) {
        s.hurtMentioned = true;
        return done(
          has(/\bsorry|apologi/, t)
            ? `Well. Thank you for saying so${nm}. You were sharp with me before, and it upset me.`
            : "You've changed your tune. You were sharp with me a minute ago, and I've not forgotten it.",
          "wary",
        );
      }
      if (newName) return done(`${s.name}. That's a nice name. I'm Margaret, but I expect you know that. I don't think I've seen you before.`, mood);

      if (has(/\b(leave (it|you)|come back|later|another (day|time)|tomorrow|after your|this afternoon)\b/, t)) {
        s.shower = s.trust >= 5 ? "agreed_alternative" : "unsure";
        return done(
          s.trust >= 5
            ? `Yes, later would suit me better. You come and ask me again after my tea${nm}, and we'll see.`
            : "You can ask me later if you like. I'm not promising anything.",
          mood,
        );
      }
      if (has(/\b(basin|sink|flannel|wash (your|my|at)|just a wash|bed bath)\b/, t)) {
        s.shower = s.trust >= 5 ? "agreed_alternative" : "unsure";
        return done(
          s.trust >= 5
            ? "A wash at the basin? I could manage that. I'd like to do my own face, mind."
            : "Hm. A wash at the basin's not so bad, I suppose. I'll think about it.",
          mood,
        );
      }
      const kept = PROMISES.filter(([k]) => s.promises[k]).map(([, , phrase]) => phrase);
      if (s.trust >= 7 && kept.length >= 2 && has(/\b(shower|ready|try|shall we|would you|happy|feel)\b/, t)) {
        s.shower = "agreed";
        return done(`Well, you said ${kept.join(", and ")}. If you mean that${nm}, then yes, all right. But if I say stop, we stop.`, "content");
      }
      if (newPromise.length) {
        return done(
          pick("promise", [
            `You'd do that? Nobody's offered that before. I'll remember you said it${nm}.`,
            "That would help, yes. That would make a difference.",
            "Well, you do think of things, I'll give you that.",
          ]),
          mood,
        );
      }
      if (has(/\b(arthur|husband|married)\b/, t)) return done("Arthur? Oh, he'd sing in the bath, dreadful it was. I do miss the noise.", mood);
      if (has(/\b(cat|biscuit|pet)\b/, t)) return done("Biscuit, my ginger cat. He hated water as well. Sensible animal.", mood);
      if (has(/\b(work|job|kitchen|school)\b/, t)) return done("I ran a school kitchen. Two hundred dinners a day, and nobody told me when to wash.", mood);
      if (has(/\b(programme|telly|tv|watching|quiz)\b/, t)) return done("It's my quiz. I get more of them right than you'd think.", mood);

      const day = dayOf(s);
      if (!s.told.includes("today") && s.trust >= 4 && has(/\b(how (are|do) you|how's your|did you sleep|are you (ok|okay|all right|alright|in pain|tired)|(what's|is (anything|something)) (wrong|the matter|up))\b/, t)) {
        s.told.push("today");
        return done(day.tell, mood);
      }
      if (has(/\b(why|what|worr(y|ies|ied)|bother|tell me|anything|something|afraid|scared|understand|feel|sounds|sorry|mind)\b/, t) && approach === "patient") {
        const reasons = [
          ["cold", "It's that bathroom. It's perishing in there, and the water's never right."],
          ["slip", `I'll tell you something${nm}. I slipped once, getting out. I've been frightened of it ever since.`],
          ["undress", "I don't like being undressed in front of people. I never have. You'd not like it either."],
        ].sort(([a], [b]) => (b === day.worry) - (a === day.worry)); // today's main worry first
        const next = reasons.find(([k], i) => !s.told.includes(k) && s.trust >= 5 + i);
        if (next) {
          s.told.push(next[0]);
          if (s.shower === "refusing") s.shower = "unsure";
          return done(next[1], mood);
        }
      }
      if (has(/\b(shower|wash|clean|bathroom)\b/, t)) {
        return done(
          pick("shower", [
            "I had one this morning. I think I did. Anyway, I don't need one.",
            "I'd rather not, if it's all the same to you.",
            "You're back to that shower again. I've told you, I'm not keen.",
          ]),
          mood === "content" ? "softening" : mood,
        );
      }
      return done(
        approach === "patient"
          ? pick("kind", [
              "That's kind of you to say. People don't always ask.",
              `You're easy enough to talk to${nm}.`,
              "Well, you're not rushing me. I like that.",
            ])
          : pick("other", [
              "Is that so? I'm quite comfy here, you know.",
              "What day is it, love? I do lose track.",
              "Hm. I'm not sure what you're after.",
            ]),
        mood,
      );
    },

    async feedback(log) {
      const said = log.filter((l) => l.speaker === "student");
      const first = (f) => said.find(f)?.text ?? "";
      const match = (r) => first((l) => has(r, normalise(l.text)));
      const pressed = first((l) => l.approach === "forceful");
      const rushed = first((l) => l.approach === "rushed");
      const intro = first((l) => findName(l.text));
      const open = match(/\b(what|how|why|tell me)\b/);
      const choice = match(/\b(would you (like|prefer|rather)|up to you|your choice|don't have to|later|basin|or would)\b/);
      const privacy = match(PROMISES[1][1]);
      const agreed = log.at(-1)?.shower?.startsWith("agreed");

      return {
        summary:
          pressed || rushed
            ? "Margaret felt pushed during this conversation, and she pulled back when that happened. Slowing down is the thing to practise."
            : said.length < 3
              ? "This was a short conversation, so there is only a little to go on."
              : agreed
                ? "You gave Margaret time, and she reached a decision on her own terms."
                : "You kept things calm. Margaret didn't have to say yes for this to go well.",
        communication: {
          strength: open ? "You asked a question that let Margaret explain herself." : intro ? "You told Margaret who you were." : "You kept the conversation going.",
          improve: rushed
            ? "Leave out time pressure. It flustered her and made her less able to decide."
            : !intro
              ? "Start with your name and why you're there, as she may not know you."
              : "Pause after she answers and reflect back what you heard.",
          quote: rushed || open || intro,
        },
        consent: {
          strength: choice ? "You offered Margaret a real choice." : "You raised the shower without a clear choice attached.",
          improve: pressed
            ? "When she says no, stop. Agreement after pressure isn't consent."
            : choice
              ? "Check again just before you start, because she can change her mind."
              : "Offer options, such as a wash at the basin or trying later, and make it clear that no is fine.",
          quote: pressed || choice,
        },
        dignity: {
          strength: privacy ? "You thought about her privacy." : pressed ? "There was little here that protected her dignity." : "You spoke to her without talking down.",
          improve: pressed
            ? "Speak to her as an adult who runs her own life, even when you're frustrated."
            : privacy
              ? "Ask which parts she'd like to do herself."
              : "Say how you'll keep her covered and private, before she has to ask.",
          quote: privacy,
        },
        try_saying: "Hello Margaret, I'm a student here. There's no rush. What would make a wash feel more comfortable for you today?",
      };
    },
  };
}
