// Talk: the live app's conversation behaviours, as plain logic (no DOM, no network), so they can be tested in node.
// Research and the numbers: docs/research/spoken_engagement.md (and fortune-teller/research/empathy.md).
//
//   const talk = new Talk(live.talk);          // live.json "talk" overrides TALK_DEFAULTS
//   talk.heard("I'm worried about my new school and");   // the listener's turn, as transcribed
//   talk.holdMs("... and")                     // > 0: they're probably not done (a trailing "and"): wait that long
//   const moves = talk.plan();                 // what this reply should do -> talk.prompt(moves) for the instructions
//   talk.said(replyText, moves);               // her reply, once it is done (name uses, a name question, ...)
//   talk.visit()                               // "About this visit" for the system prompt, rebuilt every turn
//
// What it does each turn:
// - waits when the turn ends on a word that means "not done" (and, so, because, um ...): holdMs
// - learns the listener's name when they give it (after she asks, or "my name is ..."), and keeps a few of their own
//   phrases to call back to later
// - picks the moves for the next reply, each with a rate limit: ask the name once; echo their last words (a mirror);
//   use their name now and then; one sincere, specific compliment now and then; call back something they said;
//   sometimes a reply with no question at all
// - never pushes: a name not given is not asked again, compliments are about what they said or did, never looks.
// The word lists are per language (lang.js LANGS[code].lex): talk.setLanguage("fr") switches them.

import { LANGS, wordRe, words } from "./lang.js";

// Numbers: docs/research/spoken_engagement.md, "Numbers for the app" (most caps are practitioner values, marked there).
export const TALK_DEFAULTS = {
  hold_ms: 1500,             // extra wait after a turn that ends on a trailing word (the agent already waited ~0.2-1.5 s)
  hold_so_ms: 800,           // ... after a fading "so" (often a hand-over: shorter); the words: lang.js lex
  name_ask_reply: 1,         // ask the name in this reply (0 = the greeting, 1 = her first answer)
  name_use_gap: 8,           // at least this many replies between uses of the name (besides learning it, a card, goodbye)
  name_use_max: 5,           // uses per visit
  mirror_gap: 5,             // at least this many replies between mirrors (1 in 5 at most, never two in a row)
  mirror_min_words: 4,       // only mirror a turn this long
  compliment_from: 3,        // no compliment before this reply
  compliment_gap: 6,         // at least this many replies between compliments
  compliment_max: 3,         // per visit (the goodbye's warm word is extra)
  callback_from: 5,          // a callback to something they said earlier: from this reply ...
  callback_gap: 6,           // ... and not more often than this
  callback_max: 2,           // per visit, plus the goodbye's
  quiet_question_every: 3,   // every Nth reply: no question, just say back what you heard
  facts: 4,                  // keep this many of their own phrases
  fact_min_words: 5,
};

const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

// The research's prompt rules (spoken_engagement.md rules 6, 9, 13-17), for any character; a persona can add its own.
export const TALK_RULES = `How you keep the conversation alive:
- Use their own words for things (their "nan", their "big test"), not your words for them.
- Now and then, only after they've shared something, share one small thing about your own world (never a human life you don't have), lighter than theirs.
- Praise what they did or thought (an idea, effort, kindness), never what they are; no "smartest", no "perfect".
- Gentle humour about yourself or the world, never about them.
- A little mystery is welcome, but close it in this visit: no cliffhangers to make them come back.
- When they want to go: say goodbye within two short turns, ask nothing new, and never ask them to stay.`;

export class Talk {
  constructor(opts = {}, lang = "en") {
    this.o = { ...TALK_DEFAULTS, ...opts };
    this.setLanguage(lang);
    this.reply = 0;               // her replies so far (the greeting is reply 0)
    this.name = null;
    this.nameAsked = false;       // she asked (in her last reply or before)
    this.askedLast = false;       // her last reply asked for the name
    this.declined = false;        // they didn't give it: never ask again
    this.facts = [];              // their own phrases, newest last
    this.last = { name: -99, mirror: -99, compliment: -99, callback: -99 };
    this.count = { name: 0, compliment: 0, callback: 0 };
    this.lastHeard = "";
    this.cards = [];
  }

  setLanguage(code) {
    this.lang = LANGS[code] ? code : "en";
    const x = LANGS[this.lang].lex;
    this.lex = {
      ...x, filler: new Set(x.filler), notNames: new Set(x.not_names),
      says: wordRe(`(?:${x.name_says})\\s+([\\p{L}][\\p{L}'-]{1,20})`),
      answers: wordRe(`(?:${x.name_answers})\\s+([\\p{L}][\\p{L}'-]{1,20})`),
      asks: wordRe(x.asks_name), selfCritical: wordRe(x.self_critical), distress: wordRe(x.distress),
    };
  }

  // ---------------------------------------------------------------------------------------------- the listener
  heard(text) {
    const t = String(text || "").trim();
    if (!t) return;
    this.lastHeard = t;
    const got = this.findName(t);
    if (got) this.name = got;
    else if (this.askedLast && !this.name) this.declined = true;
    this.askedLast = false;
    const w = words(t);
    if (w.length >= this.o.fact_min_words && !got) {
      const phrase = t.replace(/\s+/g, " ").split(" ").slice(0, 16).join(" ").replace(/[,;:.!?\s]+$/, "");
      this.facts = [...this.facts.filter((f) => f !== phrase), phrase].slice(-this.o.facts);
    }
  }

  findName(t) {
    const x = this.lex, t2 = t.replace(/’/g, "'");
    const ok = (w) => w && !x.notNames.has(w.toLowerCase()) && /^[\p{L}][\p{L}'-]+$/u.test(w);
    const said = t2.match(x.says);
    if (said && ok(said[1])) return cap(said[1].toLowerCase());
    const ans = this.askedLast && t2.match(x.answers);
    if (ans && ok(ans[1])) return cap(ans[1].toLowerCase());
    if (this.askedLast) {        // a short answer to "what's your name?": "Maya", "oh, Sam.", "it's Leo"
      const w = words(t);
      if (w.length <= 3) {
        const cand = w.find((x) => ok(x));
        if (cand) return cap(cand);
      }
    }
    return null;
  }

  // a turn that ends on a trailing word is probably not finished: wait this long before answering (0 = answer now)
  holdMs(text) {
    const t = String(text || "").trim();
    if (!t) return 0;
    if (/[.!?]["')\]]*$/.test(t)) return 0;                    // the recogniser heard a full stop
    const w = words(t);
    const end = w[w.length - 1], x = this.lex;
    if (x.short_hold.includes(end)) return this.o.hold_so_ms;
    return x.trailing.includes(end) || /[,-]$/.test(t) ? this.o.hold_ms : 0;
  }

  mirrorWords(text) {
    // the last two or three words that carry meaning, from the last clause ("... my best friend is staying at the old one")
    const clause = String(text || "").split(/[.!?;,]/).map((s) => s.trim()).filter(Boolean).pop() || "";
    const w = words(clause);
    const filler = this.lex.filler;
    while (w.length && filler.has(w[w.length - 1])) w.pop();
    if (w.length < 2) return null;
    const tail = w.slice(-3);
    while (tail.length > 2 && filler.has(tail[0])) tail.shift();
    return tail.join(" ");
  }

  // ---------------------------------------------------------------------------------------------- her next reply
  plan({ story = false } = {}) {
    const o = this.o, r = this.reply, m = [];
    if (r === 0) return m;                                          // the greeting has its own note
    if (!this.name && !this.nameAsked && !this.declined && r >= o.name_ask_reply && !story) m.push({ move: "ask_name" });
    const heard = this.lastHeard, w = words(heard).length;
    const echo = this.mirrorWords(heard);
    const selfCritical = this.lex.selfCritical.test(heard), distress = this.lex.distress.test(heard);
    if (!story && echo && w >= o.mirror_min_words && r - this.last.mirror >= o.mirror_gap && !selfCritical)
      m.push({ move: "mirror", words: echo });
    const fresh = this.name && this.count.name === 0;              // just learnt: say it back once
    if (this.name && this.count.name < o.name_use_max && (fresh || r - this.last.name >= o.name_use_gap)) m.push({ move: "use_name" });
    if (r >= o.compliment_from && r - this.last.compliment >= o.compliment_gap && this.count.compliment < o.compliment_max &&
        w >= 4 && !distress && !selfCritical) m.push({ move: "compliment" });
    const old = this.facts.slice(0, -1);
    if (!story && old.length && r >= o.callback_from && r - this.last.callback >= o.callback_gap &&
        this.count.callback < o.callback_max && !m.some((x) => x.move === "ask_name"))
      m.push({ move: "callback", fact: old[0] });
    if (!story && r % o.quiet_question_every === 0 && !m.some((x) => x.move === "ask_name")) m.push({ move: "no_question" });
    return m;
  }

  prompt(moves) {
    const lines = moves.map((x) => ({
      ask_name: "Somewhere in this reply, warmly ask what their name is (once; if they'd rather not say, that's fine and you never ask again).",
      mirror: `Begin by softly echoing their last words, "${x.words}", as a gentle question, then let them go on.`,
      use_name: `Use their name, ${this.name}, once in this reply.`,
      compliment: "Include one short, sincere compliment about something they just said or did (their honesty, effort, kindness, a lovely way they put it, a good idea). Specific and true, about what they did, not what they are: never about looks, no 'smartest' or 'perfect'.",
      callback: `Link back, in a few words, to something they told you earlier: "${x.fact}".`,
      no_question: "This reply has no question: only say back what you heard, in a few words, and stop.",
    })[x.move]).filter(Boolean);
    return lines.length ? `For your next reply:\n- ${lines.join("\n- ")}\nStill one or two short sentences. Don't mention these notes.` : "";
  }

  said(text, moves = []) {
    const t = String(text || "");
    for (const x of moves) if (x.move in this.last && x.move !== "use_name") { this.last[x.move] = this.reply; if (x.move in this.count) this.count[x.move] += 1; }
    if (this.name && wordRe(this.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(t)) { this.last.name = this.reply; this.count.name += 1; }
    const asks = /\?/.test(t) && (this.lex.asks.test(t) || LANGS.en.lex.asks_name && wordRe(LANGS.en.lex.asks_name).test(t));
    this.askedLast = !this.name && (asks || moves.some((x) => x.move === "ask_name"));
    if (this.askedLast) this.nameAsked = true;
    this.reply += 1;
  }

  // ---------------------------------------------------------------------------------------------- the system prompt
  visit() {
    const lines = [TALK_RULES, "", "About this visit (kept up to date by the page; never read it out):"];
    lines.push(this.name ? `- Their name is ${this.name}. Use it now and then, not in every reply.`
      : this.declined ? "- They'd rather not say their name: don't ask again." : "- You don't know their name yet.");
    if (this.facts.length) lines.push(`- What they told you, in their own words: ${this.facts.map((f) => `"${f}"`).join("; ")}.`);
    if (this.cards.length) lines.push(`- Cards drawn so far: ${this.cards.join(", ")}.`);
    lines.push(`- When they say goodbye: thank them${this.name ? ` by name` : ""} and mention one thing they told you, warmly and briefly. Never ask them to stay.`);
    return lines.join("\n");
  }
}

// ------------------------------------------------------------------------------------------------ the quiet clock
// When nobody speaks, the character takes the lead, in steps, and the wait adapts to how long this listener takes
// to answer (spoken_engagement.md: a soft prompt after ~7 s, then one offer to pause or end; never left open for ever).
//   const q = new QuietClock(live.quiet);
//   q.herDone(now, { asked: true })          // she finished speaking (asked: her last line was a question)
//   q.userSpoke(now)                          // they started speaking: the clock stops and learns their pace
//   q.tick(now) -> null | "check_in" | "offer" | "reassure" | "end"
// check_in: her question went unanswered; offer: nothing pending, offer something (a card); reassure: still quiet
// after that, "no hurry"; end: a long silence after all that: a kind goodbye and the visit ends.
export const QUIET_DEFAULTS = {
  wait_s: 7,          // the first wait, before the clock knows the listener
  min_s: 6, max_s: 16, // the adapted wait stays in here
  pace: 1.8,          // the wait = their usual time to answer x pace + pad
  pad_s: 2,
  again: 1.6,         // the second step waits this much longer than the first
  end_s: 90,          // after the second step, this much more quiet ends the visit (0 = never)
};

export class QuietClock {
  constructor(opts = {}) {
    this.o = { ...QUIET_DEFAULTS, ...opts };
    this.since = null;       // quiet since (ms), null while someone speaks or a reply is on its way
    this.level = 0;          // steps taken in this silence
    this.asked = false;
    this.lat = [];           // their recent times to answer (s)
    this.herEnd = null;
  }

  wait() {
    const o = this.o;
    if (!this.lat.length) return o.wait_s;
    const s = [...this.lat].sort((a, b) => a - b), med = s[Math.floor(s.length / 2)];
    return Math.min(o.max_s, Math.max(o.min_s, med * o.pace + o.pad_s));
  }

  herDone(now, { asked = false, nudge = false } = {}) {
    this.since = now;
    this.herEnd = now;
    this.asked = asked;
    if (!nudge) this.level = 0;
  }

  userSpoke(now) {
    if (this.herEnd != null && this.since != null) {
      const s = (now - this.herEnd) / 1000;
      if (s > 0.2 && s < 60) this.lat = [...this.lat, s].slice(-5);
    }
    this.since = null;
    this.level = 0;
    this.herEnd = null;
  }

  busy() { this.since = null; }          // a reply is on its way, or a turn is being held

  tick(now) {
    if (this.since == null) return null;
    const quiet = (now - this.since) / 1000, w = this.wait();
    if (this.level === 0 && quiet >= w) { this.level = 1; this.since = null; return this.asked ? "check_in" : "offer"; }
    if (this.level === 1 && quiet >= w * this.o.again) { this.level = 2; this.since = null; return "reassure"; }
    if (this.level === 2 && this.o.end_s && quiet >= this.o.end_s) { this.level = 3; this.since = null; return "end"; }
    return null;
  }
}
