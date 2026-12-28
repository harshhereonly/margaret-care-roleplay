// What sort of day Margaret is having. One is picked per conversation and the student isn't told which.
//   trust: where she starts, 0 to 10    worry: her main reason about the shower (cold, slip or undress)
//   today: what the AI knows            tell: how scripted Margaret says it when kindly asked
export const DAYS = [
  {
    id: "ordinary",
    opening: "Oh. Hello. Is it teatime already? I was just sitting here with my programme. You're not here about that shower, are you?",
    mood: "wary", trust: 4, worry: "cold",
    today: "An ordinary afternoon. You're comfortable, your quiz is on, and you'd like to see the end of it.",
    tell: "I'm all right. I want to see the end of my quiz, that's all.",
  },
  {
    id: "tired",
    opening: "Mm? I was only resting my eyes. What is it you want?",
    mood: "wary", trust: 3, worry: "cold",
    today: "You hardly slept. The trolley rattled up and down the corridor half the night. You're worn out, a bit short, and lose your thread more than usual. You'd say you're fine at first.",
    tell: "I hardly slept, if you must know. That trolley was up and down all night.",
  },
  {
    id: "phone",
    opening: "Was that the telephone? No. No, I thought I heard it. Hello. Do I know you?",
    mood: "anxious", trust: 4, worry: "undress",
    today: "Your daughter Susan usually rings in the morning and hasn't. You keep listening out for the phone. You don't want to be in the shower when she rings, but you won't say so straight away.",
    tell: "It's my Susan. She rings of a morning, and she's not rung. I don't want to miss her.",
  },
  {
    id: "hip",
    opening: "I'm all right where I am, thank you. If it's about getting up, I'd sooner not.",
    mood: "wary", trust: 3, worry: "slip",
    today: "Your hip aches badly today and standing hurts. You're hiding it because you don't want a fuss. It makes you more frightened of slipping.",
    tell: "It's my hip. It's giving me what for today. I didn't want a fuss made.",
  },
  {
    id: "cheerful",
    opening: "Come in, come in. I've just beaten that fellow on the quiz, so you've caught me at a good moment.",
    mood: "content", trust: 5, worry: "undress",
    today: "You're in good spirits, chatty and teasing. You'd much rather talk than wash, and you change the subject cheerfully when the shower comes up.",
    tell: "I'm very well. I got the capital of Peru before he did.",
  },
  {
    id: "hurried",
    opening: "You might have knocked. Or did you? Well, you're in now. What is it?",
    mood: "upset", trust: 3, worry: "undress",
    today: "This morning a carer got you dressed in a rush, hardly spoke, and left the door open. You felt like a parcel. You're still cross and expect this student to be the same. You don't know the carer's name.",
    tell: "I was dressed like a parcel this morning, with the door wide open. I've not got over it.",
  },
];

/** Picks a day, skipping ones this student has had until they've had them all. */
export function pickDay(seen) {
  const had = Array.isArray(seen) ? seen : [];
  const fresh = DAYS.filter((d) => !had.includes(d.id));
  const choices = fresh.length ? fresh : DAYS.filter((d) => d.id !== had.at(-1));
  return choices[Math.floor(Math.random() * choices.length)];
}

// Conversations begun before there were different days have none recorded.
export const dayOf = (state) => DAYS.find((d) => d.id === state.day) ?? DAYS[0];

const WORRIES = {
  cold: "the bathroom is cold and the water is never right",
  slip: "you slipped getting out once and have been frightened since",
  undress: "you hate being undressed in front of someone you don't know",
};

export const describeDay = (day) => `# Today
You opened the conversation by saying: "${day.opening}"
${day.today}
What bothers you most about the shower today: ${WORRIES[day.worry]}. Your other worries only come up if this one has been talked about, or the student asks.
This is private. Hint at it if they're kind and curious, and let it out bit by bit. Never announce it.`;
