// CardStage: a card (a tarot card, any picture with a name and a line) shown beside the character while it talks about
// it. Generic: a deck is {cards: {id: {name, numeral, modern, image, ...}}}.
//
//   const cards = new CardStage(stageEl, { url: (rel) => base + rel, side: "left" });
//   await cards.show(deck.cards.the_star);   // flips in, the name and its meaning in plain words under it
//   await cards.hide();                       // flips away
//
// The card turns in about its vertical axis (eased), a few gold sparkles go off, and while shown it floats gently.
const EASE = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

export class CardStage {
  constructor(stage, { url = (r) => r, side = "left", width = 0.2, gold = "#e8c37a", caption = true } = {}) {
    this.url = url;
    this.gold = gold;
    this.layer = Object.assign(document.createElement("div"), { className: "card-layer" });
    Object.assign(this.layer.style, { position: "absolute", inset: "0", pointerEvents: "none", perspective: "1400px" });
    this.box = Object.assign(document.createElement("div"), { className: "card-box" });
    Object.assign(this.box.style, { position: "absolute", top: "12%", width: `${width * 100}%`, [side]: "9%",
      opacity: "0", transformStyle: "preserve-3d", willChange: "transform, opacity", textAlign: "center" });
    this.img = Object.assign(document.createElement("img"), { alt: "", draggable: false });
    Object.assign(this.img.style, { position: "static", display: "block", width: "100%", height: "auto", aspectRatio: "2 / 3",
      objectFit: "cover", borderRadius: "6% / 4%", boxShadow: `0 0 0 1px ${gold}55, 0 1.2vw 3vw #0008, 0 0 2.4vw ${gold}33` });
    this.name = document.createElement("div");
    Object.assign(this.name.style, { marginTop: "4%", font: "600 clamp(14px, 1.45vw, 26px)/1.2 ui-rounded, system-ui, sans-serif",
      color: gold, letterSpacing: ".04em" });
    this.line = document.createElement("div");
    Object.assign(this.line.style, { marginTop: "2%", font: "clamp(11px, 1vw, 18px)/1.35 ui-rounded, system-ui, sans-serif",
      color: "#f4ecffcc" });
    this.box.append(this.img, ...(caption ? [this.name, this.line] : []));   // caption: the name and its plain meaning
    this.layer.append(this.box);
    stage.append(this.layer);
    this.current = null;
    this.t0 = performance.now();
    this._frame = this._frame.bind(this);
    requestAnimationFrame(this._frame);
  }

  async show(card) {
    if (this.current) await this.hide();
    this.current = card;
    if (card.image) {
      this.img.src = this.url(card.image);
      await this.img.decode?.().catch(() => {});
    } else {                                // no picture yet: a card face with its numeral
      const c = document.createElement("canvas"); c.width = 400; c.height = 600;
      const g = c.getContext("2d");
      g.fillStyle = "#2a1f4a"; g.fillRect(0, 0, 400, 600);
      g.strokeStyle = this.gold; g.lineWidth = 6; g.strokeRect(20, 20, 360, 560);
      g.fillStyle = this.gold; g.font = "600 120px Georgia, serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(card.numeral ?? "?", 200, 300);
      this.img.src = c.toDataURL();
    }
    this.name.textContent = card.numeral != null ? `${card.numeral} · ${card.name}` : card.name;
    this.line.textContent = card.modern || "";
    this._sparkles();
    await this._turn(90, 0, 0, 1, 900);
    this.t0 = performance.now();
  }

  async hide() {
    if (!this.current) return;
    this.current = null;
    await this._turn(0, -90, 1, 0, 600);
  }

  _turn(fromDeg, toDeg, fromA, toA, ms) {
    this.busy = true;
    return new Promise((done) => {
      const start = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - start) / ms), e = EASE(k);
        this.box.style.opacity = (fromA + (toA - fromA) * Math.min(1, e * 1.6)).toFixed(3);
        this.box.style.transform = `rotateY(${(fromDeg + (toDeg - fromDeg) * e).toFixed(2)}deg) scale(${(0.92 + 0.08 * (toA ? e : 1 - e)).toFixed(3)})`;
        if (k < 1) requestAnimationFrame(step); else { this.busy = false; done(); }
      };
      requestAnimationFrame(step);
    });
  }

  _sparkles() {
    const r = this.box.getBoundingClientRect(), L = this.layer.getBoundingClientRect();
    const cx = r.left - L.left + r.width / 2, cy = r.top - L.top + r.width * 0.75;
    for (let i = 0; i < 22; i++) {
      const d = document.createElement("i");
      const a = Math.random() * Math.PI * 2, dist = r.width * (0.4 + Math.random() * 0.6);
      Object.assign(d.style, { position: "absolute", left: `${cx}px`, top: `${cy}px`, width: "5px", height: "5px", borderRadius: "50%",
        background: this.gold, boxShadow: `0 0 8px ${this.gold}`, opacity: "1",
        transition: "transform 1100ms cubic-bezier(.2,.7,.2,1), opacity 1100ms ease-out" });
      this.layer.append(d);
      requestAnimationFrame(() => { d.style.transform = `translate(${Math.cos(a) * dist}px, ${Math.sin(a) * dist}px) scale(${0.3 + Math.random()})`; d.style.opacity = "0"; });
      setTimeout(() => d.remove(), 1200);
    }
  }

  _frame(now) {
    if (this.current && !this.busy) {      // a gentle float while shown
      const t = (now - this.t0) / 1000;
      this.box.style.transform = `translateY(${(Math.sin(t * 1.1) * 0.6).toFixed(3)}%) rotateZ(${(Math.sin(t * 0.7) * 0.6).toFixed(3)}deg)`;
    }
    requestAnimationFrame(this._frame);
  }
}
