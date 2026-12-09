// SpriteDirector: the interactive engine. It drives a SpritePlayer from speech and a schedule of moves.
//
//   const player = new SpritePlayer(stage, { graph, url, autoFidgets: false });
//   const d = new SpriteDirector(player, { clock: () => audio.currentTime, onEvent: console.log });
//   await d.preload();                       // real clip lengths, so gestures are timed to fit
//   d.setSpeech(timeline.speech);            // known lines [{start, end}] (a script), or ...
//   d.setSpeaking(true / false);             // ... live speech activity (a voice agent, an audio level)
//   d.schedule(timeline.moves);              // [{at, via, to}]: transitions at clock times; or d.goto("lounge")
//   d.setPlan(timeline.gestures);            // optional: planned gestures [{gesture, start}] chosen for their meaning
//                                            //   (scene_build.py); then only these play while talking
//   d.start();
//
// What it decides, every tick:
// - a move is due: it plays it (or the shortest path of transitions to the target state).
// - the character speaks: it chains talk gestures of the current state (group "talk"), never the last two again,
//   starting a gesture a little before a phrase and sometimes resting between gestures, so the hands follow the voice
//   instead of moving all the time.
// - it's quiet: after a few seconds it plays one of the state's fidgets (trigger "auto") now and then.
// - nothing starts that wouldn't finish before the next move (or, with known lines, before the next line for fidgets).

export class SpriteDirector {
  constructor(player, { clock = () => performance.now() / 1000, onEvent = () => {}, rng = Math.random, ...opts } = {}) {
    this.player = player;
    this.clock = clock;
    this.onEvent = onEvent;
    this.rng = rng;
    this.o = {
      talkGroup: "talk",
      anticipate_s: 0.15,      // gestures start just before the words
      hangover_s: 0.35,        // speech counts as going on this long after it stops
      minPhraseLeft_s: 1.0,    // with known lines: don't start a gesture in the last second of a line
      rest: [0.2, 0.8],        // pause after a talk gesture
      restChance: 0.25,        // ... and sometimes a longer rest, holding the idle while talking
      longRest: [1.0, 2.2],
      quietBeforeFidget_s: 2.0,
      fidgetOk: () => true,    // (id, t) -> may this fidget start now? (a live app holds back clips that hide the face)
      guard_s: 0.25,           // margin before a scheduled move
      ...opts,
    };
    this.queue = [];
    this.segments = null;
    this.live = false;
    this.liveEnd = -1;
    this.recent = [];
    this.restUntil = 0;
    this.nextFidgetAt = 0;
    this.lastSpeech = -Infinity;
    this.durations = {};
    this.running = false;
    player.setAutoFidgets?.(false);
    player.setTalking?.(false);
  }

  // ------------------------------------------------------------------ inputs
  // known lines; with a speaker field, only `character`'s lines are the sprite's speech, the others are listening time
  setSpeech(segments, character = null) {
    const all = [...segments].sort((a, b) => a.start - b.start);
    this.segments = character ? all.filter((s) => (s.speaker ?? character) === character) : all;
    this.listening = character ? all.filter((s) => (s.speaker ?? character) !== character) : [];
  }

  setPlan(cues) { this.plan = [...cues].sort((a, b) => a.start - b.start); }

  setSpeaking(on) {
    const now = this.clock();
    if (on && !this.live) this.emit("speech-on");
    if (!on && this.live) { this.liveEnd = now; this.emit("speech-off"); }
    this.live = on;
  }

  schedule(moves) {
    this.queue = [...moves].sort((a, b) => a.at - b.at);
  }

  goto(state, { at = this.clock(), via } = {}) {
    this.queue.push({ at, to: state, via });
    this.queue.sort((a, b) => a.at - b.at);
  }

  async preload() {
    const g = this.player.graph;
    await Promise.all(Object.entries(g.transitions).filter(([, t]) => t.asset).map(([id, t]) => new Promise((done) => {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => { this.durations[id] = v.duration; done(); };
      v.onerror = () => done();
      v.src = this.player.url(t.asset);
    })));
  }

  start() {
    this.running = true;
    const loop = () => { if (!this.running) return; this.tick(); this.timer = setTimeout(loop, 50); };
    loop();
  }

  stop() { this.running = false; clearTimeout(this.timer); }

  // ------------------------------------------------------------------ helpers
  emit(type, data = {}) { this.onEvent({ type, t: this.clock(), state: this.player.state, ...data }); }

  clipLen(id) {
    const s = this.player.spans?.[id];
    return s ? s[1] - s[0] : this.durations[id] ?? this.player.graph.transitions[id]?.duration_s ?? 4;
  }

  speakingAt(t) {
    if (this.segments) return this.segments.some((s) => t >= s.start - this.o.anticipate_s && t < s.end + this.o.hangover_s);
    return this.live || t - this.liveEnd < this.o.hangover_s;
  }

  currentSegment(t) { return this.segments?.find((s) => t >= s.start - this.o.anticipate_s && t < s.end) || null; }

  nextSpeechStart(t) {
    const a = this.segments?.find((s) => s.start > t)?.start ?? Infinity;
    const b = this.listening?.find((s) => s.start > t)?.start ?? Infinity;
    return Math.min(a, b);
  }

  listeningAt(t) { return !!this.listening?.some((s) => t >= s.start - 0.3 && t < s.end + 0.5); }

  path(from, to) {   // shortest chain of transitions (with clips first) from one state to another
    const g = this.player.graph, prev = { [from]: null }, q = [from];
    while (q.length) {
      const s = q.shift();
      if (s === to) break;
      const outs = Object.entries(g.transitions).filter(([, t]) => t.from === s && t.to !== s)
        .sort(([, a], [, b]) => (b.asset ? 1 : 0) - (a.asset ? 1 : 0));
      for (const [id, t] of outs) if (!(t.to in prev)) { prev[t.to] = { id, from: s }; q.push(t.to); }
    }
    if (!(to in prev)) return null;
    const ids = [];
    for (let s = to; prev[s]; s = prev[s].from) ids.unshift(prev[s].id);
    return ids;
  }

  pick(list) {
    const fresh = list.filter(([id]) => !this.recent.includes(id));
    const pool = fresh.length ? fresh : list;
    return pool[Math.floor(this.rng() * pool.length)];
  }

  async play(id, why) {
    this.busy = true;
    this.emit("play", { clip: id, why, len: this.clipLen(id) });
    try { await this.player.play(id); } finally { this.busy = false; }
  }

  // ------------------------------------------------------------------ the decisions
  tick() {
    if (this.busy || this.player.busy) return;
    const now = this.clock(), g = this.player.graph, here = this.player.state;
    const next = this.queue[0];

    if (next && now >= next.at) {             // a move is due
      this.queue.shift();
      const ids = next.via && g.transitions[next.via]?.from === here ? [next.via] : this.path(here, next.to);
      if (!ids) { this.emit("no-path", { to: next.to }); return; }
      const late = now - next.at;
      (async () => {
        for (const id of ids) await this.play(id, late > 0.3 ? `move (${late.toFixed(1)} s late)` : "move");
        this.recent = [];
        this.nextFidgetAt = this.clock() + 3;
      })();
      return;
    }
    const budget = (next ? next.at : Infinity) - now - this.o.guard_s;

    if (this.plan) {                          // planned gestures: on their time, or not at all
      while (this.plan.length && now > this.plan[0].start + 0.4) this.emit("skip", { clip: this.plan.shift().gesture });
      const cue = this.plan[0];
      if (cue && now >= cue.start - 0.03 && g.transitions[cue.gesture]?.from === here && this.clipLen(cue.gesture) <= budget + 0.2) {
        this.plan.shift();
        this.play(cue.gesture, "meaning").then(() => {});
        this.emit("cue", { clip: cue.gesture, word: cue.word_text, why: cue.why, cue });
        return;
      }
      if (this.speakingAt(now) || this.listeningAt(now)) { this.lastSpeech = now; return; }
    }
    const loops = Object.entries(g.transitions).filter(([, t]) => t.from === here && t.to === here && t.asset);
    const fits = (id, limit = budget) => this.clipLen(id) <= limit;

    if (this.listeningAt(now)) { this.lastSpeech = now; return; }   // the other speaker talks: listen, don't fidget
    if (this.speakingAt(now)) {
      this.lastSpeech = now;
      if (now < this.restUntil) return;
      const seg = this.currentSegment(now + this.o.anticipate_s);
      if (seg && seg.end - now < this.o.minPhraseLeft_s) return;
      const talk = loops.filter(([id, t]) => t.group === this.o.talkGroup && fits(id));
      if (!talk.length) return;
      const [id] = this.pick(talk);
      this.recent = [id, ...this.recent].slice(0, 2);
      this.play(id, "talking").then(() => {
        const [lo, hi] = this.rng() < this.o.restChance ? this.o.longRest : this.o.rest;
        this.restUntil = this.clock() + lo + this.rng() * (hi - lo);
      });
      return;
    }

    if (now - this.lastSpeech < this.o.quietBeforeFidget_s || now < this.nextFidgetAt) return;
    const limit = Math.min(budget, this.nextSpeechStart(now) - now - this.o.anticipate_s);
    const fidgets = loops.filter(([id, t]) => t.trigger === "auto" && fits(id, limit) && this.o.fidgetOk(id, t));
    if (!fidgets.length) return;
    const [id, t] = this.pick(fidgets);
    const [lo, hi] = t.every_s || [8, 20];
    this.nextFidgetAt = now + this.clipLen(id) + lo + this.rng() * (hi - lo);
    this.recent = [id, ...this.recent].slice(0, 2);
    this.play(id, "quiet");
  }
}
