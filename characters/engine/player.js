import { Spring } from "./mouth.js";

// SpritePlayer: plays a sprite character's state machine (graph.json) on a stage element.
// Reusable outside the studio: give it the graph and a function that turns an asset path into a URL.
//
//   const p = new SpritePlayer(stageEl, { graph, url: (rel) => "/files/peter-pan/" + rel, autoFidgets: true });
//   p.goto("stand"); await p.play("take_off"); p.outgoing();   // cue transitions from the current state
//   p.setTalking(true);   // chain random loops of group "talk" (while the character speaks)
//   p.spans = { stand_shrug: [1.0, 2.7] };   // play only these parts of the clips (timeline.json "spans")
//   p.setMouth(level); p.setSpeech(true);    // a talking face (state "face"): mouth level 0..N-1, talk bend on
//
// Faces (Mitt's layers, tools/studio/sprite/face.py): a state whose "face" names a face.json gets its overlays (one
// mouth per level, closed eyes) laid on its still, in the still's pixels. setMouth picks the mouth (web/mouth.js turns
// the voice into a level), blinks come by themselves, and while setSpeech(true) the pose sways: a tilt about the
// state's talk_bend.origin and a little squash, each a damped spring (PD control) chasing a target that wanders while
// the character speaks and returns to rest when it stops, so the sway accelerates and settles instead of stepping.
// A transition with "cut": true switches poses at once (no clip).
//
// Keyed clips (characters on chroma green; the live build, tools/studio/sprite/clips.py): a transition with "alpha"
// {box, frame} is an mp4 with the premultiplied colour on top and the alpha below, drawn through WebGL into a canvas
// over the frame's box. With "still_over" [y0, y1] (frame px) the still stays on screen above y0 (faded out by y1) and
// keeps its face and sway, so a clip that only moves the lower body (a smoke tail) can play while the character talks.
//
// Idle states show their still; "hover" bobs it up and down (amplitude = fraction of the frame height). A clip
// starts with the bob eased back to its centre, so the clip's first frame meets the still. Auto transitions (loops
// with trigger "auto") play by themselves every every_s seconds. A piece with no asset yet is simulated: a card
// with its name for its duration, so the graph can be walked before everything exists.

export class SpritePlayer {
  constructor(stage, { graph, url, autoFidgets = true, onChange = () => {} }) {
    this.stage = stage;
    this.url = url;
    this.onChange = onChange;
    this.autoFidgets = autoFidgets;
    this.imgs = {};            // one <img> per state, decoded ahead, so a still never pops in half-loaded
    this.video = Object.assign(document.createElement("video"), { muted: true, playsInline: true, preload: "auto" });
    this.video.style.visibility = "hidden";
    this.card = Object.assign(document.createElement("div"), { className: "placeholder" });
    this.card.style.display = "none";
    this.bar = Object.assign(document.createElement("div"), { className: "bar" });
    stage.replaceChildren(this.video, this.card, this.bar);
    this.state = null;
    this.spans = {};           // transition id -> [start, end] s: play only that part (the part that moves)
    this.busy = null;          // the transition playing, if any
    this.bob = 1;              // bob strength, eased to 0 before a clip
    this.t0 = performance.now();
    this.timer = null;
    this.faces = {};           // state id -> { el, overlays: {name: img}, spec }
    this.mouth = 0;
    this.speech = false;
    this.blinkUntil = 0;
    this.sway = new Spring({ hz: 0.9, damping: 0.75 });    // degrees of tilt
    this.nod = new Spring({ hz: 1.6, damping: 0.8 });      // vertical squash (fraction)
    this.swayTarget = 0;
    this.nodUntil = 0;         // listenNod(): a small nod while the other person pauses mid-thought
    this.nextSway = 0;
    this.lastFrame = performance.now();
    this.nextBlink = performance.now() + 2500;
    this.overStill = null;     // [y0, y1] while a clip plays under the still (its "still_over")
    this.setGraph(graph);
    this._frame = this._frame.bind(this);
    requestAnimationFrame(this._frame);
  }

  _stills(graph) {
    for (const [id, s] of Object.entries(graph.states)) {
      if (!s.asset || this.imgs[id]?.dataset.src === this.url(s.asset)) continue;
      this.imgs[id]?.remove();
      // a pose = its still (and its face overlays, if any) in one box, so the bob and the bend move them together
      const pose = document.createElement("div");
      pose.className = "pose";
      Object.assign(pose.style, { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, visibility: "hidden" });
      const img = Object.assign(document.createElement("img"), { alt: "", draggable: false, decoding: "sync" });
      img.src = this.url(s.asset);
      pose.dataset.src = img.src;
      pose.append(img);
      this.stage.insertBefore(pose, this.video);
      img.decode?.().catch(() => {});
      this.imgs[id] = pose;
      pose.still = img;
      if (s.face) this._loadFace(id, s.face, pose);
    }
  }

  async _loadFace(id, rel, pose) {
    try {
      const href = new URL(this.url(rel), location.href);
      const spec = await (await fetch(href)).json();
      const overlays = {};
      for (const [name, file] of Object.entries(spec.files)) {
        const img = Object.assign(document.createElement("img"), { alt: "", draggable: false, decoding: "sync", src: new URL(file, href).href });
        img.className = "face";
        Object.assign(img.style, { position: "absolute", right: "auto", bottom: "auto", objectFit: "fill", visibility: "hidden", pointerEvents: "none" });
        img.decode?.().catch(() => {});
        pose.append(img);
        overlays[name] = img;
      }
      this.faces[id] = { pose, overlays, spec, rect: "" };
    } catch (e) { console.warn(`face for ${id}: ${e.message}`); }
  }

  /** The mouth level, 0 (closed) .. levels-1 (wide), for the face of the current pose. */
  setMouth(level) { this.mouth = Math.max(0, Math.round(level || 0)); }

  /** While the character speaks: the talk bend runs (faces only). */
  setSpeech(on) { this.speech = !!on; if (!on) this.mouth = 0; }

  setGraph(graph) {
    this._stills(graph);
    this.graph = graph;
    if (this.state && !graph.states[this.state]) this.state = null;
    if (!this.busy) this.goto(this.state || graph.start, { quiet: true });
  }

  outgoing(state = this.state) {
    return Object.entries(this.graph.transitions).filter(([, t]) => t.from === state).map(([id, t]) => ({ id, ...t }));
  }

  goto(state, { quiet = false } = {}) {
    const s = this.graph.states[state];
    if (!s) return;
    this.state = state;
    this.t0 = performance.now();
    this.bob = 1;
    this._showStill(state, s);
    this._schedule();
    if (!quiet) this.onChange(this);
  }

  async play(tid) {
    const t = this.graph.transitions[tid];
    if (!t || this.busy) return;
    if (t.from !== this.state) this.goto(t.from, { quiet: true });
    if (t.cut) { this.goto(t.to); return; }       // a pose cut: no clip (the poses are registered on one canvas)
    this.busy = tid;
    clearTimeout(this.timer);
    this.onChange(this);
    await this._settleBob();
    if (t.asset) await this._playClip(t);
    else await this._simulate(t);
    this.busy = null;
    this.goto(t.to);
  }

  // a listening nod (a face's squash spring): when the other person pauses but isn't finished, like an "mm-hm"
  listenNod() { if (performance.now() > this.nodUntil + 1750) this.nodUntil = performance.now() + 260; }   // one per 2 s at most

  setAutoFidgets(on) {
    this.autoFidgets = on;
    this._schedule();
  }

  destroy() {
    clearTimeout(this.timer);
    this.dead = true;
  }

  // ------------------------------------------------------------------ internals
  _showStill(state, s) {
    const next = this.imgs[state];
    if (next) next.style.visibility = "visible";            // the still goes up first, then the clip's video and the old still leave
    for (const img of Object.values(this.imgs)) if (img !== next) img.style.visibility = "hidden";
    this.cur = next || null;
    this.card.style.display = "none";
    this.video.style.visibility = "hidden";
    if (this.keyed) this.keyed.canvas.style.visibility = "hidden";
    this.overStill = null;
    for (const p of Object.values(this.imgs)) p.style.maskImage = p.style.webkitMaskImage = "";
    if (!s.empty && !s.asset) this._card(s.label, "no pose yet");
  }

  _card(title, sub) {
    this.card.replaceChildren(Object.assign(document.createElement("b"), { textContent: title }), document.createTextNode(sub));
    this.card.style.display = "grid";
  }

  setTalking(on) {
    this.talking = on;
    this._schedule();
  }

  _schedule() {
    clearTimeout(this.timer);
    if (this.busy) return;
    if (this.talking) {   // while speaking: talk gestures one after another, never the same twice in a row
      const talk = this.outgoing().filter((t) => t.group === "talk" && t.id !== this.lastTalk);
      const pool = talk.length ? talk : this.outgoing().filter((t) => t.group === "talk");
      if (pool.length) {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        this.lastTalk = pick.id;
        this.timer = setTimeout(() => this.play(pick.id), (0.2 + Math.random() * 1.0) * 1000);
        return;
      }
    }
    if (!this.autoFidgets) return;
    const autos = this.outgoing().filter((t) => t.trigger === "auto");
    if (!autos.length) return;
    const pick = autos[Math.floor(Math.random() * autos.length)];
    const [lo, hi] = pick.every_s || [8, 20];
    this.timer = setTimeout(() => this.play(pick.id), (lo + Math.random() * (hi - lo)) * 1000);
  }

  _settleBob() {
    const s = this.graph.states[this.state];
    if (!s || s.idle?.motion !== "hover") return Promise.resolve();
    return new Promise((done) => {
      const start = performance.now(), from = this.bob;
      const step = (now) => {
        const k = Math.min(1, (now - start) / 300);
        this.bob = from * (1 - k);
        k < 1 ? requestAnimationFrame(step) : done();
      };
      requestAnimationFrame(step);
    });
  }

  _playClip(t) {
    return new Promise((done) => {
      const v = this.video;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        v.onended = v.onerror = v.oncanplay = v.ontimeupdate = v.onseeked = null;
        v.pause();
        this.keyedClip = null;
        this.bar.style.width = "0";
        done();
      };
      const span = this.spans[this.busy];
      const show = () => {
        // the video replaces the still only once its first frame is on screen (no blank frame in between)
        const swap = () => {
          if (finished) return;
          if (t.alpha) {
            this._drawKeyed(t);
            this.keyed.canvas.style.visibility = "visible";
            if (t.still_over && this.cur) this._maskStill(t);
            else if (this.cur) this.cur.style.visibility = "hidden";
          } else {
            v.style.visibility = "visible";
            if (this.cur) this.cur.style.visibility = "hidden";
          }
          this.card.style.display = "none";
        };
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(swap); else v.addEventListener("playing", swap, { once: true });
        v.play().catch(finish);
      };
      v.oncanplay = () => {
        v.oncanplay = null;
        if (span && span[0] > 0.02) { v.onseeked = () => { v.onseeked = null; show(); }; v.currentTime = span[0]; }
        else show();
      };
      v.ontimeupdate = span ? () => { if (v.currentTime >= span[1]) { v.ontimeupdate = null; finish(); } } : null;
      v.onended = finish;
      v.onerror = () => { this._card(t.label, "clip failed to load"); setTimeout(finish, 1200); };
      if (t.alpha) this._keyedSetup(t);
      v.src = this.url(t.asset);
      v.load();
      this._progress = () => span ? (v.currentTime - span[0]) / (span[1] - span[0]) : (v.duration ? v.currentTime / v.duration : 0);
    });
  }

  // ------------------------------------------------------------------ keyed clips (colour over alpha, WebGL)
  _keyedSetup(t) {
    if (!this.keyed) {
      const canvas = Object.assign(document.createElement("canvas"), { className: "keyed" });
      Object.assign(canvas.style, { position: "absolute", visibility: "hidden", pointerEvents: "none" });
      this.stage.prepend(canvas);                       // under the stills: a still_over clip shows below the still
      const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
      const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; };
      const prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x, -p.y) * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }"));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, "precision mediump float; varying vec2 uv; uniform sampler2D v;" +
        "void main(){ vec3 c = texture2D(v, vec2(uv.x, uv.y * 0.5)).rgb; float a = texture2D(v, vec2(uv.x, 0.5 + uv.y * 0.5)).r;" +
        " gl_FragColor = vec4(min(c, vec3(a)), a); }"));
      gl.linkProgram(prog);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "p");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                              [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
        gl.texParameteri(gl.TEXTURE_2D, k, val);
      this.keyed = { canvas, gl };
    }
    const [, , w, h] = t.alpha.box;
    Object.assign(this.keyed.canvas, { width: w, height: h });
    this.keyed.gl.viewport(0, 0, w, h);
    this.keyedClip = t;
    this._placeKeyed(t);
  }

  _fit(frame) {
    // the frame's displayed rect in the stage (object-fit: contain, as the stills)
    const [W, H] = frame, cw = this.stage.clientWidth, ch = this.stage.clientHeight;
    const k = Math.min(cw / W, ch / H);
    return { k, ox: (cw - W * k) / 2, oy: (ch - H * k) / 2 };
  }

  _placeKeyed(t) {
    const { k, ox, oy } = this._fit(t.alpha.frame), [x, y, w, h] = t.alpha.box;
    Object.assign(this.keyed.canvas.style, { left: `${ox + x * k}px`, top: `${oy + y * k}px`, width: `${w * k}px`, height: `${h * k}px` });
  }

  _drawKeyed(t) {
    const v = this.video, gl = this.keyed?.gl;
    if (!gl || v.readyState < 2) return;
    this._placeKeyed(t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _maskStill(t) {
    // the still shows above y0 and fades out by y1 (frame px), in the pose box's own pixels
    const { k, oy } = this._fit(t.alpha.frame), ch = this.cur.clientHeight || 1;
    const [y0, y1] = t.still_over, a = ((oy + y0 * k) / ch) * 100, b = ((oy + y1 * k) / ch) * 100;
    this.cur.style.maskImage = this.cur.style.webkitMaskImage = `linear-gradient(to bottom, #000 ${a.toFixed(2)}%, transparent ${b.toFixed(2)}%)`;
    this.overStill = t.still_over;
  }

  _layoutFace(face) {
    // the overlays in the still's displayed rect (object-fit: contain inside the pose box)
    const img = this.cur.still, W = img.naturalWidth, H = img.naturalHeight;
    const cw = this.cur.clientWidth, ch = this.cur.clientHeight;
    if (!W || !cw) return;
    const key = `${W}x${H}@${cw}x${ch}`;
    if (face.rect === key) return;
    face.rect = key;
    const k = Math.min(cw / W, ch / H), ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
    const [sw, sh] = face.spec.still_size || [W, H], f = W / sw;   // box in the face's still pixels -> this still's
    const [bx, by, bw, bh] = face.spec.box;
    for (const el of Object.values(face.overlays))
      Object.assign(el.style, { left: `${ox + bx * f * k}px`, top: `${oy + by * f * k}px`, width: `${bw * f * k}px`, height: `${bh * f * k}px` });
  }

  _simulate(t) {
    this._card(t.label, `no clip yet · ${t.duration_s} s`);
    if (this.cur) this.cur.style.visibility = "hidden";
    const start = performance.now(), ms = (t.duration_s || 3) * 1000;
    this._progress = () => Math.min(1, (performance.now() - start) / ms);
    return new Promise((done) => setTimeout(() => { this.bar.style.width = "0"; done(); }, ms));
  }

  _frame(now) {
    if (this.dead) return;
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const s = this.graph.states[this.state];
    let y = 0;
    if (s && s.idle?.motion === "hover") {   // while a clip starts, this.bob eases to 0 (the still hides after)
      const h = this.stage.clientHeight;
      y = Math.sin(((now - this.t0) / 1000 / (s.idle.period_s || 3)) * Math.PI * 2) * (s.idle.amplitude || 0.012) * h * this.bob;
    }
    let bend = "";
    const face = this.faces[this.state];
    if (face && this.cur && (!this.busy || this.overStill)) {
      this._layoutFace(face);
      // the sway: PD springs chasing targets; while speaking the tilt target wanders (a new one every 0.5-1.3 s) and
      // the squash follows how open the mouth is (a nod on the stressed syllables); when quiet both go to rest
      const tb = s.talk_bend || {}, amp = (tb.scale ?? 0.6) * 2.6;      // Mitt's bend reached 2.6 degrees
      if (this.speech && now > this.nextSway) {
        this.swayTarget = (Math.random() * 2 - 1) * amp;
        this.nextSway = now + 500 + Math.random() * 800;
      }
      if (!this.speech) this.swayTarget = 0;
      const top = face.spec.levels.length - 1 || 1;
      const angle = this.sway.step(this.swayTarget, dt);
      const listening = !this.speech && now < this.nodUntil ? -0.006 * (tb.scale ?? 0.6) : 0;
      const squash = this.nod.step(this.speech ? -0.008 * (tb.scale ?? 0.6) * (this.mouth / top) : listening, dt);
      if (Math.abs(angle) > 0.005 || Math.abs(squash) > 0.0001) {
        bend = ` rotate(${angle.toFixed(3)}deg) scaleY(${(1 + squash).toFixed(5)})`;
        const [ox, oy] = tb.origin || [0.5, 0.92];
        this.cur.style.transformOrigin = `${ox * 100}% ${oy * 100}%`;
      }
      if (now > this.nextBlink) { this.blinkUntil = now + (face.spec.blink_s || 0.15) * 1000;
        const [lo, hi] = face.spec.blink_every_s || [2.5, 6]; this.nextBlink = now + (lo + Math.random() * (hi - lo)) * 1000; }
      const levels = face.spec.levels, mouth = levels[Math.min(this.mouth, levels.length - 1)];
      for (const [name, img] of Object.entries(face.overlays)) {
        const on = name === mouth || (name === face.spec.blink && now < this.blinkUntil);
        img.style.visibility = on ? "inherit" : "hidden";
      }
    }
    if (this.cur) this.cur.style.transform = (y ? `translateY(${y.toFixed(2)}px)` : "") + bend;
    if (this.busy && this.keyedClip) this._drawKeyed(this.keyedClip);
    if (this.busy && this._progress) this.bar.style.width = `${(this._progress() * 100).toFixed(1)}%`;
    requestAnimationFrame(this._frame);
  }
}
