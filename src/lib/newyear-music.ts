"use client";

/**
 * The show song in the Community Room. Everyone hears the same moment: the
 * position is the time since the show started (server clock) plus the trimmed
 * start. Phones allow sound only after a tap, so until then the player is
 * "blocked" and the show pill offers Play music; the fireworks run on time
 * either way. The member's speaker switch (game sounds) mutes it.
 */
import { useEffect, useState } from "react";
import { getSound } from "./sound";

type State = "off" | "playing" | "blocked";

class ShowPlayer {
  state: State = "off";
  key: string | null = null;
  private a: HTMLAudioElement | null = null;
  private volume = 0.7;
  private want = 0; // where the song should be (s) when play() starts
  private wantAt = 0;
  private listeners = new Set<() => void>();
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
    if (a.src !== url) a.src = url;
    a.volume = this.volume;
    this.set("blocked");
    void this.play();
  }
  private async play() {
    const a = this.a;
    if (!a || !this.key) return;
    try {
      const seek = () => { try { a.currentTime = this.want + (performance.now() - this.wantAt) / 1000; } catch { /* not seekable yet */ } };
      if (a.readyState >= 1) seek(); else a.addEventListener("loadedmetadata", seek, { once: true });
      await a.play();
      if (!this.key) { a.pause(); return; }
      this.set("playing");
    } catch { this.set("blocked"); }
  }
  /** Keep in step with the show clock: re-seek when the song drifts more than a third of a second. */
  sync(pos: number) {
    const a = this.a;
    if (!a || this.state !== "playing" || a.readyState < 2) return;
    if (Math.abs(a.currentTime - pos) > 0.35) { try { a.currentTime = pos; } catch { /* ignore */ } }
  }
  tap() { getSound().ensure(); void this.play(); }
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
