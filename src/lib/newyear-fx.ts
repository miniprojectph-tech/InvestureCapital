"use client";

/**
 * Fireworks for Pop 2027, drawn on a canvas: shells that rise and burst in 10
 * shapes, and a choreographer that fires them on the song's beats (from the
 * beat map the admin page made when the song was uploaded), switches the
 * Artlist clips on the bar and plays one of 5 endings. Used by the room
 * overlay and the admin "Preview show".
 */
import { ENDINGS, type BeatMap, type Ending, type EndingChoice, type FwKind } from "./newyear";

export type Palette = string[][];
type Particle = {
  x: number; y: number; px: number; py: number; vx: number; vy: number;
  /** life 1 → 0, and how much it loses per frame */
  l: number; d: number; c: string; r: number; g: number;
  /** drag per frame */
  dr: number;
  /** drawn as a streak (willow, kamuro, palm, waterfall) */
  tr?: boolean;
  /** twinkles (strobe, crackle) */
  st?: boolean;
  /** splits into 4 halfway (crossette) */
  sp?: boolean;
  /** "2027": flies to (tx, ty) for `fl` frames, holds `ho` frames, then falls */
  tx?: number; ty?: number; fl?: number; ho?: number;
};
type Shell = { x0: number; y0: number; x: number; y: number; t0: number; t1: number; size: number; pal: string[]; kind: FwKind };
type Curtain = { y: number; t0: number; t1: number };

const GOLD = ["#FFD27A", "#FFE9A8", "#F5B94A", "#FFF1C2"];
const pickOf = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

/** Particles and shells. Time is in ms on whatever clock the caller passes (song time during the show). */
export class Fx {
  parts: Particle[] = [];
  shells: Shell[] = [];
  curtains: Curtain[] = [];
  flash = 0;
  max = 3200;
  constructor(public w = 360, public h = 640) {}
  resize(w: number, h: number) { this.w = w; this.h = h; }
  private get k() { return Math.min(this.w, this.h) / 400; }
  private add(p: Omit<Particle, "px" | "py">) { if (this.parts.length < this.max) this.parts.push({ ...p, px: p.x, py: p.y }); }

  /** A shell that leaves the ground at `t0` and bursts at `t1` (its beat). */
  launch(t0: number, t1: number, size: number, pal: string[], x?: number, y?: number, kind: FwKind = Math.random() < 0.18 ? "ring" : "peony") {
    const tx = x ?? this.w * (0.12 + Math.random() * 0.76);
    const ty = y ?? this.h * (0.1 + Math.random() * 0.32);
    const fromCenter = kind === "fan" ? 0.12 : 0.55;
    this.shells.push({ x0: this.w / 2 + (tx - this.w / 2) * fromCenter, y0: this.h * 0.94, x: tx, y: ty, t0, t1, size, pal, kind });
  }

  /** A burst. `kind` true/false is the old ring/peony switch (balloon pops). */
  explode(x: number, y: number, size: number, pal: string[], kind: FwKind | boolean = false) {
    const kd: FwKind = kind === true ? "ring" : kind === false ? "peony" : kind;
    const k = this.k, base = 2.4 * size * k, R = (1.4 * size + 0.9) * k;
    const P = (a: number, sp: number, o: Partial<Particle> = {}) =>
      this.add({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, l: 1, d: 0.010 + Math.random() * 0.008, c: Math.random() < 0.28 ? pal[1] : pal[0], r: R, g: 0.035 * k, dr: 0.955, ...o });
    this.flash = Math.max(this.flash, 0.1 * size);
    switch (kd) {
      case "ring": {
        const n = Math.round(46 * size);
        for (let i = 0; i < n; i++) P((i / n) * 6.283, 3 * base);
        break;
      }
      case "willow": {
        const n = Math.round(80 * size);
        for (let i = 0; i < n; i++) P(Math.random() * 6.283, (1.1 + Math.random() * 1.2) * base * 0.85, { c: pickOf(GOLD), d: 0.0045 + Math.random() * 0.002, dr: 0.935, g: 0.02 * k, tr: true, r: R * 0.7 });
        break;
      }
      case "kamuro": {
        const n = Math.round(110 * size);
        for (let i = 0; i < n; i++) P(Math.random() * 6.283, (1.4 + Math.random() * 1.6) * base, { c: pickOf(GOLD), d: 0.004 + Math.random() * 0.0018, dr: 0.94, g: 0.026 * k, tr: true, r: R * 0.75 });
        this.flash = Math.max(this.flash, 0.16 * size);
        break;
      }
      case "palm": {
        const arms = 7, o = Math.random();
        for (let i = 0; i < arms; i++) {
          const a = o + (i / arms) * 6.283;
          for (let j = 0; j < 9; j++) P(a + (Math.random() - 0.5) * 0.08, (1.3 + j * 0.22) * base * 0.8, { c: j > 6 ? pal[1] : pal[0], r: R * 1.4, d: 0.009, dr: 0.95, tr: true });
        }
        break;
      }
      case "crossette": {
        for (let i = 0; i < 14; i++) P((i / 14) * 6.283, 2.6 * base, { sp: true, d: 0.02, r: R * 1.15 });
        break;
      }
      case "strobe": {
        const n = Math.round(72 * size);
        for (let i = 0; i < n; i++) P(Math.random() * 6.283, (0.3 + Math.random() * 0.9) * 2.6 * base, { st: true, c: Math.random() < 0.55 ? "#ffffff" : pal[1], d: 0.006 + Math.random() * 0.004, g: 0.018 * k, dr: 0.95, r: R * 0.8 });
        break;
      }
      case "heart": {
        const n = 84, s = 0.36 * base;
        for (let i = 0; i < n; i++) {
          const t = (i / n) * 6.283, hx = 16 * Math.sin(t) ** 3, hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
          this.add({ x, y, vx: hx * s, vy: hy * s, l: 1, d: 0.011, c: i % 3 ? pal[0] : pal[1], r: R, g: 0.008 * k, dr: 0.955 });
        }
        break;
      }
      case "salute": {
        this.flash = Math.max(this.flash, 0.45 * size);
        for (let i = 0; i < 40; i++) P(Math.random() * 6.283, (2.5 + Math.random() * 2) * base, { c: "#ffffff", d: 0.05, r: R * 1.1 });
        break;
      }
      case "comet":
      case "fan": {
        for (let i = 0; i < 24; i++) P(Math.random() * 6.283, (0.3 + Math.random() * 0.9) * base, { c: "#fff5d0", st: true, d: 0.03, r: R * 0.7 });
        break;
      }
      default: {
        const n = Math.round(70 * size);
        for (let i = 0; i < n; i++) P((i / n) * 6.283 + Math.random() * 0.08, (2 + Math.random() * 1.3) * base);
      }
    }
  }

  /** Small burst for a popped balloon. */
  pop(x: number, y: number, color: string) {
    this.explode(x, y, 0.55, [color, "#fff3cf"]);
  }

  /** Golden waterfall: a line of fountains pouring sparks from `t0` to `t1`. */
  curtain(y: number, t0: number, t1: number) { this.curtains.push({ y, t0, t1 }); }

  /** Sparks fly out from (x, y) and spell `str` in the sky, hold, then fall. */
  text(str: string, x: number, y: number) {
    if (typeof document === "undefined") return;
    const W = Math.max(1, Math.floor(this.w)), H = Math.max(1, Math.floor(this.h));
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const o = cv.getContext("2d"); if (!o) return;
    const fs = Math.min(W * 0.28, H * 0.16, 170);
    o.font = `900 ${fs}px system-ui, -apple-system, sans-serif`; o.textAlign = "center"; o.textBaseline = "middle"; o.fillStyle = "#fff";
    o.fillText(str, x, y);
    const d = o.getImageData(0, 0, W, H).data;
    let step = Math.max(3, Math.round(fs / 26));
    let pts: [number, number][] = [];
    for (;;) {
      pts = [];
      for (let yy = 0; yy < H; yy += step) for (let xx = 0; xx < W; xx += step) if (d[(yy * W + xx) * 4 + 3] > 128) pts.push([xx, yy]);
      if (pts.length <= 900 || step > 12) break;
      step += 1;
    }
    const k = this.k;
    this.flash = Math.max(this.flash, 0.3);
    for (const [tx, ty] of pts) {
      if (this.parts.length >= this.max + 900) break;
      this.parts.push({ x, y, px: x, py: y, vx: 0, vy: 0, l: 1, d: 0, c: Math.random() < 0.3 ? "#ffffff" : pickOf(GOLD), r: 1.6 * k, g: 0.03 * k, dr: 0.97, tx: tx + (Math.random() - 0.5) * 1.5, ty: ty + (Math.random() - 0.5) * 1.5, fl: 46 + Math.random() * 14, ho: 100 });
    }
  }

  /** Advance and draw. `t` is the shells' clock; particles move per frame (dt in ms). */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number) {
    const f = Math.min(3, dt / 16.7), k = this.k;
    this.shells = this.shells.filter((s) => {
      if (t >= s.t1) { this.explode(s.x, s.y, s.size, s.pal, s.kind); return false; }
      if (t < s.t0) return true;
      const q = (t - s.t0) / Math.max(1, s.t1 - s.t0), e = 1 - (1 - q) * (1 - q);
      const x = s.x0 + (s.x - s.x0) * e, y = s.y0 + (s.y - s.y0) * e;
      const comet = s.kind === "comet" || s.kind === "fan";
      ctx.globalAlpha = comet ? 1 : 0.85; ctx.strokeStyle = s.pal[1]; ctx.lineWidth = Math.max(comet ? 2.4 : 1.5, this.w / (comet ? 170 : 260));
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - (s.x - s.x0) * 0.05, y + this.h * (comet ? 0.07 : 0.035)); ctx.stroke();
      if (comet) this.add({ x, y, vx: (Math.random() - 0.5) * 0.6 * k, vy: (0.2 + Math.random() * 0.6) * k, l: 0.9, d: 0.045, c: "#ffe9b0", r: 0.9 * k, g: 0.01 * k, dr: 0.95 });
      return true;
    });
    // waterfall curtains
    this.curtains = this.curtains.filter((c) => {
      if (t >= c.t1) return false;
      if (t < c.t0) return true;
      const n = Math.round(9 * f);
      for (let i = 0; i < n; i++) this.add({ x: this.w * (0.06 + Math.random() * 0.88), y: c.y + (Math.random() - 0.5) * 3, vx: (Math.random() - 0.5) * 0.12 * k, vy: Math.random() * 0.4 * k, l: 1, d: 0.011 + Math.random() * 0.004, c: pickOf(GOLD), r: 1.1 * k, g: 0.04 * k, dr: 0.985, tr: true });
      ctx.globalAlpha = 0.55; ctx.fillStyle = "#FFE9A8"; ctx.fillRect(this.w * 0.06, c.y - 1, this.w * 0.88, 2);
      return true;
    });
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    this.parts = this.parts.filter((p) => p.l > 0);
    const born: Particle[] = [];
    for (const p of this.parts) {
      p.px = p.x; p.py = p.y;
      if (p.tx !== undefined && p.ty !== undefined && ((p.fl ?? 0) > 0 || (p.ho ?? 0) > 0)) {
        if ((p.fl ?? 0) > 0) { const e = 1 - Math.pow(0.88, f); p.x += (p.tx - p.x) * e; p.y += (p.ty - p.y) * e; p.fl = (p.fl ?? 0) - f; }
        else { p.ho = (p.ho ?? 0) - f; if (p.ho <= 0) { p.vx = (Math.random() - 0.5) * 0.5 * k; p.vy = Math.random() * 0.4 * k; p.d = 0.011; p.tr = true; } }
      } else {
        p.x += p.vx * f; p.y += p.vy * f;
        const drag = Math.pow(p.dr, f);
        p.vx *= drag; p.vy = p.vy * drag + p.g * 2.6 * f;
        p.l -= p.d * f;
        if (p.sp && p.l < 0.5) {
          p.sp = false; p.l = 0;
          const a0 = Math.atan2(p.vy, p.vx);
          for (let j = 0; j < 4; j++) { const a = a0 + 0.785 + j * 1.571, s = 1.8 * k; born.push({ x: p.x, y: p.y, px: p.x, py: p.y, vx: Math.cos(a) * s + p.vx * 0.3, vy: Math.sin(a) * s + p.vy * 0.3, l: 0.8, d: 0.022, c: Math.random() < 0.5 ? "#ffffff" : p.c, r: p.r * 0.8, g: p.g, dr: 0.95 }); }
          continue;
        }
      }
      let a = Math.max(0, p.l);
      if (p.st) a *= Math.random() < 0.45 ? 1 : 0.1;
      ctx.globalAlpha = a;
      if (p.tr) {
        ctx.strokeStyle = p.c; ctx.lineWidth = p.r * (0.5 + p.l * 0.6);
        ctx.beginPath(); ctx.moveTo(p.px, p.py); ctx.lineTo(p.x, p.y); ctx.stroke();
      } else {
        ctx.fillStyle = p.c;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.45 + p.l * 0.55), 0, 6.283); ctx.fill();
      }
    }
    for (const b of born) if (this.parts.length < this.max) this.parts.push(b);
    ctx.restore();
    ctx.globalAlpha = 1;
    if (this.flash > 0.01) { ctx.fillStyle = `rgba(255,240,210,${this.flash})`; ctx.fillRect(0, 0, this.w, this.h); this.flash *= Math.pow(0.86, f); } else this.flash = 0;
  }
  clear() { this.parts = []; this.shells = []; this.curtains = []; this.flash = 0; }
  /** The song ended: no more shells, and what is still in the air fades out within ~`ms`. */
  stop(ms = 450) {
    this.shells = []; this.curtains = [];
    const per = 16.7 / Math.max(50, ms);
    for (const p of this.parts) { p.fl = 0; p.ho = 0; p.d = Math.max(p.d, p.l * per); }
    this.flash = 0;
  }
}

/**
 * The show's script: which beats get shells (which shape, how big), when the
 * clips switch, and the ending. Built from a beat map, or a steady beat when
 * no song is uploaded. All times are in ms of song (file) time.
 */
export type Cue = {
  at: number; size: number; n: number; kind?: FwKind;
  /** colors for this cue instead of the song's */
  pal?: "gold" | "white" | "pink" | "rainbow";
  /** something that is not a shell: the waterfall (until `until`) or "2027" */
  special?: "curtain" | "text"; until?: number;
};
/** A clip change: `name` is the clip to show (null = hide the clips). */
export type ClipCut = { at: number; clip: number; name: string | null; opacity: number };
export type Script = { start: number; end: number; cues: Cue[]; cuts: ClipCut[]; beats: number[]; level: (t: number) => number; ending: Ending };

const NAMED: Record<NonNullable<Cue["pal"]>, Palette> = {
  gold: [["#FFD27A", "#FFF1C2"], ["#F5B94A", "#FFE9A8"]],
  white: [["#ffffff", "#fff6d8"], ["#e8ecff", "#ffffff"]],
  pink: [["#ff7ad9", "#ffd3f2"], ["#ff4f6d", "#ffc2cc"], ["#ff9fd0", "#fff0f8"]],
  rainbow: [["#ff5d73", "#ffc2cc"], ["#ffb347", "#ffe2b8"], ["#FFD27A", "#FFF1C2"], ["#3DD68C", "#c8f7df"], ["#6FA8FF", "#d6e5ff"], ["#b98cff", "#eadcff"], ["#ff7ad9", "#ffd3f2"]],
};

/** Small seeded random (same seed → same show order). */
function rng32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A round id (or any text) as a seed. */
export function seedOf(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

const QUIET: FwKind[] = ["fan", "comet", "peony", "strobe"];
const BUILD: FwKind[] = ["willow", "palm", "peony", "strobe", "ring"];
const LOUD: FwKind[] = ["crossette", "kamuro", "ring", "peony", "palm", "willow"];
const ALL: FwKind[] = ["peony", "ring", "willow", "palm", "crossette", "strobe", "kamuro", "comet"];

export function buildScript(o: {
  map: BeatMap | null; start: number; end: number; shift: number; bpm: number;
  /** clip names for this song, in any order (the show shuffles them) */
  clips: string[]; finale: boolean;
  /** the song's favorite shapes */
  style?: FwKind[];
  /** the admin's choice for this song */
  ending?: EndingChoice;
  /** same seed → same shapes, clips and ending (the round id); leave out for a fresh mix */
  seed?: number;
  /** song slot (APT. leans to hearts) */
  slot?: number | null;
}): Script {
  const start = o.start, end = o.end, shift = o.shift;
  const r = rng32(o.seed ?? Math.floor(Math.random() * 2 ** 32));
  const style = o.style?.length ? o.style : ALL;
  let beats: number[];
  let level: (t: number) => number;
  let strong: number[];
  if (o.map && o.map.beats.length > 8) {
    beats = o.map.beats.map((b) => b + shift).filter((b) => b >= start && b <= end);
    const en = o.map.energy, rate = o.map.rate || 4;
    level = (t) => { const i = Math.floor((t / 1000) * rate); return (en[Math.max(0, Math.min(en.length - 1, i))] ?? 128) / 255; };
    strong = (o.map.strong ?? []).map((b) => b + shift).filter((b) => b > start + 2000 && b < end - 6000);
  } else {
    // no song: a steady beat that builds like a song (intro, build, chorus, finale)
    const step = 60000 / (o.bpm || 124);
    beats = []; for (let t = start; t <= end; t += step) beats.push(t);
    const len = end - start;
    level = (t) => { const k = (t - start) / len; return k < 0.25 ? 0.25 : k < 0.5 ? 0.45 : 0.85; };
    strong = [start + len * 0.5];
  }

  // shapes: the song's favorites most of the time, never the same shape twice in a row
  let lastKind: FwKind | null = null;
  const pick = (pool: FwKind[]): FwKind => {
    const pref = style.filter((s) => pool.includes(s));
    for (let i = 0; i < 6; i++) {
      const src = pref.length && r() < 0.6 ? pref : pool;
      const kd = src[Math.floor(r() * src.length)];
      if (kd !== lastKind || i === 5) { lastKind = kd; return kd; }
    }
    return pool[0];
  };
  // clips: shuffled, no clip twice in a row, reshuffled each time round
  const names = o.clips.length ? o.clips : ["gold"];
  let order: number[] = [], oi = 0, lastClip = -1;
  const nextClip = (): number => {
    if (oi >= order.length) {
      order = names.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      if (order.length > 1 && order[0] === lastClip) [order[0], order[1]] = [order[1], order[0]];
      oi = 0;
    }
    lastClip = order[oi++];
    return lastClip;
  };

  const cues: Cue[] = [];
  const cuts: ClipCut[] = [];
  const finaleAt = end - Math.min(10_000, (end - start) * 0.2);
  // long songs build up to the finale over the last 25 s instead of jumping into it
  const rampAt = finaleAt - Math.min(25_000, (finaleAt - start) * 0.3);
  let sinceCut = 99, lastOp = 0, kind: FwKind = "peony";
  beats.forEach((b, i) => {
    if (b >= finaleAt) return;
    const lv = level(b);
    const downbeat = i % 4 === 0;
    if (i % 2 === 0) kind = pick(lv < 0.33 ? QUIET : lv < 0.6 ? BUILD : LOUD);
    const ramp = b >= rampAt ? (b - rampAt) / Math.max(1, finaleAt - rampAt) : 0;
    const grow = 1 + ramp * 0.25;
    if (lv < 0.33) { if (i % 2 === 0 || ramp > 0.4) cues.push({ at: b, size: 0.55 * grow, n: 1, kind }); }
    else if (lv < 0.6) cues.push({ at: b, size: (0.75 + lv * 0.3) * grow, n: downbeat ? 2 : 1, kind });
    else cues.push({ at: b, size: 1.05 * grow, n: downbeat ? 3 : 1, kind });
    if (ramp > 0.5 && r() < ramp) { const nb = beats[i + 1]; if (nb && nb < finaleAt) cues.push({ at: (b + nb) / 2, size: 0.8, n: 1, kind: pick(LOUD) }); }
    // clips: faint while it builds, full on loud parts, a new one every 2 bars on a downbeat
    const op = lv >= 0.55 || ramp > 0.6 ? 0.95 : lv >= 0.38 ? 0.5 : 0;
    sinceCut += 1;
    if (op === 0 && lastOp !== 0) { cuts.push({ at: b, clip: -2, name: null, opacity: 0 }); lastOp = 0; return; }
    if (op > 0 && downbeat && (sinceCut >= 8 || lastOp === 0 || Math.abs(op - lastOp) > 0.3)) {
      const c = nextClip(); cuts.push({ at: b, clip: c, name: names[c], opacity: op }); lastOp = op; sinceCut = 0;
    }
  });
  // big moments (chorus, drop): a volley and a clip change right on it
  const bigKinds = style.filter((s) => ["kamuro", "crossette", "ring", "palm", "heart", "willow", "strobe"].includes(s));
  for (const s of strong) {
    cues.push({ at: s, size: 1.35, n: 4, kind: bigKinds.length ? bigKinds[Math.floor(r() * bigKinds.length)] : "kamuro" });
    const c = nextClip(); cuts.push({ at: s, clip: c, name: names[c], opacity: 1 });
  }

  // the ending
  const flen = end - finaleAt;
  let ending: Ending;
  if (o.ending && o.ending !== "random") ending = o.ending;
  else {
    const w: [Ending, number][] = [["waterfall", 1], ["barrage", 1], ["text", 1.4], ["salute", 0.8], ["hearts", o.slot === 4 ? 3 : 0.4]];
    let x = r() * w.reduce((a, [, v]) => a + v, 0);
    ending = w.find(([, v]) => (x -= v) < 0)?.[0] ?? "barrage";
  }
  if (ending === "text" && flen < 5000) ending = "barrage";
  const last = Math.max(start, end - 1400);
  const fin = beats.filter((b) => b >= finaleAt && b < last);
  if (ending === "waterfall") {
    cues.push({ at: finaleAt, size: 1, n: 0, special: "curtain", until: end - 500 });
    fin.forEach((b, i) => cues.push(i % 2 === 0 ? { at: b, size: 1.1, n: 1, kind: "kamuro" } : { at: b, size: 0.8, n: 1, kind: "peony", pal: "gold" }));
    cues.push({ at: last, size: 1.4, n: 3, kind: "kamuro" });
  } else if (ending === "barrage") {
    const mix: FwKind[] = ["peony", "ring", "crossette", "palm"];
    fin.forEach((b, i) => {
      cues.push({ at: b, size: 1.05, n: 2, kind: mix[Math.floor(r() * mix.length)], pal: "rainbow" });
      const nb = fin[i + 1]; if (nb) cues.push({ at: (b + nb) / 2, size: 0.9, n: 1, kind: mix[Math.floor(r() * mix.length)], pal: "rainbow" });
    });
    cues.push({ at: last, size: 1.4, n: 7, kind: "peony", pal: "rainbow" });
  } else if (ending === "text") {
    const textAt = fin.find((b) => b >= end - 5200) ?? Math.max(finaleAt, end - 5200);
    fin.forEach((b, i) => {
      if (b < textAt) cues.push({ at: b, size: 1, n: 2, kind: i % 2 ? "peony" : "ring" });
      else if (i % 2 === 0 && b > textAt + 600) cues.push({ at: b, size: 0.6, n: 1, kind: "strobe", pal: "white" });
    });
    cues.push({ at: textAt, size: 1.3, n: 0, special: "text" });
    cues.push({ at: last, size: 1.1, n: 2, kind: "willow" });
  } else if (ending === "salute") {
    fin.forEach((b, i) => {
      cues.push({ at: b, size: 0.95, n: 1, kind: i % 2 ? "strobe" : "peony", pal: "white" });
      if (i % 4 === 0) cues.push({ at: b, size: 1.2, n: 1, kind: "salute" });
    });
    cues.push({ at: last, size: 1.4, n: 3, kind: "salute" });
    cues.push({ at: last, size: 1.2, n: 1, kind: "strobe", pal: "white" });
  } else {
    fin.forEach((b, i) => cues.push({ at: b, size: 1, n: 1, kind: i % 2 ? "ring" : "heart", pal: "pink" }));
    cues.push({ at: last, size: 1.25, n: 3, kind: "heart", pal: "pink" });
  }
  if (o.finale) {
    const e = ENDINGS.find((x) => x.id === ending) ?? ENDINGS[0];
    cuts.push({ at: finaleAt, clip: -1, name: e.clip, opacity: e.opacity });
  }
  cues.sort((a, b) => a.at - b.at);
  cuts.sort((a, b) => a.at - b.at);
  return { start, end, cues, cuts, beats, level, ending };
}

/** Plays a script: launches shells one beat ahead so they burst on the beat, and reports clip cuts. */
export class Choreo {
  private ci = 0;
  private ki = 0;
  private bi = 0;
  /** Where each cue's first shell bursts (0 left … 1 right), for the boom's stereo position. */
  private where = new Map<Cue, number>();
  private last = -Infinity;
  constructor(public script: Script, public palette: Palette) {}
  /** Song time moved (seek / late join): skip what already happened. */
  seek(t: number) {
    this.ci = this.script.cues.findIndex((c) => c.at - 450 > t); if (this.ci < 0) this.ci = this.script.cues.length;
    this.ki = this.script.cuts.findIndex((c) => c.at > t); if (this.ki < 0) this.ki = this.script.cuts.length;
    this.bi = this.script.cues.findIndex((c) => c.at > t); if (this.bi < 0) this.bi = this.script.cues.length;
    this.last = t;
  }
  private colors(c: Cue): string[] {
    const p = c.pal ? NAMED[c.pal] : this.palette;
    return p[Math.floor(Math.random() * p.length)];
  }
  /** Call every frame with the song time (ms). Returns the clip cut that just happened, if any; `onBoom` hears each burst as it lands. */
  tick(t: number, fx: Fx, onBoom?: (c: Cue, x: number) => void): ClipCut | null {
    if (t < this.last - 300 || t > this.last + 2000) this.seek(t);
    this.last = t;
    const lead = 420;
    const cues = this.script.cues;
    while (this.ci < cues.length && cues[this.ci].at - lead <= t) {
      const c = cues[this.ci++];
      if (c.special) continue;
      const kind = c.kind ?? "peony";
      if (kind === "fan") {
        // a fan of comets from the bottom middle
        this.where.set(c, 0.5);
        for (let j = -3; j <= 3; j++) fx.launch(c.at - lead, c.at + Math.abs(j) * 30, 0.7, this.colors(c), fx.w / 2 + j * fx.w * 0.07, fx.h * (0.42 + Math.random() * 0.18), "fan");
        continue;
      }
      const spread = kind === "heart" || kind === "comet";
      const n = kind === "heart" ? Math.min(2, c.n) : kind === "comet" ? Math.max(3, c.n) : c.n;
      for (let k = 0; k < n; k++) {
        const x = n > 1 && spread ? fx.w * (0.15 + (0.7 * (k + 0.5)) / n) : fx.w * (0.12 + Math.random() * 0.76);
        if (k === 0) this.where.set(c, x / Math.max(1, fx.w));
        const y = kind === "comet" ? fx.h * (0.14 + Math.random() * 0.22) : kind === "willow" || kind === "kamuro" ? fx.h * (0.1 + Math.random() * 0.18) : undefined;
        fx.launch(c.at - lead, c.at + k * 40, c.size, this.colors(c), x, y, kind === "peony" && Math.random() < 0.15 ? "ring" : kind);
      }
    }
    while (this.bi < cues.length && cues[this.bi].at <= t) {
      const c = cues[this.bi++];
      const late = t - c.at;
      if (c.special === "curtain" && late < 2000) fx.curtain(fx.h * 0.42, c.at, c.until ?? c.at + 6000);
      if (c.special === "text" && late < 600) fx.text("2027", fx.w / 2, fx.h * 0.34);
      if (late < 250) onBoom?.(c, this.where.get(c) ?? 0.5);
      this.where.delete(c);
    }
    let cut: ClipCut | null = null;
    const cuts = this.script.cuts;
    while (this.ki < cuts.length && cuts[this.ki].at <= t) cut = cuts[this.ki++];
    return cut;
  }
}
