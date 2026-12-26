"use client";

/**
 * Pop 2027 firework sounds for the show: one boom per burst as it lands,
 * placed left/right where it bursts, a crackle after the biggest ones, and a
 * dip in the song on drops/finale. Shared by the room overlay and the admin
 * preview so both sound the same.
 */
import { getSound, type SoundName } from "./sound";
import type { Cue } from "./newyear-fx";

export const NY_SOUNDS: SoundName[] = ["ny/launch", "ny/boom-big", "ny/boom-big-2", "ny/boom-big-3", "ny/boom-small", "ny/crackle", "ny/fizzle"];
const BIG: SoundName[] = ["ny/boom-big", "ny/boom-big-2", "ny/boom-big-3"];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

/** Returns the per-burst handler for Choreo.tick. `duck` dips the song on the biggest bursts. */
export function showBoomer(duck: () => void): (c: Cue, x: number) => void {
  getSound().warm(NY_SOUNDS);
  let lastBoom = 0;
  return (c, x) => {
    const t = performance.now();
    if (c.size < 1.3 && t - lastBoom < 150) return;
    lastBoom = t;
    const s = getSound(), rate = 0.92 + Math.random() * 0.16, pan = (x - 0.5) * 1.3;
    if (c.size >= 1.3) {
      s.play(pick(BIG), { bus: "ny", volume: 0.65, rate, pan });
      duck();
      s.play("ny/crackle", { bus: "ny", volume: 0.7, pan: pan * 0.6, delay: 0.35 + Math.random() * 0.2 });
    } else if (c.size >= 1) {
      s.play(pick(BIG), { bus: "ny", volume: 0.45, rate, pan });
      if (Math.random() < 0.3) s.play("ny/crackle", { bus: "ny", volume: 0.4, pan, delay: 0.4 });
    } else s.play("ny/boom-small", { bus: "ny", volume: 0.25 + c.size * 0.25, rate, pan });
  };
}

/** Dip an <audio> element for a moment, the way a real bang drowns everything out. */
export function duckAudio(a: HTMLAudioElement, volume: () => number, stillOn: () => boolean) {
  const t0 = performance.now();
  a.volume = volume() * 0.55;
  const step = () => { if (!stillOn()) return; const k = Math.min(1, (performance.now() - t0) / 450); a.volume = volume() * (0.55 + 0.45 * k); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
