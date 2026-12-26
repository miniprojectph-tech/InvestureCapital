"use client";

/**
 * The show song in the Community Room. Everyone hears the same moment: the
 * position is the time since the show started (server clock) plus the trimmed
 * start. Phones allow sound only after a tap, so until then the player is
 * "blocked" and the show pill offers Play music; the fireworks run on time
 * either way. The member's speaker switch (game sounds) mutes it.
 *
 * Autoplay: the first tap / key press anywhere on the page "unlocks" the
 * player's audio element (a silent blip), so every later show starts by itself.
 * A show that is waiting for that first tap starts on any tap, not only on
 * the Play music button. No browser lets a page make sound before any tap.
 */
import { useEffect, useState } from "react";
import { getSound } from "./sound";

type State = "off" | "playing" | "blocked";

/** A tiny silent WAV, played once on the first tap to unlock the element (iPhone needs this). */
function silentWav(): string {
  const n = 800, b = new ArrayBuffer(44 + n), v = new DataView(b);
  const w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, "data"); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  let bin = ""; new Uint8Array(b).forEach((x) => { bin += String.fromCharCode(x); });
  return `data:audio/wav;base64,${btoa(bin)}`;
}

class ShowPlayer {
  state: State = "off";
  key: string | null = null;
  private a: HTMLAudioElement | null = null;
  private volume = 0.7;
  private want = 0; // where the song should be (s) when play() starts
  private wantAt = 0;
  private listeners = new Set<() => void>();
  private unlocked = false;
  private busy = false;
  constructor() {
    if (typeof window === "undefined") return;
    // any real tap or key press: unlock once, and start a show that is waiting for it
    const onGesture = () => {
      if (this.state === "blocked" && this.key) { getSound().ensure(); void this.play(); }
      else if (!this.unlocked && !this.key) this.unlock();
    };
    for (const ev of ["pointerup", "touchend", "keydown", "click"]) window.addEventListener(ev, onGesture, { capture: true, passive: true });
  }
  /** Play a silent blip on this element during a tap, so later play() calls are allowed without one. */
  private unlock() {
    const a = this.el();
    if (this.key || this.unlocked) return;
    this.unlocked = true;
    a.muted = true; a.src = silentWav();
    a.play().then(() => { if (!this.key) { a.pause(); a.removeAttribute("src"); a.load(); } }).catch(() => { this.unlocked = false; }).finally(() => { a.muted = false; });
  }
  subscribe(l: () => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  private set(s: State) { if (this.state !== s) { this.state = s; this.listeners.forEach((l) => l()); } }

  private el(): HTMLAudioElement {
    if (!this.a) { this.a = new Audio(); this.a.preload = "auto"; }
    return this.a;
  }
  /** The song's position right now (s), or null when it isn't playing. */
  time(): number | null {
    const a = this.a;
    return a && this.state === "playing" && !a.paused && a.readyState >= 2 ? a.currentTime : null;
  }

  /** Start (or keep) the song for this show at `pos` seconds. */
  start(key: string, url: string, pos: number, volumePct: number) {
    this.volume = Math.min(1, Math.max(0.05, volumePct / 100));
    this.want = pos; this.wantAt = performance.now();
    if (this.key === key && this.state !== "off") return;
    this.key = key;
    const a = this.el();
    a.muted = false;
    if (a.src !== url) a.src = url;
    a.volume = this.volume;
    this.set("blocked");
    void this.play();
  }
  private async play() {
    const a = this.a;
    if (!a || !this.key || this.busy) return;
    this.busy = true;
    try {
      const seek = () => { try { a.currentTime = this.want + (performance.now() - this.wantAt) / 1000; } catch { /* not seekable yet */ } };
      if (a.readyState >= 1) seek(); else a.addEventListener("loadedmetadata", seek, { once: true });
      await a.play();
      if (!this.key) { a.pause(); return; }
      this.unlocked = true;
      this.set("playing");
    } catch { this.set("blocked"); } finally { this.busy = false; }
  }
  /** Keep in step with the show clock: re-seek when the song drifts more than a third of a second. */
  sync(pos: number) {
    const a = this.a;
    if (!a || this.state !== "playing" || a.readyState < 2) return;
    if (Math.abs(a.currentTime - pos) > 0.35) { try { a.currentTime = pos; } catch { /* ignore */ } }
  }
  tap() { getSound().ensure(); void this.play(); }
  /** A big boom: dip the song for a moment, the way a real bang drowns everything out. */
  duck() {
    const a = this.a;
    if (!a || this.state !== "playing") return;
    const v = this.volume, t0 = performance.now();
    a.volume = v * 0.55;
    const step = () => { const k = Math.min(1, (performance.now() - t0) / 450); if (this.state !== "playing") return; a.volume = v * (0.55 + 0.45 * k); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  stop(fadeMs = 1200) {
    const a = this.a;
    this.key = null;
    this.set("off");
    if (!a) return;
    const from = a.volume, t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / Math.max(1, fadeMs));
      a.volume = Math.max(0, from * (1 - k));
      if (k < 1 && this.state === "off") requestAnimationFrame(step);
      else if (this.state === "off") { a.pause(); a.removeAttribute("src"); a.load(); }
    };
    requestAnimationFrame(step);
  }
}

let player: ShowPlayer | null = null;
export function showMusic(): ShowPlayer { if (!player) player = new ShowPlayer(); return player; }

export function useShowMusic() {
  const [, force] = useState(0);
  useEffect(() => {
    const p = showMusic(); const s = getSound();
    const l = () => force((n) => n + 1);
    const un = p.subscribe(l); s.listeners.add(l);
    return () => { un(); s.listeners.delete(l); };
  }, []);
  return { state: showMusic().state, soundOn: getSound().local };
}
