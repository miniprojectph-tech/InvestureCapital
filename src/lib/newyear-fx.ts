"use client";

/**
 * Fireworks for Pop 2027, drawn on a canvas: shells that rise and burst, and
 * a choreographer that fires them on the song's beats (from the beat map the
 * admin page made when the song was uploaded) and switches the Artlist clips
 * on the bar. Used by the room overlay and the admin "Preview show".
 */
import type { BeatMap } from "./newyear";

export type Palette = string[][];
type Particle = { x: number; y: number; vx: number; vy: number; l: number; d: number; c: string; r: number; g: number };
type Shell = { x0: number; y0: number; x: number; y: number; t0: number; t1: number; size: number; pal: string[]; ring: boolean };

/** Particles and shells. Time is in ms on whatever clock the caller passes (song time during the show). */
export class Fx {
  parts: Particle[] = [];
  shells: Shell[] = [];
  flash = 0;
  max = 2200;
  constructor(public w = 360, public h = 640) {}
  resize(w: number, h: number) { this.w = w; this.h = h; }
  /** A shell that leaves the ground at `t0` and bursts at `t1` (its beat). */
  launch(t0: number, t1: number, size: number, pal: string[], x?: number, y?: number) {
    const tx = x ?? this.w * (0.12 + Math.random() * 0.76);
    const ty = y ?? this.h * (0.1 + Math.random() * 0.32);
    this.shells.push({ x0: this.w / 2 + (tx - this.w / 2) * 0.55, y0: this.h * 0.92, x: tx, y: ty, t0, t1, size, pal, ring: Math.random() < 0.18 });
  }
  explode(x: number, y: number, size: number, pal: string[], ring = false) {
    const k = Math.min(this.w, this.h) / 400;
    const n = Math.round((ring ? 46 : 70) * size);
    this.flash = Math.max(this.flash, 0.1 * size);
    for (let i = 0; i < n && this.parts.length < this.max; i++) {
      const a = (i / n) * 6.283 + Math.random() * 0.08;
      const sp = (ring ? 3 : 2 + Math.random() * 1.3) * 2.4 * size * k;
      this.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, l: 1, d: 0.010 + Math.random() * 0.008, c: Math.random() < 0.28 ? pal[1] : pal[0], r: (1.4 * size + 0.9) * k, g: 0.035 * k });
    }
  }
  /** Small burst for a popped balloon. */
  pop(x: number, y: number, color: string) {
    this.explode(x, y, 0.55, [color, "#fff3cf"]);
  }
  /** Advance and draw. `t` is the shells' clock; particles move per frame (dt in ms). */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number) {
    const f = Math.min(3, dt / 16.7);
    this.shells = this.shells.filter((s) => {
      if (t >= s.t1) { this.explode(s.x, s.y, s.size, s.pal, s.ring); return false; }
      if (t < s.t0) return true;
      const k = (t - s.t0) / Math.max(1, s.t1 - s.t0), e = 1 - (1 - k) * (1 - k);
      const x = s.x0 + (s.x - s.x0) * e, y = s.y0 + (s.y - s.y0) * e;
      ctx.globalAlpha = 0.85; ctx.strokeStyle = s.pal[1]; ctx.lineWidth = Math.max(1.5, this.w / 260);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - (s.x - s.x0) * 0.05, y + this.h * 0.035); ctx.stroke();
      return true;
    });
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    this.parts = this.parts.filter((p) => p.l > 0);
    for (const p of this.parts) {
      p.x += p.vx * f; p.y += p.vy * f;
      const drag = Math.pow(0.955, f);
      p.vx *= drag; p.vy = p.vy * drag + p.g * 2.6 * f;
      p.l -= p.d * f;
      ctx.globalAlpha = Math.max(0, p.l);
      ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.45 + p.l * 0.55), 0, 6.283); ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    if (this.flash > 0.01) { ctx.fillStyle = `rgba(255,240,210,${this.flash})`; ctx.fillRect(0, 0, this.w, this.h); this.flash *= Math.pow(0.86, f); } else this.flash = 0;
  }
  clear() { this.parts = []; this.shells = []; this.flash = 0; }
  /** The song ended: no more shells, and what is still in the air fades out within ~`ms`. */
  stop(ms = 450) {
    this.shells = [];
    const per = 16.7 / Math.max(50, ms);
    for (const p of this.parts) p.d = Math.max(p.d, p.l * per);
    this.flash = 0;
  }
}

/**
 * The show's script: which beats get shells (and how big), when the clips
 * switch, and the finale. Built from a beat map, or a steady 124 BPM beat when
 * no song is uploaded. All times are in ms of song (file) time.
 */
export type Cue = { at: number; size: number; n: number };
export type ClipCut = { at: number; clip: number; opacity: number };
export type Script = { start: number; end: number; cues: Cue[]; cuts: ClipCut[]; beats: number[]; level: (t: number) => number };

export function buildScript(o: { map: BeatMap | null; start: number; end: number; shift: number; bpm: number; clips: number; finale: boolean }): Script {
  const start = o.start, end = o.end, shift = o.shift;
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
  const cues: Cue[] = [];
  const cuts: ClipCut[] = [];
  const finaleAt = end - Math.min(10_000, (end - start) * 0.2);
  let clip = 0, sinceCut = 99, lastOp = 0;
  beats.forEach((b, i) => {
    const lv = level(b);
    const downbeat = i % 4 === 0;
    if (b >= finaleAt) {
      cues.push({ at: b, size: 1 + Math.random() * 0.3, n: 2 });
      const next = beats[i + 1];
      if (next) cues.push({ at: (b + next) / 2, size: 0.9, n: 1 });
    } else if (lv < 0.33) { if (i % 2 === 0) cues.push({ at: b, size: 0.55, n: 1 }); }
    else if (lv < 0.6) cues.push({ at: b, size: 0.75 + lv * 0.3, n: downbeat ? 2 : 1 });
    else cues.push({ at: b, size: 1.05, n: downbeat ? 3 : 1 });
    // clips: faint while it builds, full on loud parts, a new one every 2 bars on a downbeat
    const op = b >= finaleAt ? 1 : lv >= 0.55 ? 0.95 : lv >= 0.38 ? 0.5 : 0;
    sinceCut += 1;
    if (o.finale && b >= finaleAt && lastOp !== 2) { cuts.push({ at: b, clip: -1, opacity: 1 }); lastOp = 2; sinceCut = 0; return; }
    if (b >= finaleAt) return;
    if (op === 0 && lastOp !== 0) { cuts.push({ at: b, clip: -2, opacity: 0 }); lastOp = 0; return; }
    if (op > 0 && downbeat && (sinceCut >= 8 || lastOp === 0 || Math.abs(op - lastOp) > 0.3)) {
      cuts.push({ at: b, clip: clip++ % Math.max(1, o.clips), opacity: op }); lastOp = op; sinceCut = 0;
    }
  });
  // big moments (chorus, drop): a volley and a clip change right on it
  for (const s of strong) {
    cues.push({ at: s, size: 1.35, n: 4 });
    cuts.push({ at: s, clip: clip++ % Math.max(1, o.clips), opacity: 1 });
  }
  cues.push({ at: Math.max(start, end - 1400), size: 1.4, n: 7 }); // the last bang, its sparks gone by the end
  cues.sort((a, b) => a.at - b.at);
  cuts.sort((a, b) => a.at - b.at);
  return { start, end, cues, cuts, beats, level };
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
  /** Call every frame with the song time (ms). Returns the clip cut that just happened, if any; `onBoom` hears each burst as it lands. */
  tick(t: number, fx: Fx, onBoom?: (c: Cue, x: number) => void): ClipCut | null {
    if (t < this.last - 300 || t > this.last + 2000) this.seek(t);
    this.last = t;
    const lead = 420;
    const cues = this.script.cues;
    while (this.ci < cues.length && cues[this.ci].at - lead <= t) {
      const c = cues[this.ci++];
      for (let k = 0; k < c.n; k++) {
        const x = fx.w * (0.12 + Math.random() * 0.76);
        if (k === 0) this.where.set(c, x / Math.max(1, fx.w));
        fx.launch(c.at - lead, c.at + k * 40, c.size, this.palette[Math.floor(Math.random() * this.palette.length)], x);
      }
    }
    while (this.bi < cues.length && cues[this.bi].at <= t) { const c = cues[this.bi++]; if (t - c.at < 250) onBoom?.(c, this.where.get(c) ?? 0.5); this.where.delete(c); }
    let cut: ClipCut | null = null;
    const cuts = this.script.cuts;
    while (this.ki < cuts.length && cuts[this.ki].at <= t) cut = cuts[this.ki++];
    return cut;
  }
}
