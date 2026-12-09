// PropStage: pictures beside the character, each with its own small state machine (props.json of an experience).
//
//   const props = new PropStage(stageEl, { spec, url: (rel) => "/files/peter-pan/" + rel });
//   await props.play("neverland_map", "appear");     // hidden -> shown, with the transition's effect
//   await props.play("neverland_map", "disappear");  // shown -> hidden
//   props.reset();                                   // every prop back to its start state
//
// spec: {"region": {x, y, w, h} (fractions of the stage), "props": {id: {image, region?, start, states: {hidden,
// shown: {idle: {motion: "drift", amplitude, period_s}}}, transitions: {name: {from, to, effect, duration_s}}}}}.
// Effects: sparkle-in, brush-out, fade. The edges always fade into the wall (a soft elliptical mask).

const EASE = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

export class PropStage {
  constructor(stage, { spec, url }) {
    this.spec = spec;
    this.url = url;
    this.layer = Object.assign(document.createElement("div"), { className: "prop-layer" });
    Object.assign(this.layer.style, { position: "absolute", inset: "0", pointerEvents: "none", overflow: "hidden" });
    stage.append(this.layer);
    this.items = {};
    for (const [id, p] of Object.entries(spec.props)) {
      const r = p.region || spec.region;
      const box = document.createElement("div");
      Object.assign(box.style, { position: "absolute", left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`,
        height: `${r.h * 100}%`, opacity: "0", willChange: "opacity, transform, filter",
        WebkitMaskImage: "radial-gradient(ellipse at center, #000 55%, transparent 72%)",
        maskImage: "radial-gradient(ellipse at center, #000 55%, transparent 72%)" });
      const img = Object.assign(document.createElement("img"), { src: url(p.image), alt: p.label || id, draggable: false });
      Object.assign(img.style, { width: "100%", height: "100%", objectFit: "contain", mixBlendMode: "multiply" });
      box.append(img);
      this.layer.append(box);
      this.items[id] = { box, img, spec: p, state: p.start || "hidden", t0: performance.now() };
    }
    this._frame = this._frame.bind(this);
    requestAnimationFrame(this._frame);
  }

  state(id) { return this.items[id]?.state; }

  reset() {
    for (const it of Object.values(this.items)) {
      it.state = it.spec.start || "hidden";
      it.busy = false;
      this._apply(it, it.state === "shown" ? 1 : 0, {});
    }
  }

  async play(id, name, { effect } = {}) {
    const it = this.items[id];
    const tr = it?.spec.transitions?.[name];
    if (!it || !tr || it.busy) return false;
    if (it.state !== tr.from) return false;            // the state machine: only from the right state
    it.busy = true;
    const fx = effect || tr.effect || "fade", ms = (tr.duration_s || 0.8) * 1000, into = tr.to === "shown";
    if (fx === "sparkle-in") this._sparkles(it);
    await new Promise((done) => {
      const start = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - start) / ms), e = EASE(k);
        this._apply(it, into ? e : 1 - e, { fx, k: into ? 1 - e : e });
        k < 1 ? requestAnimationFrame(step) : done();
      };
      requestAnimationFrame(step);
    });
    it.state = tr.to;
    it.busy = false;
    it.t0 = performance.now();
    return true;
  }

  // amount: 0 hidden .. 1 shown; o.k: how far into the effect (for blur / wipe)
  _apply(it, amount, { fx = "fade", k = 0 }) {
    const s = it.box.style;
    s.opacity = amount.toFixed(3);
    if (fx === "sparkle-in") {
      s.filter = `blur(${(k * 10).toFixed(1)}px)`;
      s.transform = `scale(${(0.9 + 0.1 * amount).toFixed(3)})`;
      s.transformOrigin = "100% 40%";                 // grows from the side nearest the character
    } else if (fx === "brush-out") {
      s.filter = `blur(${(k * 8).toFixed(1)}px)`;
      s.transform = `translate(${(-k * 14).toFixed(1)}%, ${(-k * 6).toFixed(1)}%) skewX(${(k * 8).toFixed(1)}deg)`;
    } else {
      s.filter = "none";
      s.transform = "none";
    }
  }

  _sparkles(it) {
    const r = it.box.getBoundingClientRect(), L = this.layer.getBoundingClientRect();
    const cx = r.right - L.left - r.width * 0.15, cy = r.top - L.top + r.height * 0.45;
    for (let i = 0; i < 18; i++) {
      const d = document.createElement("i");
      const a = Math.random() * Math.PI * 2, dist = 30 + Math.random() * Math.min(r.width, r.height) * 0.45;
      Object.assign(d.style, { position: "absolute", left: `${cx}px`, top: `${cy}px`, width: "5px", height: "5px",
        borderRadius: "50%", background: "#3a3d44", boxShadow: "0 0 6px #3a3d44", opacity: "0.9",
        transition: "transform 900ms cubic-bezier(.2,.7,.2,1), opacity 900ms ease-out" });
      this.layer.append(d);
      requestAnimationFrame(() => {
        d.style.transform = `translate(${Math.cos(a) * dist}px, ${Math.sin(a) * dist}px) scale(${0.4 + Math.random()})`;
        d.style.opacity = "0";
      });
      setTimeout(() => d.remove(), 1000);
    }
  }

  _frame(now) {
    for (const it of Object.values(this.items)) {
      const idle = it.spec.states?.[it.state]?.idle;
      if (!it.busy && it.state === "shown" && idle?.motion === "drift") {
        const ph = ((now - it.t0) / 1000 / (idle.period_s || 6)) * Math.PI * 2;
        const a = (idle.amplitude || 0.004) * 100;
        it.box.style.transform = `translate(${(Math.sin(ph * 0.5) * a).toFixed(3)}%, ${(Math.sin(ph) * a).toFixed(3)}%)`;
        it.box.style.filter = "none";
      }
    }
    requestAnimationFrame(this._frame);
  }
}
