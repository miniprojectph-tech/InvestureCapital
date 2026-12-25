"use client";

/**
 * Finds the beats of a show song in the admin's browser, before it uploads:
 * the kick/bass line gives the beat (so singing on top doesn't confuse it),
 * the song's known tempo narrows the search, and loudness marks the quiet
 * parts and the big moments (chorus, drop). Nothing leaves the browser except
 * the result, which is saved as newyear_music/{slot}.
 */

export type Analysis = { duration: number; bpm: number; beats: number[]; strong: number[]; energy: number[]; rate: number; peaks: number[] };

const SR = 11025;
const HOP = 256; // ≈ 23 ms

async function render(buf: AudioBuffer, lowpass: number | null): Promise<Float32Array> {
  const len = Math.ceil(buf.duration * SR);
  const off = new OfflineAudioContext(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = buf;
  if (lowpass) {
    const f = off.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = lowpass; f.Q.value = 0.7;
    const f2 = off.createBiquadFilter(); f2.type = "lowpass"; f2.frequency.value = lowpass; f2.Q.value = 0.7;
    src.connect(f); f.connect(f2); f2.connect(off.destination);
  } else src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return out.getChannelData(0);
}

const quantile = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

export async function analyzeSong(file: File, bpmHint: number, onStep?: (s: string) => void): Promise<Analysis> {
  onStep?.("Reading the song…");
  const data = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const buf = await ctx.decodeAudioData(data);
  const duration = buf.duration;

  onStep?.("Listening for the beat…");
  const bass = await render(buf, 150);
  const full = await render(buf, null);
  const n = Math.floor(bass.length / HOP);

  // bass energy per hop, and its rises (onsets)
  const e = new Float32Array(n);
  for (let k = 0; k < n; k++) { let s = 0; for (let j = k * HOP, m = j + HOP; j < m; j++) s += bass[j] * bass[j]; e[k] = Math.log1p(s * 100); }
  const on = new Float32Array(n);
  for (let k = 3; k < n; k++) on[k] = Math.max(0, e[k] - (e[k - 1] + e[k - 2] + e[k - 3]) / 3);
  const onMax = quantile(Array.from(on), 0.99) || 1;
  for (let k = 0; k < n; k++) on[k] = Math.min(1, on[k] / onMax);

  // tempo near the original's (±8%, also half/double), then the grid offset that hits the most onsets
  const hopSec = HOP / SR;
  let best = { score: -1, period: 0, phase: 0, bpm: bpmHint };
  const tries: number[] = [];
  for (let b = bpmHint * 0.92; b <= bpmHint * 1.08; b += 0.1) tries.push(b);
  for (const bpm of tries) {
    const period = 60 / bpm / hopSec;
    for (let ph = 0; ph < period; ph += 1) {
      let s = 0;
      for (let t = ph; t < n; t += period) { const i = Math.round(t); s += on[i] + 0.5 * (on[i - 1] ?? 0) + 0.5 * (on[i + 1] ?? 0); }
      if (s > best.score) best = { score: s, period, phase: ph, bpm };
    }
  }

  // beats on the grid, each nudged to the strongest onset within ±2 hops
  const beats: number[] = [];
  for (let t = best.phase; t < n; t += best.period) {
    const i = Math.round(t);
    let bi = i, bv = on[i] ?? 0;
    for (let d = -2; d <= 2; d++) { const v = on[i + d] ?? 0; if (v > bv * 1.15) { bv = v; bi = i + d; } }
    beats.push(Math.round(bi * hopSec * 1000));
  }

  onStep?.("Finding the big moments…");
  // loudness 4 times a second, 0–255 (95th percentile = 255)
  const rate = 4;
  const win = Math.floor(SR / rate);
  const rms: number[] = [];
  for (let j = 0; j + win <= full.length; j += win) { let s = 0; for (let k = j; k < j + win; k++) s += full[k] * full[k]; rms.push(Math.sqrt(s / win)); }
  const top = quantile(rms, 0.95) || 1;
  const energy = rms.map((v) => Math.max(0, Math.min(255, Math.round((v / top) * 255))));

  // big moments: the first bar of a loud stretch after quieter bars
  const barE: number[] = [];
  const barAt: number[] = [];
  for (let i = 0; i + 4 <= beats.length; i += 4) {
    const a = Math.floor((beats[i] / 1000) * rate), b = Math.max(a + 1, Math.floor((beats[i + 4 - 1] / 1000) * rate) + 1);
    let s = 0; for (let k = a; k < b; k++) s += energy[k] ?? 0;
    barE.push(s / (b - a)); barAt.push(beats[i]);
  }
  const thr = quantile(barE, 0.7);
  const strong: number[] = [];
  for (let i = 2; i < barE.length; i++) {
    if (barE[i] >= thr && (barE[i - 1] + barE[i - 2]) / 2 < thr * 0.85 && (!strong.length || barAt[i] - strong[strong.length - 1] > 20_000)) strong.push(barAt[i]);
  }

  // a small picture of the wave for the admin page (200 bars)
  const peaks: number[] = [];
  const per = Math.max(1, Math.floor(full.length / 200));
  for (let i = 0; i < 200; i++) { let m = 0; for (let k = i * per, end = Math.min(full.length, k + per); k < end; k += 8) m = Math.max(m, Math.abs(full[k])); peaks.push(Math.round(m * 100)); }

  return { duration, bpm: Math.round(best.bpm * 10) / 10, beats, strong: strong.slice(0, 12), energy, rate, peaks };
}
