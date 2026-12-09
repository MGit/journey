// The live app: talk with a sprite character through the cascaded voice agent (CharacterVoice voicelab-brev/cascade/live,
// its realtime endpoint /v1/realtime, the protocol Peter's interactive-XP and the Mitt 2D engine use). Built into a
// static site by `sprite.py live` (tools/studio/sprite/live.py); no build step, no libraries.
//
//   index.html                       the character cards (characters.json): pick one
//   index.html?character=<slug>      that character: click or space to start, then talk
//
// Options: ?ws=ws://localhost:8010/v1/realtime the agent (default: launch.sh's tunnel; on an https page, the same host's
// /v1/realtime), ?tts=<voice> another voice, ?ask=4 seconds of quiet before the character speaks first (0 = never),
// ?bargeIn=1 your voice cuts the character off, ?voice=0 no agent (keys only), ?agc=0 no mic gain, ?debug=1.
// Keys: space / click start, T play the test line (the mouth without the agent), K draw / put away a card (a deck),
// F full screen, D debug, C cursor,
// X end the visit (exit clip, then the cards), Esc back to the cards. Saying you're finished ends it too (end_visit).
import { SpritePlayer } from "./engine/player.js";
import { SpriteDirector } from "./engine/director.js";
import { MouthQuantizer, VoiceMeter } from "./engine/mouth.js";
import { CardStage } from "./engine/cards.js";

const P = new URLSearchParams(location.search);
const SLUG = P.get("character");
// site.json (written by the build): {"home": a link back, "home_label", "ws": the voice agent for this site,
//   "contact": {"email", "subject"}: while the voice is down, a card opens an email draft instead of the character}
const SITE = await fetch("site.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
const defaultWs = location.protocol === "https:" ? `wss://${location.host}/v1/realtime` : "ws://localhost:8010/v1/realtime";
const WS_URL = P.get("ws") || SITE.ws || defaultWs;
// Interrupting: by default the character stops once the listener has said BARGE_WORDS words over it (the speech
// recogniser's live transcript), so a cough or its own echo doesn't cut it off; ?bargeIn=1 stops it at the first sound
// (server VAD), ?bargeIn=0 never.
const BARGE_IN = P.get("bargeIn") === "1", BARGE_WORDS = P.get("bargeIn") === "0" ? Infinity : 3;
const RATE = 24000, MIC_CHUNK = 960, FIRST_LEAD = 0.06, GAP_LEAD = 0.03;
const $ = (s) => document.querySelector(s);
const TOUCH = matchMedia("(pointer: coarse)").matches;
const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
if (P.get("debug")) document.body.classList.add("debug");

// ------------------------------------------------------------------------------------------------ the cards
// Is the voice agent there? Opens its websocket once and closes it (false if it doesn't open within 6 s).
function voiceUp() {
  return new Promise((done) => {
    let ws;
    const end = (ok) => { clearTimeout(timer); try { ws?.close(); } catch {} done(ok); };
    const timer = setTimeout(() => end(false), 6000);
    try { ws = new WebSocket(WS_URL); } catch { return end(false); }
    ws.onopen = () => end(true);
    ws.onerror = ws.onclose = () => end(false);
  });
}

async function picker() {
  document.title = "Talk to a character";
  const list = await (await fetch("characters.json")).json();
  const cards = $("#cards");
  for (const c of list) {
    const b = document.createElement("button");
    b.className = "card";
    b.innerHTML = `<img alt="" src="${esc(c.card || "")}"><div><b>${esc(c.title)}</b><span>${esc(c.tagline || "")}</span></div>`;
    b.onclick = async () => {
      if (SITE.contact?.email && !(await up)) {      // no voice right now: an email draft asking when
        location.href = `mailto:${SITE.contact.email}?subject=${encodeURIComponent(SITE.contact.subject || "When can I try your Character?")}`;
        return;
      }
      const q = new URLSearchParams(location.search); q.set("character", c.slug); location.search = q;
    };
    cards.append(b);
  }
  const up = SITE.contact?.email ? voiceUp() : Promise.resolve(true);
  up.then((ok) => {
    if (ok) return;
    for (const b of cards.querySelectorAll(".card div"))
      b.insertAdjacentHTML("beforeend", `<em class="resting">Not available right now. Tap to ask when you can try it.</em>`);
  });
  if (SITE.home) { const a = $("#home"); a.href = SITE.home; a.textContent = `← ${SITE.home_label || "Back"}`; a.hidden = false; }
  $("#picker").hidden = false;
  cards.querySelector("button")?.focus();
}

// ------------------------------------------------------------------------------------------------ a character
const S = { started: false, away: true, performing: false, log: [], lastActivity: performance.now(), userTalking: false,
            ws: null, ready: false, responding: false, respondingSince: 0, ctx: null, playGain: null, analyser: null,
            sources: new Set(), nextTime: 0, replyText: "", partial: "", greeted: false, calls: [], cardTold: null };
let live, player, director, meter, quant = {}, persona = "", deck = null, cards = null;
const base = `characters/${SLUG}/`;
const speaking = () => S.sources.size > 0;
const send = (ev) => S.ws?.readyState === 1 && S.ws.send(JSON.stringify(ev));
function log(line, strong = false) {
  S.log.push(strong ? `<b>${line}</b>` : line);
  S.log = S.log.slice(-40);
  $("#debug").innerHTML = `${esc(live?.title ?? SLUG)} · agent ${S.ready ? "ready" : "not connected"} (${esc(WS_URL)}, ${esc(voiceName())})` +
    `  state: ${player?.state ?? "-"}  mouth: ${player?.mouth ?? 0}\n\n` + S.log.join("\n");
}
const voiceName = () => P.get("tts") || live?.voice || "";
function hint(text) { const h = $("#hint"); h.textContent = text; h.hidden = !text; }

async function character() {
  live = await (await fetch(base + "live.json")).json();
  if (P.has("ask")) live.ask_s = Number(P.get("ask")) || 0;
  persona = await (await fetch(base + "persona.txt")).text();
  const graph = await (await fetch(base + "graph.json")).json();
  document.title = live.title || SLUG;
  document.documentElement.style.setProperty("--wall", live.wall || "#1b1430");
  document.body.classList.add("stage");
  if (live.background) {
    $("#bg").style.backgroundImage = `url("${base + live.background}")`; $("#bg").hidden = false;
    $("#frame").prepend(Object.assign(document.createElement("img"), { id: "plate", src: base + live.background, alt: "" }));
  }
  $("#frame").hidden = false;
  if (live.blend && live.blend !== "normal") $("#stage").style.mixBlendMode = live.blend;
  player = new SpritePlayer($("#stage"), { graph, url: (rel) => base + rel, autoFidgets: false });
  player.spans = graph.spans || {};
  // a deck (live.json "deck"): the character draws cards with the draw_card tool and the page shows them beside it
  if (live.deck) {
    deck = await (await fetch(base + live.deck)).json();
    cards = new CardStage($("#cardhost"), { url: (rel) => base + rel, side: deck.side || "left", caption: deck.caption !== false });
    if (deck.persona) persona += "\n\n" + deck.persona;
  }
  persona += "\n\n" + (live.end_note || END_NOTE);
  director = new SpriteDirector(player, {
    // a fidget that hides the face (a whole-body clip) only in a real lull: no reply on its way and nobody spoke for
    // 8 s; a clip under the still (still_over: the face keeps talking) any quiet moment
    fidgetOk: (id, t) => t.still_over || (!S.responding && performance.now() - (S.lastActivity || 0) > 8000),
    onEvent: (e) => { if (e.type === "play") log(`${e.why}: ${e.clip}`); },
  });
  await director.preload();
  // before the visit: an entrance clip starts from its (empty) first state; otherwise the character is already there
  const enter = live.enter && graph.transitions[live.enter];
  if (enter) player.goto(enter.from, { quiet: true });
  else S.away = false;
  hint(`${TOUCH ? "tap" : "click or press space"} to talk to ${live.title || SLUG}`);
  requestAnimationFrame(frame);
  setInterval(() => { S.micNode?.port.postMessage({ held: speaking() }); director.setSpeaking(speaking()); if (S.userTalking) director.lastSpeech = director.clock(); }, 50);
  setInterval(talkPoses, 100);
  setInterval(quiet, 250);
}

// the face: the voice's loudness -> the mouth level (Mitt's quantizer, with the face's own settings) and the talk bend
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const face = player.faces[player.state];
  if (meter && face) {
    const q = quant[player.state] ||= new MouthQuantizer(face.spec.quantizer);
    if (face.spec.meter && meter.spec !== face.spec) { Object.assign(meter, face.spec.meter); meter.spec = face.spec; }
    const v = meter.read(dt);
    S.meter = v;
    player.setMouth(speaking() ? q.update(v, dt) : q.update(0, dt));
    player.setSpeech(speaking());
  }
  requestAnimationFrame(frame);
}

// Mitt's talking bodies: while the character speaks, it cuts between its talk poses (states of group "talk_pose", joined
// to the rest pose by "cut" transitions) every few seconds; after a quiet moment it cuts back to the rest pose.
const POSE_EVERY = [2.5, 5.0], POSE_REST_S = 1.5;
let poseAt = 0, quietSince = 0;
function talkPoses() {
  if (!player || S.performing || player.busy || S.away) return;
  const g = player.graph, rest = g.base || g.start, now = performance.now();
  const poses = Object.entries(g.states).filter(([, st]) => st.group === "talk_pose" && st.asset).map(([id]) => id);
  if (!poses.length) return;
  const cut = (to) => { const id = Object.keys(g.transitions).find((k) => g.transitions[k].cut && g.transitions[k].from === player.state && g.transitions[k].to === to); if (id) { player.play(id); log(`pose: ${to}`); } };
  if (speaking()) {
    quietSince = 0;
    if (!poseAt) poseAt = now + 600 + Math.random() * 1200;          // the first words in the rest pose
    if (now < poseAt) return;
    const choices = [...poses, rest].filter((id) => id !== player.state);
    cut(choices[Math.floor(Math.random() * choices.length)]);
    poseAt = now + (POSE_EVERY[0] + Math.random() * (POSE_EVERY[1] - POSE_EVERY[0])) * 1000;
  } else {
    quietSince ||= now;
    poseAt = 0;
    if (player.state !== rest && poses.includes(player.state) && now - quietSince > POSE_REST_S * 1000) cut(rest);
  }
}

async function act(fn) {
  if (S.performing) return;
  S.performing = true;
  director.stop();
  while (player.busy || director.busy) await new Promise((r) => setTimeout(r, 50));
  try { await fn(); } catch (e) { log(`motion failed: ${esc(e.message)}`, true); }
  finally { S.performing = false; S.lastActivity = performance.now(); director.queue = []; director.start(); }
}
const enterStage = () => act(async () => { if (live.enter && player.graph.transitions[live.enter]) await player.play(live.enter); S.away = false; });
const leaveStage = () => act(async () => {
  if (live.exit && player.graph.transitions[live.exit]) {
    const t = player.graph.transitions[live.exit];
    for (const id of (t.from !== player.state ? director.path(player.state, t.from) : []) || []) await player.play(id);
    await player.play(live.exit);
  }
  S.away = true;
  hint(TOUCH ? "tap to call them back" : "click or press space to call them back · Esc for the other characters");
});

function quiet() {
  if (S.cardTold && !speaking() && performance.now() - Math.max(S.cardTold, S.lastActivity) > (deck.stay_s || 120) * 1000) putCardAway();
  if (!S.started || S.away || S.leaving || S.performing || speaking() || !S.ready || S.userTalking) return;
  const now = performance.now();
  if (S.responding && now - S.respondingSince < 15000) return;
  if (!S.greeted) { S.greeted = true; say(live.greeting_note); return; }
  if (!live.ask_s || now - S.lastActivity < live.ask_s * 1000) return;
  S.lastActivity = now;
  say(live.ask_note);
  log("quiet: speaks first");
}

// ------------------------------------------------------------------------------------------------ audio
const WORKLET_SRC = `
class Pcm16Capture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.outRate = o.outRate; this.chunk = o.chunk; this.ratio = sampleRate / this.outRate;
    const fc = 0.45 * Math.min(this.outRate, sampleRate);
    this.sections = [0.54119610, 1.3065630].map((q) => {
      const w0 = 2 * Math.PI * fc / sampleRate, c = Math.cos(w0), al = Math.sin(w0) / (2 * q), a0 = 1 + al;
      return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: -2 * c / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
    });
    this.t = 0; this.next = 0; this.prev = 0; this.out = new Int16Array(this.chunk); this.n = 0;
    // automatic gain (phones send quiet, noise-suppressed audio): speech is brought up to TARGET (RMS), at most
    // MAX_GAIN times, never down below 1. The gain only rises on voiced blocks (above FLOOR) and never while the
    // character speaks (its echo), so silence and echo aren't amplified; it falls fast when speech gets loud.
    this.gain = 1; this.level = 0; this.held = false;
    this.TARGET = 0.08; this.MAX_GAIN = o.maxGain || 6; this.FLOOR = 0.004;
    this.port.onmessage = (e) => { if ("held" in e.data) this.held = e.data.held; };
  }
  emit(y) {
    y = Math.max(-1, Math.min(1, y));
    this.out[this.n++] = y < 0 ? y * 32768 : y * 32767;
    if (this.n === this.chunk) { const b = this.out.buffer; this.port.postMessage(b, [b]); this.out = new Int16Array(this.chunk); this.n = 0; }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let sum = 0;
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
    const rms = Math.sqrt(sum / ch.length);
    if (rms > this.FLOOR) {                               // voiced: follow the speech level (peak-ish, slow decay)
      this.level = rms > this.level ? rms : this.level * 0.995 + rms * 0.005;
      const want = Math.min(this.MAX_GAIN, Math.max(1, this.TARGET / Math.max(this.level, 1e-4)));
      if (want < this.gain) this.gain += (want - this.gain) * 0.3;          // down fast
      else if (!this.held) this.gain += (want - this.gain) * 0.01;          // up slowly, not over the echo
    }
    for (let i = 0; i < ch.length; i++) {
      let x = Math.tanh(ch[i] * this.gain);                // soft limit, no clipping
      for (const s of this.sections) { const y = s.b0 * x + s.b1 * s.x1 + s.b2 * s.x2 - s.a1 * s.y1 - s.a2 * s.y2; s.x2 = s.x1; s.x1 = x; s.y2 = s.y1; s.y1 = y; x = y; }
      while (this.next <= this.t) { this.emit(this.prev + (x - this.prev) * (this.next - (this.t - 1))); this.next += this.ratio; }
      this.prev = x; this.t += 1;
    }
    this.next -= this.t; this.t = 0;
    return true;
  }
}
registerProcessor("pcm16-capture", Pcm16Capture);`;

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function audioOut() {
  if (S.ctx) return S.ctx;
  const ctx = new AudioContext({ latencyHint: "interactive" });
  S.ctx = ctx;
  ctx.resume();
  S.playGain = ctx.createGain();
  S.analyser = ctx.createAnalyser(); S.analyser.fftSize = 1024;
  S.playGain.connect(S.analyser); S.analyser.connect(ctx.destination);
  meter = new VoiceMeter(S.analyser);
  return ctx;
}

async function startMic() {
  const ctx = audioOut();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const node = new AudioWorkletNode(ctx, "pcm16-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 1, channelCountMode: "explicit", processorOptions: { outRate: RATE, chunk: MIC_CHUNK, maxGain: P.get("agc") === "0" ? 1 : 6 } });
  const mute = ctx.createGain(); mute.gain.value = 0;
  ctx.createMediaStreamSource(stream).connect(node); node.connect(mute); mute.connect(ctx.destination);
  S.micNode = node;
  node.port.onmessage = (e) => { if (S.ready && !S.away && !S.leaving && S.ws.bufferedAmount < 512 * 1024) send({ type: "input_audio_buffer.append", audio: toBase64(e.data) }); };
}

function schedule(buffer) {
  const src = S.ctx.createBufferSource();
  src.buffer = buffer; src.connect(S.playGain);
  const ct = S.ctx.currentTime, first = !speaking();
  const at = S.nextTime === 0 || S.nextTime < ct ? ct + (first ? FIRST_LEAD : GAP_LEAD) : S.nextTime;
  if (S.replyStart == null) S.replyStart = at;                 // when the reply began, for what was heard (interrupt)
  src.start(at);
  S.nextTime = at + buffer.duration;
  S.sources.add(src);
  src.onended = () => { S.sources.delete(src); if (!S.sources.size) { S.nextTime = 0; S.lastActivity = performance.now(); } };
}

function playDelta(b64) {
  if (!S.ctx) return;
  const bin = atob(b64), n = bin.length >> 1;
  if (!n) return;
  const ab = S.ctx.createBuffer(1, n, RATE), ch = ab.getChannelData(0);
  for (let i = 0; i < n; i++) { const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); ch[i] = (v > 32767 ? v - 65536 : v) / 32768; }
  schedule(ab);
}

async function playDemo() {
  if (!live.demo) return log("no test line for this character (live.json demo)", true);
  const ctx = audioOut();
  const buf = await ctx.decodeAudioData(await (await fetch(base + live.demo)).arrayBuffer());
  log("test line");
  schedule(buf);
}

// The listener talks over the character: it stops, the rest of the reply is cancelled, and its words in the
// conversation are cut to what was heard (the model knows where it was interrupted).
function interrupt() {
  const heard = S.replyStart != null ? Math.max(0, (S.ctx.currentTime - S.replyStart) * 1000) : 0;
  stopPlayback();
  if (S.responding) send({ type: "response.cancel" });
  if (S.replyItem) send({ type: "conversation.item.truncate", item_id: S.replyItem, content_index: 0, audio_end_ms: Math.round(heard) });
  log(`you interrupted (after ${(heard / 1000).toFixed(1)} s)`, true);
}
function stopPlayback() {
  for (const s of S.sources) { try { s.onended = null; s.stop(); } catch {} }
  S.sources.clear(); S.nextTime = 0;
}

// ------------------------------------------------------------------------------------------------ the deck
// draw_card: the model says it draws ("Let me see what the cards say...") and calls the tool; the page picks the card
// (at random, or the one the person asked about), shows it, and answers with the card's plain meaning and a story seed;
// the follow-up response tells the story. The card stays while they talk about it: until the next card, the end of the
// visit, or deck.stay_s (default 120) of quiet. A theme (deck.themes) tilts the draw toward the cards that fit it.
// end_visit: the person says they're finished -> the character says goodbye, its exit clip plays (if any), then the
// page goes back to the character cards.
const END_NOTE = "Ending the visit: when the person says they are finished, done, or says goodbye (bye, see you, that's all, I have to go), " +
  "say one short warm goodbye in character and call end_visit. Don't call it for anything else.";
const END_TOOL = { type: "function", name: "end_visit",
  description: "End the visit after your goodbye, when the person says they are finished or says goodbye.",
  parameters: { type: "object", required: ["why"], properties: { why: { type: "string", description: "what the person said, in a few words" } } } };
function agentTools() {
  const tools = [END_TOOL];
  if (!deck) return tools;
  const ids = Object.keys(deck.cards);
  return [...tools, { type: "function", name: "draw_card",
    description: deck.tool_description || "Draw a card from your deck and show it to the person. Leave 'card' out to draw at random (the usual way); name a card only when the person asks about that one.",
    parameters: { type: "object", required: ["topic"], properties: {
      topic: { type: "string", description: "what the reading is about, in a few words (e.g. 'a new job')" },
      ...(deck.themes ? { theme: { type: "string", enum: deck.themes, description: "the theme the topic fits best" } } : {}),
      card: { type: "string", enum: ids, description: "only when the person asks about this card" } } } }];
}
function drawCard(args) {
  const ids = Object.keys(deck.cards);
  // A card the model names is drawn only when the listener said its name ("tell me about the Tower"): left free, the
  // model kept choosing the card it associates with the topic (the Hanged Man for anyone feeling stuck).
  const said = (S.heard || []).join(" ").toLowerCase();
  const named = (c) => said.includes(deck.cards[c].name.toLowerCase().replace(/^the /, ""));
  let id = args.card && deck.cards[args.card] && named(args.card) ? args.card : null;
  if (args.card && !id) log(`(the model named ${esc(args.card)}: drawn from the deck instead)`);
  if (!id) {                       // weighted: a card that fits the theme counts theme_weight times; no repeats in a visit
    const fresh = ids.filter((c) => !S.drawn?.includes(c));
    const pool = fresh.length ? fresh : ids;
    const w = pool.map((c) => (args.theme && deck.cards[c].themes?.includes(args.theme) ? deck.theme_weight || 3 : 1));
    let r = Math.random() * w.reduce((a, b) => a + b, 0);
    id = pool[pool.length - 1];
    for (let i = 0; i < pool.length; i++) if ((r -= w[i]) < 0) { id = pool[i]; break; }
  }
  (S.drawn ||= []).push(id);
  return id;
}
// The call gets a short output; the card itself comes as a system note (the way greetings come), which the model
// answers more reliably than a tool result (Gemma's follow-ups to tool results leaked channel words or came back empty).
async function answerCalls(calls) {
  const notes = [];
  for (const c of calls) {
    let out = `no tool ${c.name}`;
    if (c.name === "draw_card" && deck) {
      const card = deck.cards[c.drawn || showDrawn(c)];
      out = `drawn: ${card.name}, it is on the screen now`;
      notes.push(`(The card you drew is ${card.name}${card.numeral != null ? ` (${card.numeral})` : ""}. What it means: ${card.modern} ` +
        `${card.meaning || ""} Story seed: ${card.story_seed} ${c.args?.topic ? `What they came to talk about: ${c.args.topic}. ` : ""}${(deck.answer_note || "Name it, say what it means in plain words and tell a short story from it.").replace("{character}", parableHero())} Don't mention this note.)`);
    }
    send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.call_id, output: out } });
  }
  for (const n of notes) send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: n }] } });
  send({ type: "response.create", response: { tool_choice: "none" } });     // the story: words only, no second draw
  S.responding = true; S.respondingSince = performance.now();
}
// The goodbye plays out, the exit clip plays, the page fades and goes back to the cards. A call without words gets a
// goodbye first (words only).
async function endVisit(call, said) {
  if (S.leaving) return;
  S.leaving = true;
  let args = {};
  try { args = JSON.parse(call.arguments || "{}"); } catch {}
  log(`end of the visit${args.why ? ` (${esc(args.why)})` : ""}`, true);
  send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.call_id, output: "the visit ends" } });
  if (!said.trim()) {
    send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: "(Say one short warm goodbye. Don't mention this note.)" }] } });
    send({ type: "response.create", response: { tool_choice: "none" } });
    S.responding = true;
    const t0 = performance.now();
    while ((S.responding || !speaking()) && performance.now() - t0 < 6000) await new Promise((r) => setTimeout(r, 100));
  }
  while (speaking() || S.responding) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 600));
  putCardAway();
  await leaveStage();
  backToCards();
}
function backToCards() {
  document.body.style.transition = "opacity .7s"; document.body.style.opacity = "0";
  setTimeout(() => { const q = new URLSearchParams(location.search); q.delete("character"); location.search = q; }, 750);
}
// The parable's hero, from deck.parable_characters, a new one each time in a visit (left alone, the model told every
// parable about a young fox).
function parableHero() {
  const all = deck.parable_characters || ["someone"];
  const fresh = all.filter((h) => !S.heroes?.includes(h));
  const h = (fresh.length ? fresh : all)[Math.floor(Math.random() * (fresh.length || all.length))];
  (S.heroes ||= []).push(h);
  return h;
}
function showDrawn(c) {           // the call's card, drawn once and shown at once
  if (c.drawn) return c.drawn;
  let args = {};
  try { args = JSON.parse(c.arguments || "{}"); } catch {}
  c.args = args;
  c.drawn = drawCard(args);
  log(`card: ${esc(deck.cards[c.drawn].name)}${args.topic ? ` (${esc(args.topic)}${args.theme ? `, ${esc(args.theme)}` : ""})` : ""}`, true);
  cards.show(deck.cards[c.drawn]);
  S.cardTold = 0;
  return c.drawn;
}
function putCardAway() { S.cardTold = null; cards?.hide(); }

// ------------------------------------------------------------------------------------------------ the agent
function say(note) {
  send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: note }] } });
  send({ type: "response.create" });
  S.responding = true; S.respondingSince = performance.now();
}

function onEvent(ev) {
  switch (ev.type) {
    case "session.created":
      send({ type: "session.update", session: {
        type: "realtime", instructions: persona, tools: agentTools(), tool_choice: "auto",
        audio: { input: { turn_detection: { type: "server_vad", create_response: true, interrupt_response: BARGE_IN } },
                 output: { voice: voiceName() } } } });
      break;
    case "session.updated":
      if (!S.ready) { S.ready = true; S.lastActivity = performance.now(); log("agent ready", true); }
      break;
    case "character_voice.ready": log(`agent: ${esc(ev.config ?? "")}`); break;
    case "character_voice.vad":
    case "input_audio_buffer.speech_started":
    case "input_audio_buffer.speech_stopped": {
      const talking = ev.type === "character_voice.vad" ? ev.speaking : ev.type === "input_audio_buffer.speech_started";
      S.userTalking = talking; S.lastActivity = performance.now();
      if (ev.type === "input_audio_buffer.speech_started" && BARGE_IN) stopPlayback();
      if (ev.type === "input_audio_buffer.speech_stopped" && S.partial) {
        log(`you: ${esc(S.partial)}`);
        S.heard = [...(S.heard || []), S.partial].slice(-3);      // the listener's last turns (a named card must be in them)
        S.partial = "";
      }
      break;
    }
    case "character_voice.partial":
      S.partial = ev.text || "";
      if (speaking() && !S.leaving && S.partial.trim().split(/\s+/).length >= BARGE_WORDS) interrupt();
      break;
    case "response.created": S.responding = true; S.respondingSince = performance.now(); S.replyText = ""; break;
    case "response.output_audio.delta":
      if (ev.item_id && ev.item_id !== S.replyItem) { S.replyItem = ev.item_id; S.replyStart = null; }
      playDelta(ev.delta);
      break;
    case "response.output_audio_transcript.delta": S.replyText += ev.delta || ""; break;
    case "response.output_item.done":
      if (ev.item?.type === "function_call") { S.calls.push(ev.item); if (ev.item.name === "draw_card") showDrawn(ev.item); }
      break;
    case "response.done": {
      if (S.replyText) log(`${esc(live.title || SLUG)}: ${esc(S.replyText)}`);
      S.responding = false; S.lastActivity = performance.now();
      const calls = S.calls.splice(0);
      const end = calls.find((c) => c.name === "end_visit");
      if (end) endVisit(end, S.replyText);
      else if (calls.length) answerCalls(calls);
      else if (S.cardTold === 0) S.cardTold = performance.now();   // the story about the card is told
      break;
    }
    case "error":
      if (ev.error?.code !== "conversation_already_has_active_response") log(`agent error: ${esc(ev.error?.message ?? JSON.stringify(ev))}`, true);
      break;
  }
}

function connectAgent() {
  const ws = new WebSocket(WS_URL);
  S.ws = ws;
  ws.onmessage = (e) => onEvent(JSON.parse(e.data));
  ws.onopen = () => { S.fails = 0; if (S.offline) { S.offline = false; hint(""); } };
  ws.onclose = () => {
    if (S.ready) stopPlayback();          // a lost session cuts her off; a failed retry doesn't (the T test line keeps playing)
    S.ready = false; S.responding = false;
    S.fails = (S.fails || 0) + 1;
    log("agent disconnected, retrying in 3 s", true);
    if (S.fails >= 2 && !S.offline) { S.offline = true; hint(live.offline_note || `${live.title || SLUG} can't talk right now. Please come back a little later.`); }
    setTimeout(connectAgent, 3000);
  };
}

async function start() {
  if (S.started) { if (S.away && !S.performing) { hint(""); S.greeted = false; S.ws?.close(); await enterStage(); } return; }
  S.started = true;
  hint("");
  audioOut();
  if (P.get("voice") !== "0") startMic().then(connectAgent, (e) => log(`microphone failed: ${esc(e.message)}`, true));
  await ready;
  director.start();
  await enterStage();
}

window.liveApp = { S, onEvent, get player() { return player; } };   // for tests and the console

// ------------------------------------------------------------------------------------------------ go
const ready = SLUG ? character().catch((e) => { hint(`could not load ${SLUG}: ${e.message}`); throw e; }) : picker();
if (SLUG) {
  document.addEventListener("click", start);
  document.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "escape") { const q = new URLSearchParams(location.search); q.delete("character"); location.search = q; return; }
    if (k === " " || k === "enter") return start();
    if (k === "f") return document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    if (k === "d") return document.body.classList.toggle("debug");
    if (k === "c") return document.body.classList.toggle("cursor");
    if (k === "t") return playDemo();
    if (k === "k" && deck) { if (cards.current) return putCardAway(); const card = deck.cards[drawCard({})]; log(`card: ${esc(card.name)}`); return cards.show(card); }
    if (k === "x" && S.started && !S.away && !S.leaving) { S.leaving = true; stopPlayback(); return leaveStage().then(backToCards); }
  });
}
