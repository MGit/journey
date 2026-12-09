// Languages for the live app: what each one needs, and a detector for the listener's turns. Plain logic (node-testable).
//
//   const lang = detectLanguage("je m'appelle Maya et j'ai peur", ["en", "fr"])   // -> "fr" (or null: can't tell)
//   asksFor("can you speak French?", ["en", "fr"])                                  // -> "fr" (a request to switch)
//   LANGS.fr.tts        "French": the voice server's language (Qwen3-TTS), sent as session audio.output.language
//   LANGS.fr.reply      the system prompt's language line
//   LANGS.fr.lex        talk.js's word lists (trailing words, fillers, name phrases, distress, backchannel ...)
//   LANGS.fr.ui         the page's few on-screen lines
//
// The switch rule (app.js): a turn in a language we can tell, that is supported (live.json "languages") and is not the
// current one, becomes the language of everything: the replies (system prompt), the voice (TTS language), the
// conversation behaviours' word lists and the on-screen hints. Speech recognition (Voxtral) and the end-of-turn model
// (Smart Turn v3) are multilingual and need nothing.

const L = "\\p{L}";
// a word in a regex, with Unicode letter boundaries (JS \b is ASCII-only: it fails next to é, è, ç)
export const wordRe = (alts, flags = "iu") => new RegExp(`(?<![${L}'])(?:${alts})(?![${L}])`, flags);
export const words = (t) => String(t || "").toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}'\s-]/gu, " ").split(/\s+/).filter(Boolean);

export const LANGS = {
  en: {
    name: "English", tts: "English",
    reply: "Language: speak English.",
    stop: ["the", "and", "you", "is", "are", "i", "it", "to", "of", "what", "my", "me", "that", "this", "with", "have",
           "do", "not", "was", "in", "for", "but", "so", "about", "can", "how", "your", "yes", "hello", "hi", "thanks",
           "please", "don't", "i'm", "it's", "we", "they", "be", "just", "like", "know", "think", "want"],
    strong: ["hello", "thanks", "please", "hi", "english"],
    ask: /\b(speak|talk|in|switch to|back to)\s+english\b|\benglish,? please\b|en anglais|parle[rz]?(-vous)?\s+anglais/i,
    lex: {
      trailing: ["and", "so", "but", "because", "cause", "um", "uh", "er", "erm", "like", "or", "then", "which", "that",
                 "if", "when", "with", "the", "a", "an", "my", "to", "of", "is", "was", "i", "you", "well"],
      short_hold: ["so"],                        // a fading "so" is often a hand-over: a shorter wait
      filler: ["um", "uh", "er", "erm", "like", "you", "know", "i", "guess", "mean", "just", "really", "so", "well", "and",
               "but", "or", "the", "a", "an", "it", "is", "was", "to", "of", "that", "this", "kind", "sort"],
      not_names: ["a", "an", "the", "not", "so", "very", "really", "just", "fine", "good", "ok", "okay", "here", "worried",
                  "scared", "sad", "happy", "tired", "sorry", "sure", "well", "great", "bad", "nervous", "excited", "going",
                  "trying", "looking", "feeling", "thinking", "doing", "from", "in", "at", "on", "new", "back", "done", "yes",
                  "no", "hi", "hello", "hey", "my", "name", "is", "it's", "its", "um", "uh", "oh", "call", "me", "called", "i",
                  "i'm", "im", "and", "but", "nobody", "nothing", "anonymous", "secret", "rather", "dont", "don't", "prefer",
                  "pass", "nope", "maybe"],
      name_says: "my name is|my name's|name's|call me|i am called|i'm called|they call me",   // a name, asked or not
      name_answers: "it's|i am|i'm|im",                                                        // a name only if she asked
      asks_name: "name|call you|who are you",
      self_critical: "(?:i'?m|i am|i feel)\\s+(?:so\\s+)?(?:stupid|dumb|useless|ugly|worthless|a failure|bad at|not good enough|hopeless)|my fault|i hate (?:myself|me)",
      distress: "sad|scared|afraid|frightened|worried|anxious|lonely|alone|cry|crying|cried|hurt|hurts|upset|angry|miss|missing|died|dead|sick|ill|bullied|hate",
      backchannel: ["yeah", "yes", "yep", "mm", "mmm", "hmm", "mhm", "uh", "huh", "um", "ok", "okay", "right", "sure", "oh",
                    "ah", "wow", "aha"],
    },
    ui: {
      start: (who) => `click or press space to talk to ${who}`, tap: (who) => `tap to talk to ${who}`,
      back: "click or press space to call them back · Esc for the other characters", tap_back: "tap to call them back",
      offline: (who) => `${who} can't talk right now. Please come back a little later.`,
    },
  },
  fr: {
    name: "French", tts: "French",
    reply: "Langue : la personne parle français. Réponds uniquement en français, un français naturel et chaleureux (dis « vous » sauf si elle te tutoie). Garde les balises de ton en anglais (<neutral>, <tender> ...) au début de chaque phrase. Si elle repasse à l'anglais, réponds en anglais.",
    stop: ["le", "la", "les", "et", "est", "je", "j'ai", "tu", "vous", "il", "elle", "un", "une", "des", "du", "de", "que",
           "qui", "pas", "ne", "c'est", "mon", "ma", "mes", "moi", "pour", "dans", "avec", "sur", "mais", "oui", "non",
           "bonjour", "merci", "suis", "es", "êtes", "fait", "ça", "très", "aussi", "comment", "pourquoi", "quoi", "on",
           "nous", "au", "aux", "j'aime", "m'appelle", "parle", "veux", "peux"],
    strong: ["bonjour", "bonsoir", "salut", "merci", "français", "francais", "oui", "m'appelle"],
    ask: /\b(speak|talk|in|switch to)\s+french\b|en fran[çc]ais|parle[rz]?(-vous)?\s+fran[çc]ais/i,
    lex: {
      trailing: ["et", "mais", "parce", "que", "qu'", "donc", "alors", "euh", "heu", "ben", "bah", "pis", "puis", "ou", "avec",
                 "de", "du", "des", "le", "la", "les", "un", "une", "mon", "ma", "mes", "je", "j'", "qui", "quand", "si",
                 "comme", "enfin", "genre", "c'est", "est", "à", "au", "pour"],
      short_hold: ["donc", "alors", "bref"],
      filler: ["euh", "heu", "ben", "bah", "genre", "enfin", "bon", "alors", "donc", "quoi", "tu", "sais", "vraiment", "juste",
               "et", "mais", "ou", "le", "la", "les", "un", "une", "de", "du", "des", "c'est", "ça", "je", "j'ai", "est",
               "à", "au", "en", "que", "qui"],
      not_names: ["un", "une", "le", "la", "pas", "très", "vraiment", "juste", "bien", "content", "contente", "fatigué",
                  "fatiguée", "triste", "inquiet", "inquiète", "désolé", "désolée", "là", "ici", "nouveau", "nouvelle", "oui",
                  "non", "bonjour", "salut", "bonsoir", "moi", "mon", "nom", "est", "c'est", "euh", "ben", "oh", "ah",
                  "personne", "rien", "secret", "préfère", "prefere", "plutôt", "joker", "peut-être", "et", "mais", "ça",
                  "sûr", "sur", "en", "de", "du"],
      name_says: "je m'appelle|mon nom est|mon nom c'est|appelle-moi|appelez-moi|on m'appelle|moi,? c'est",
      name_answers: "c'est|je suis|moi",
      asks_name: "nom|t'appelles|vous appelez|appelles-tu|appelez-vous|qui êtes-vous|qui es-tu",
      self_critical: "je suis (?:tellement |trop |vraiment )?(?:nul|nulle|bête|idiot|idiote|stupide|moche|nulle part)|c'est (?:de )?ma faute|je me déteste|je suis un échec",
      distress: "triste|peur|inquiet|inquiète|angoisse|angoissé|angoissée|seul|seule|pleure|pleurer|pleuré|mal|blessé|blessée|fâché|fâchée|colère|manque|mort|morte|malade|harcelé|harcelée|déteste",
      backchannel: ["ouais", "oui", "mm", "mmm", "hmm", "d'accord", "ok", "okay", "ah", "oh", "hein", "ben", "bah", "euh",
                    "voilà", "exact", "carrément", "wow"],
    },
    ui: {
      start: (who) => `cliquez ou appuyez sur espace pour parler à ${who}`, tap: (who) => `touchez pour parler à ${who}`,
      back: "cliquez ou appuyez sur espace pour la rappeler · Échap pour les autres personnages", tap_back: "touchez pour la rappeler",
      offline: (who) => `${who} ne peut pas parler pour le moment. Revenez un peu plus tard.`,
    },
  },
};

// Which supported language is this turn in? null when it can't tell (too short, a name, "ok", a tie).
export function detectLanguage(text, supported = Object.keys(LANGS)) {
  const w = words(text);
  if (!w.length) return null;
  const score = {};
  for (const code of supported) {
    const g = LANGS[code];
    if (!g) continue;
    let s = 0;
    for (const x of w) {
      if (g.stop.includes(x)) s += 1;
      if (g.strong.includes(x)) s += 1.5;
    }
    if (code === "fr" && /[éèêàùçœâîôû]/i.test(text)) s += 1;      // French letters (names aside, rare in English)
    score[code] = s;
  }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [best, s1] = ranked[0] || [];
  const s2 = ranked[1]?.[1] ?? 0;
  if (!best || s1 < 2 || s1 < 2 * s2) return null;               // two clear signs, and twice the runner-up's
  return best;
}

// "can you speak French?", "en anglais s'il vous plaît": a request for a language, in any language
export function asksFor(text, supported = Object.keys(LANGS)) {
  return supported.find((code) => LANGS[code]?.ask.test(String(text || ""))) || null;
}
