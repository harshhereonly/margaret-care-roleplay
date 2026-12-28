const $ = (id) => document.getElementById(id);
const screens = ["intro", "room", "stepout", "feedback", "history"];
const MOOD_TEXT = {
  wary: "Margaret looks wary",
  anxious: "Margaret looks anxious",
  upset: "Margaret looks upset",
  withdrawn: "Margaret has turned away",
  softening: "Margaret is listening",
  content: "Margaret looks at ease",
};

// How she sounds. Pace 1 is the voice's natural speed; the pitch stays the same when you change it.
const VOICE = {
  margaret: { pace: 1.05, tremor: 0.1, waver: 0.00018 },
  trainer: { pace: 1, tremor: 0, waver: 0 },
};

const SCRIPTED = "Simple mode: Margaret's replies follow set rules, not AI";

let session = null;
let turn = 0; // bumped to discard replies that arrive after a stop

function show(name) {
  for (const s of screens) $(s).hidden = s !== name;
  $(name).querySelector("h1[tabindex]")?.focus();
  scrollTo(0, 0);
}

let trainerCode = "";
const headers = (code) => ({ "content-type": "application/json", "x-code": encodeURIComponent(code) });

async function api(action, data = {}, code = $("code").value.trim()) {
  let res;
  try {
    res = await fetch(`/api/${action}`, {
      method: "POST",
      headers: headers(code),
      body: JSON.stringify({ session, ...data }),
    });
  } catch {
    throw new Error("Can't reach Margaret. Check your internet connection.");
  }
  const body = await res.json().catch(() => ({ error: "Something went wrong. Please try again." }));
  if (!res.ok) throw new Error(body.error);
  return body;
}

// ---- Voice out ----
const synth = window.speechSynthesis;
function voiceFor(who) {
  const english = (synth?.getVoices() ?? []).filter((v) => v.lang.startsWith("en"));
  const british = english.filter((v) => /en.GB/.test(v.lang));
  const female = /female|sonia|libby|hazel|susan|maisie|kate|serena|martha|zira|aria|jenny|samantha/i;
  const margaret = british.find((v) => female.test(v.name)) ?? english.find((v) => female.test(v.name)) ?? british[0] ?? english[0];
  if (who === "margaret") return margaret;
  return english.find((v) => v !== margaret && !female.test(v.name)) ?? margaret; // a clearly different voice
}

const sentences = (text) => (text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]).map((s) => s.trim()).filter(Boolean);

let cloudVoice = false; // off for the rest of a conversation once the free allowance runs out
let audio = null;
let analyser = null;
let playing = null; // the speech in progress; replaced or cleared to stop it

/** Plays Margaret's own voice sentence by sentence, or the browser's voice if that isn't available. */
async function speak(text, who = "margaret") {
  hush();
  const parts = sentences(text);
  if (!cloudVoice) return browserSpeak(parts, who);
  const mine = (playing = { abort: new AbortController(), source: null });
  audio ??= new AudioContext();
  audio.resume();
  const { pace, tremor, waver } = VOICE[who];
  const out = older(tremor, waver);
  const fetchPart = async (part) => {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: headers($("code").value.trim()),
      body: JSON.stringify({ text: part, who }),
      signal: mine.abort.signal,
    });
    if (!res.ok) throw new Error("no voice");
    return URL.createObjectURL(await res.blob());
  };
  // Ask for every sentence now so the next is ready when one ends.
  const clips = parts.map((p) => fetchPart(p).catch(() => null));
  for (let i = 0; i < parts.length; i++) {
    const clip = await clips[i];
    if (playing !== mine) return;
    if (!clip) {
      cloudVoice = false; // carry on from this very sentence in the browser's voice
      mine.abort.abort();
      return browserSpeak(parts.slice(i), who);
    }
    await new Promise((done) => {
      const player = (mine.source = new Audio(clip));
      player.playbackRate = pace; // browsers keep the pitch steady when this changes
      audio.createMediaElementSource(player).connect(out);
      player.onended = player.onerror = player.onpause = () => {
        URL.revokeObjectURL(clip);
        done();
      };
      if (who === "margaret") {
        $("face").classList.add("talking");
        moveMouth(mine);
      }
      player.play().catch(done);
    });
    if (playing !== mine) return;
  }
  hush();
}

/** Adds the slight tremor and waver of an older voice. */
function older(tremor, waver) {
  if (!analyser) {
    analyser = audio.createAnalyser();
    analyser.connect(audio.destination);
  }
  const volume = audio.createGain();
  volume.gain.value = 1 - tremor / 2;
  const delay = audio.createDelay(0.05);
  delay.delayTime.value = 0.005;
  for (const [hz, amount, target] of [[5.3, tremor / 2, volume.gain], [4.7, waver, delay.delayTime]]) {
    if (!amount) continue;
    const shake = audio.createOscillator();
    shake.frequency.value = hz;
    const depth = audio.createGain();
    depth.gain.value = amount;
    shake.connect(depth).connect(target);
    shake.start();
  }
  delay.connect(volume).connect(analyser);
  return delay;
}

function moveMouth(mine) {
  if (mine.moving) return;
  mine.moving = true;
  const wave = new Float32Array(512);
  const step = () => {
    if (playing !== mine) return;
    analyser.getFloatTimeDomainData(wave);
    const loud = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
    $("face").style.setProperty("--open", Math.min(1.4, 0.15 + loud * 9).toFixed(2));
    requestAnimationFrame(step);
  };
  step();
}

function browserSpeak(parts, who) {
  if (!synth) return hush();
  const voice = voiceFor(who);
  $("face").style.removeProperty("--open");
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? "en-GB";
    u.rate = 1.05;
    u.pitch = who === "margaret" ? 0.92 : 1;
    if (who === "margaret") {
      u.onstart = () => $("face").classList.add("talking");
      if (i === parts.length - 1) u.onend = u.onerror = () => $("face").classList.remove("talking");
    }
    synth.speak(u);
  });
}

function hush() {
  const was = playing;
  playing = null;
  was?.abort.abort();
  was?.source?.pause();
  synth?.cancel();
  $("face").classList.remove("talking");
}

// ---- Voice in ----
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
let rec = null;

function listen() {
  hush();
  const r = new Recognition();
  let heard = "";
  let problem = "";
  r.lang = "en-GB";
  r.continuous = true; // the student decides when they've finished, so pauses are fine
  r.interimResults = true;
  r.onresult = (e) => {
    heard = [...e.results].map((x) => x[0].transcript).join(" ").replace(/\s+/g, " ").trim();
    $("you").textContent = heard;
  };
  r.onerror = (e) => {
    problem = {
      "not-allowed": "The microphone is blocked. Allow it in your browser, or type below.",
      "service-not-allowed": "Speech recognition isn't allowed in this browser. Type below instead.",
      "audio-capture": "No microphone was found. You can type below.",
      network: "Speech recognition couldn't connect. You can type below.",
    }[e.error] ?? "";
  };
  r.onend = () => {
    if (rec !== r) return; // stopped by the safety screen
    rec = null;
    micState(false);
    if (heard) say(heard);
    else $("status").textContent = problem || "I didn't catch anything. Press Speak and try again.";
  };
  rec = r;
  micState(true);
  $("status").textContent = "Listening. Take your time.";
  try {
    r.start();
  } catch {
    rec = null;
    micState(false);
    $("status").textContent = "The microphone couldn't start. Try again, or type below.";
  }
}
function micState(on) {
  $("mic").setAttribute("aria-pressed", on);
  $("mic").textContent = on ? "I've finished speaking" : "Speak";
}
function dropMic() {
  const r = rec;
  rec = null;
  r?.abort();
  micState(false);
}

// ---- Conversation ----
function busy(on) {
  for (const id of ["mic", "text", "end"]) $(id).disabled = on;
  $("typed").querySelector("button").disabled = on;
  if (!Recognition) $("mic").disabled = true;
}

function margaretSays({ text, mood }) {
  $("margaret").textContent = text;
  $("face").dataset.mood = mood;
  $("moodText").textContent = MOOD_TEXT[mood] ?? "";
  speak(text);
}

async function say(text) {
  const mine = ++turn;
  $("you").textContent = text;
  $("status").textContent = "Margaret is thinking…";
  busy(true);
  try {
    const reply = await api("say", { text });
    if (mine !== turn) return;
    $("status").textContent = "";
    if (reply.type === "step_out") stepOut(reply);
    else {
      if (reply.scripted) $("mode").textContent = SCRIPTED;
      margaretSays(reply);
    }
  } catch (err) {
    if (mine !== turn) return;
    $("status").textContent = err.message;
    $("text").value = text; // so nothing has to be repeated
  } finally {
    if (mine === turn) busy(false);
  }
}

function stepOut({ text, canResume }) {
  turn++;
  dropMic();
  busy(false);
  $("stepText").textContent = text;
  $("resume").hidden = !canResume;
  $("you").textContent = "";
  show("stepout");
  speak(text, "trainer");
}

// Remembered on this device so each new conversation finds Margaret having a different sort of day.
function daysSeen() {
  try {
    return JSON.parse(localStorage.getItem("days")) ?? [];
  } catch {
    return [];
  }
}
function rememberDay(seen, day) {
  try {
    localStorage.setItem("days", JSON.stringify([...seen.filter((d) => d !== day), day]));
  } catch {} // storage switched off: she may just repeat a day
}

$("start").onclick = async () => {
  $("start").disabled = true;
  $("introError").textContent = "";
  try {
    const seen = daysSeen();
    const s = await api("start", { save: $("save").checked, seen });
    rememberDay(seen, s.day);
    session = s.session;
    cloudVoice = s.cloudVoice;
    $("mode").textContent = s.mode === "demo" ? SCRIPTED : "";
    $("you").textContent = "";
    $("text").value = "";
    $("status").textContent = Recognition ? "" : "Voice input needs Chrome or Edge. You can type below.";
    busy(false);
    show("room");
    margaretSays(s);
  } catch (err) {
    $("introError").textContent = err.message;
  } finally {
    $("start").disabled = false;
  }
};

$("mic").onclick = () => (rec ? rec.stop() : listen());

$("typed").onsubmit = (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  dropMic();
  hush();
  $("text").value = "";
  say(text);
};

$("needStop").onclick = async () => {
  turn++;
  dropMic();
  hush();
  try {
    stepOut(await api("pause"));
  } catch {
    // Stopping must work even if the server doesn't.
    stepOut({ text: "The role-play has stopped. Please speak to your trainer now.", canResume: false });
  }
};

$("resume").onclick = async () => {
  hush();
  try {
    await api("resume");
    $("status").textContent = "Carry on when you're ready.";
    show("room");
  } catch (err) {
    $("stepText").textContent = err.message;
  }
};

$("leave").onclick = $("again").onclick = () => {
  hush();
  session = null;
  show("intro");
};

$("end").onclick = async () => {
  const mine = ++turn;
  dropMic();
  hush();
  busy(true);
  $("status").textContent = "Writing your feedback…";
  try {
    const result = await api("finish");
    if (mine !== turn) return;
    renderFeedback(result);
    show("feedback");
    if (result.feedback) speak(result.feedback.summary, "trainer");
  } catch (err) {
    if (mine === turn) $("status").textContent = err.message;
  } finally {
    if (mine === turn) busy(false);
  }
};

function adder(box) {
  return (tag, text, cls) => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    box.append(el);
    return el;
  };
}

function renderFeedback({ empty, feedback, saved }) {
  $("savedNote").textContent = saved ? "Saved for your trainer. It will be deleted after 30 days." : "";
  $("feedbackBody").replaceChildren();
  const add = adder($("feedbackBody"));
  if (empty) return add("p", "You didn't say anything to Margaret this time, so there's nothing to give feedback on.");
  addFeedback(add, feedback);
}

function addFeedback(add, feedback) {
  add("p", feedback.summary, "lead");
  for (const [key, title] of [["communication", "Communication"], ["consent", "Consent"], ["dignity", "Dignity"]]) {
    const { strength, improve, quote } = feedback[key];
    add("h2", title);
    if (quote) add("blockquote", `You said: “${quote}”`);
    add("p", strength);
    add("p", `Next time: ${improve}`);
  }
  add("h2", "Try saying");
  add("p", `“${feedback.try_saying}”`);
}

// ---- Past conversations ----
let opened = null;
const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

async function openHistory() {
  opened = null;
  $("download").hidden = $("remove").hidden = true;
  $("history").querySelector("h1").textContent = "Saved conversations";
  $("historyError").textContent = "";
  $("historyBody").replaceChildren();
  $("trainerForm").hidden = !!trainerCode;
  show("history");
  if (!trainerCode) return;
  const add = adder($("historyBody"));
  try {
    const { conversations } = await api("list", {}, trainerCode);
    if (!conversations.length) add("p", "Nothing saved yet. Conversations appear here when students leave saving turned on.");
    for (const c of conversations) {
      const b = add("button", c.preview, "quiet entry");
      adder(b)("small", `${when(c.started)}, ${c.turns} ${c.turns === 1 ? "thing" : "things"} said`);
      b.onclick = () => openConversation(c.id);
    }
  } catch (err) {
    trainerCode = "";
    $("trainerForm").hidden = false;
    $("historyError").textContent = err.message;
  }
}

$("trainerForm").onsubmit = (e) => {
  e.preventDefault();
  trainerCode = $("trainerCode").value.trim();
  $("trainerCode").value = "";
  openHistory();
};

async function openConversation(id) {
  try {
    opened = await api("read", { id }, trainerCode);
  } catch (err) {
    $("historyError").textContent = err.message;
    return;
  }
  $("historyBody").replaceChildren();
  $("history").querySelector("h1").textContent = when(opened.started);
  $("download").hidden = $("remove").hidden = false;
  const add = adder($("historyBody"));
  for (const l of opened.log) {
    const p = add("p", "", "line");
    adder(p)("strong", l.speaker === "student" ? "Student" : "Margaret");
    p.append(l.text);
  }
  if (opened.feedback) addFeedback(add, opened.feedback);
  show("history");
}

$("openHistory").onclick = openHistory;
$("historyBack").onclick = () => {
  if (opened) return openHistory();
  trainerCode = ""; // students may use this computer next
  show("intro");
};
$("remove").onclick = async () => {
  if (!confirm("Delete this conversation? This can't be undone.")) return;
  try {
    await api("remove", { id: opened.id }, trainerCode);
    openHistory();
  } catch (err) {
    $("historyError").textContent = err.message;
  }
};
$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([`${when(opened.started)}\n\n${$("historyBody").innerText}`], { type: "text/plain" }));
  a.download = `margaret-${opened.started.slice(0, 10)}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
};

synth?.getVoices(); // starts loading voices in Chrome
