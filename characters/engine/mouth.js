// Talking mouths, the Mitt way (Mitt2DEngine-Voice app/dev/sprite/MouthQuantizer.ts, docs/port/sprite-character.md).
//
//   const meter = new VoiceMeter(analyserNode);          // the voice's loudness as 0..1 (attack / release envelope)
//   const q = new MouthQuantizer(face.quantizer);         // 0..1 -> mouth level 0..N-1 (closed .. wide)
//   each frame: player.setMouth(q.update(meter.read(dt), dt));
//
// The quantizer: (1) contrast pushes the value away from its recent average, so each syllable peaks and dips instead of
// hanging half open; (2) thresholds with a hysteresis margin, so a value at a boundary doesn't flap; (3) a minimum hold,
// so no drawing shows for less than a frame of the drawings' clock; (4) a step limit, so the mouth passes through the
// in-betweens instead of snapping from closed to wide.

export class MouthQuantizer {
  constructor({ thresholds = [0.12, 0.35, 0.6], hysteresis = 0.04, minHoldSeconds = 0.083, contrast = 0,
                contrastSeconds = 0.25, maxStep = Infinity } = {}) {
    Object.assign(this, { thresholds, hysteresis, minHoldSeconds, contrast, contrastSeconds, maxStep });
    this.reset();
  }

  reset() { this.level = 0; this.held = Infinity; this.average = 0; }

  update(value, dt) {
    this.held += dt;
    let v = value;
    if (this.contrast) {
      this.average += (v - this.average) * (1 - Math.exp(-dt / Math.max(this.contrastSeconds, 1e-3)));
      v = Math.min(Math.max(v + this.contrast * (v - this.average), 0), 1);
    }
    let target = this.level;
    while (target < this.thresholds.length && v > this.thresholds[target] + this.hysteresis) target++;
    while (target > 0 && v < this.thresholds[target - 1] - this.hysteresis) target--;
    if (target !== this.level && this.held >= this.minHoldSeconds) {
      const step = this.maxStep ?? Infinity;
      this.level += Math.max(-step, Math.min(step, target - this.level));
      this.held = 0;
    }
    return this.level;
  }
}

// The loudness of whatever goes through an AnalyserNode, as 0..1: RMS in dB mapped from floorDb..ceilDb, then an
// attack / release envelope (Mitt's 0.06 s / 0.1 s).
export class VoiceMeter {
  constructor(analyser, { floorDb = -50, ceilDb = -12, attack = 0.06, release = 0.1 } = {}) {
    Object.assign(this, { analyser, floorDb, ceilDb, attack, release });
    this.buf = new Float32Array(analyser.fftSize);
    this.value = 0;
  }

  read(dt) {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const x of this.buf) sum += x * x;
    const db = 10 * Math.log10(sum / this.buf.length + 1e-12);
    const raw = Math.min(1, Math.max(0, (db - this.floorDb) / (this.ceilDb - this.floorDb)));
    const tc = raw > this.value ? this.attack : this.release;
    this.value += (raw - this.value) * (1 - Math.exp(-dt / tc));
    return this.value;
  }
}

// A damped spring (PD control) for smooth motion: acceleration = kp (target - x) - kd v, with kp and kd from a natural
// frequency (hz) and a damping ratio (1 = critical: no overshoot; 0.7 = a soft overshoot that reads as weight).
// Semi-implicit Euler, sub-stepped so a slow frame never blows it up.
export class Spring {
  constructor({ hz = 1, damping = 0.75, x = 0 } = {}) {
    const w = 2 * Math.PI * hz;
    this.kp = w * w;
    this.kd = 2 * damping * w;
    this.x = x;
    this.v = 0;
  }

  step(target, dt) {
    const n = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = this.kp * (target - this.x) - this.kd * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

// Mitt's talk bend (sprite.json clips.talk), on twos: kept for reference; the player now sways with Spring.
export const TALK_BEND = [[0, 1], [1.2, 0.992], [2.2, 0.986], [2.6, 0.99], [2.0, 1.0], [0.8, 1.008], [-0.6, 1.012],
  [-1.6, 1.006], [-2.0, 0.996], [-1.4, 0.99], [-0.6, 0.995], [0, 1]];
