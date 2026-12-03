"use client";

/**
 * Christmas music during the snow: admin-uploaded MP3s (Storage
 * christmas-music/, listed in settings/platform.christmasMusic) play quietly
 * from the moment the snow starts until Santa arrives, then fade out.
 *
 * Everyone hears the same song at the same spot: the song order starts at a
 * place picked from the drop's id, and the position is the time since the snow
 * started. The member's speaker switch (game sounds) mutes it. Phones only
 * allow sound after a tap on the page; until then the player is "blocked" and
 * the snow banner / room pill show a Play music button.
 */
import { useEffect, useState } from "react";
import { getSound } from "./sound";

export type MusicTrack = { id: string; name: string; path: string; url: string; size: number; duration: number };
export type MusicConfig = { on: boolean; volume: number; tracks: MusicTrack[] };
export const MUSIC_SLOTS = 5;
export const MUSIC_MAX_MB = 10;
export const DEFAULT_MUSIC: MusicConfig = { on: false, volume: 30, tracks: [] };

export function cleanMusic(v: Partial<MusicConfig> | null | undefined): MusicConfig {
  const tracks = (Array.isArray(v?.tracks) ? v.tracks : [])
    .filter((t): t is MusicTrack => !!t && typeof t.id === "string" && typeof t.url === "string" && /^https:\/\//.test(t.url))
    .map((t) => ({ id: t.id, name: String(t.name ?? "Song"), path: String(t.path ?? ""), url: t.url, size: Number(t.size) || 0, duration: Number(t.duration) || 0 }))
    .slice(0, MUSIC_SLOTS);
  const vol = Math.round(Number(v?.volume));
  return { on: v?.on === true, volume: Number.isFinite(vol) ? Math.min(100, Math.max(5, vol)) : DEFAULT_MUSIC.volume, tracks };
}

export const fmtDuration = (s: number) => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "–:––");

/** Where everyone should be: which song (index into tracks) and how many seconds in. */
export function musicPosition(dropId: string, tracks: MusicTrack[], elapsedSec: number): { i: number; at: number } {
  let h = 0;
  for (const c of dropId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  let i = h % tracks.length;
  let at = Math.max(0, elapsedSec);
  // walk the songs in order (unknown lengths count as 3 minutes); cap the walk
  for (let k = 0; k < 50; k++) {
    const len = tracks[i].duration > 1 ? tracks[i].duration : 180;
    if (at < len - 1) break;
    at -= len; i = (i + 1) % tracks.length;
  }
  return { i, at };
}

type State = "off" | "playing" | "blocked";
const FADE_IN = 2000;

class SnowMusicPlayer {
  state: State = "off";
  dropId: string | null = null;
  private audio: HTMLAudioElement | null = null;
  private gain: GainNode | null = null;
  private webAudio = false;
  private tracks: MusicTrack[] = [];
  private i = 0;
  private volume = 0.3;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  /** Drops the member closed the banner for (music stays off for that drop). */
  dismissed = new Set<string>();

  subscribe(l: () => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  private set(s: State) { if (this.state !== s) { this.state = s; this.listeners.forEach((l) => l()); } }

  /** The storage bucket didn't allow Web Audio (no CORS): use the plain element volume instead. */
  private noCors = false;

  private element(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const a = new Audio();
    a.preload = "auto";
    a.addEventListener("ended", () => { if (this.state === "off" || !this.tracks.length) return; this.i = (this.i + 1) % this.tracks.length; void this.load(0); });
    this.audio = a;
    // route through Web Audio so the low volume also works on iPhones (they ignore audio.volume);
    // that needs the song host to allow it (CORS); if it doesn't, the error below switches to plain volume
    const ctx = this.noCors ? null : getSound().ensure();
    if (ctx) {
      try {
        a.crossOrigin = "anonymous";
        const src = ctx.createMediaElementSource(a);
        this.gain = ctx.createGain(); this.gain.gain.value = 0;
        src.connect(this.gain); this.gain.connect(ctx.destination);
        this.webAudio = true;
        a.addEventListener("error", () => {
          if (this.audio !== a || !this.webAudio || this.noCors) return;
          this.noCors = true;
          const at = a.currentTime || 0;
          try { this.gain?.disconnect(); } catch { /* gone */ }
          a.removeAttribute("src"); a.load();
          this.audio = null; this.gain = null; this.webAudio = false;
          if (this.dropId && this.state !== "off") void this.load(at);
        });
      } catch { this.webAudio = false; a.removeAttribute("crossorigin"); }
    }
    if (!this.webAudio) a.volume = 0;
    return a;
  }

  private fadeTo(v: number, ms: number) {
    const ctx = getSound().ctx;
    if (this.webAudio && this.gain && ctx) {
      const t = ctx.currentTime;
      this.gain.gain.cancelScheduledValues(t);
      this.gain.gain.setValueAtTime(this.gain.gain.value, t);
      this.gain.gain.linearRampToValueAtTime(v, t + ms / 1000);
    } else if (this.audio) {
      const a = this.audio; const from = a.volume; const t0 = performance.now();
      const step = () => { const k = Math.min(1, (performance.now() - t0) / Math.max(1, ms)); a.volume = Math.max(0, Math.min(1, from + (v - from) * k)); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }
  }

  private async load(at: number) {
    const a = this.element();
    const t = this.tracks[this.i];
    if (!t) return;
    if (a.src !== t.url) a.src = t.url;
    const seek = () => { try { if (at > 0 && Math.abs(a.currentTime - at) > 1.5) a.currentTime = at; } catch { /* not seekable yet */ } };
    if (a.readyState >= 1) seek(); else a.addEventListener("loadedmetadata", seek, { once: true });
    await this.play();
  }

  private async play() {
    const a = this.audio;
    if (!a || this.state === "off" && !this.dropId) return;
    const ctx = getSound().ensure();
    try {
      // without a tap yet, resume() never settles: give it a moment, then call it blocked
      if (this.webAudio && ctx && ctx.state !== "running") await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      await a.play();
      if (this.webAudio && ctx && ctx.state !== "running") { a.pause(); this.set("blocked"); return; }
      if (!this.dropId) { a.pause(); return; }
      this.set("playing");
      this.fadeTo(this.volume, FADE_IN);
    } catch {
      this.set("blocked");
    }
  }

  /** Snow is falling: play (or keep playing) this drop's music from the right spot. */
  start(dropId: string, tracks: MusicTrack[], volumePct: number, elapsedSec: number) {
    if (!tracks.length || this.dismissed.has(dropId)) return;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    this.volume = Math.min(1, Math.max(0.02, volumePct / 100));
    if (this.dropId === dropId && this.state !== "off") {
      if (this.state === "playing") this.fadeTo(this.volume, 400);
      return;
    }
    this.dropId = dropId;
    this.tracks = tracks;
    const pos = musicPosition(dropId, tracks, elapsedSec);
    this.i = pos.i;
    this.set("blocked"); // until play() says otherwise
    void this.load(pos.at);
  }

  /** The member tapped Play music (a tap is what phones need to allow sound). */
  tap() {
    getSound().ensure();
    void this.play();
  }

  /** Santa arrived, the snow stopped, or the member muted: fade out and stop downloading. */
  stop(fadeMs = 3000) {
    if (this.state === "off" && !this.dropId) return;
    this.dropId = null;
    if (this.state === "playing") this.fadeTo(0, fadeMs); else fadeMs = 0;
    this.set("off");
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      const a = this.audio;
      if (!a || this.state !== "off") return;
      a.pause();
      a.removeAttribute("src");
      a.load();
    }, fadeMs + 100);
  }

  dismiss(dropId: string) { this.dismissed.add(dropId); this.stop(600); }
}

let player: SnowMusicPlayer | null = null;
export function snowMusic(): SnowMusicPlayer { if (!player) player = new SnowMusicPlayer(); return player; }

/** The player's state for buttons: off / playing / blocked, plus the member's speaker switch. */
export function useSnowMusic() {
  const [, force] = useState(0);
  useEffect(() => {
    const p = snowMusic(); const s = getSound();
    const l = () => force((n) => n + 1);
    const un = p.subscribe(l); s.listeners.add(l);
    return () => { un(); s.listeners.delete(l); };
  }, []);
  const p = snowMusic();
  return { state: p.state, soundOn: getSound().local, dropId: p.dropId };
}
