"use client";

/**
 * New Year's midnight in the community room: a 10-second countdown, then 5 minutes
 * of fireworks with sound (the chat stays usable underneath), then a grand finale
 * and a "Welcome 2027" greeting. Runs only on the phone, timed on the server clock
 * so every phone hits 12:00 together. Close (✕) hides it and stops the fireworks.
 */
import { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX, X } from "lucide-react";
import { Fx } from "@/lib/newyear-fx";
import type { FwKind } from "@/lib/newyear";
import { getSound, useSound } from "@/lib/sound";

/** Jan 1 2027, 12:00 AM Manila. */
export const NY_MIDNIGHT = Date.parse("2027-01-01T00:00:00+08:00");
const COUNT_MS = 10_000;
const SHOW_MS = 5 * 60_000;
const FINALE_MS = 12_000;
const GREET_MS = 30_000;
/** From the countdown to the end of the greeting. */
export function midnightWindow(now: number, at = NY_MIDNIGHT) { return now >= at - COUNT_MS && now < at + SHOW_MS + GREET_MS; }

const PAL = [["#FFD27A", "#FFF1C2"], ["#ff5d73", "#ffc2cc"], ["#6FA8FF", "#d6e5ff"], ["#3DD68C", "#c8f7df"], ["#ff7ad9", "#ffd3f2"], ["#b48cff", "#e9dcff"]];
const KINDS: FwKind[] = ["peony", "peony", "ring", "willow", "palm", "crossette", "strobe", "kamuro", "heart", "salute"];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

export function MidnightShow({ offset, at = NY_MIDNIGHT }: { offset: number; at?: number }) {
  const [now, setNow] = useState(() => Date.now() + offset);
  const [closed, setClosed] = useState(false);
  const { local, toggle } = useSound();
  const [ready, setReady] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const offRef = useRef(offset);
  useEffect(() => { offRef.current = offset; }, [offset]);

  const near = now >= at - 60_000 && now < at + SHOW_MS + GREET_MS;
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now() + offRef.current);
      const c = getSound().ctx;
      setReady(!!c && c.state === "running");
    }, near ? 200 : 5000);
    return () => window.clearInterval(id);
  }, [near]);

  const t = now - at;
  const on = !closed && midnightWindow(now, at);
  const fireworks = on && t >= 0;

  // fetch the samples a minute ahead so the first bang is on time
  useEffect(() => { if (near) getSound().warm(["ny/launch", "ny/boom-big", "ny/boom-big-2", "ny/boom-big-3", "ny/boom-small", "ny/crackle"]); }, [near]);

  // the countdown ticks
  const sec = Math.ceil(-t / 1000);
  const lastSec = useRef(-1);
  useEffect(() => {
    if (!on || t >= 0 || sec === lastSec.current) return;
    lastSec.current = sec;
    if (sec <= 10 && sec >= 1) getSound().play("ny/boom-small", { bus: "ny", volume: sec <= 3 ? 0.35 : 0.18, rate: 1.4 });
  }, [on, t, sec]);

  /* ── the fireworks loop ── */
  useEffect(() => {
    const cv = cvRef.current, box = boxRef.current;
    if (!fireworks || !cv || !box) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const fx = new Fx();
    fx.max = 4200;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fit = () => {
      const W = box.clientWidth, H = box.clientHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`; cv.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fx.resize(W, H);
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(box);
    // iPhone: play even with the silent switch on
    const sess = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    const prevType = sess?.type;
    try { if (sess) sess.type = "playback"; } catch { /* ignore */ }

    const snd = getSound();
    let lastSound = 0;
    /** one shell, with its launch whoosh and its bang when it bursts */
    const shell = (nowS: number, o: { size?: number; kind?: FwKind; delay?: number; loud?: boolean; quiet?: boolean } = {}) => {
      const d = o.delay ?? 0, rise = 900 + Math.random() * 600;
      const kind = o.kind ?? pick(KINDS), size = o.size ?? 0.9 + Math.random() * 0.5;
      const x = fx.w * (0.1 + Math.random() * 0.8);
      fx.launch(nowS + d, nowS + d + rise, size, pick(PAL), x, undefined, kind);
      // keep the number of sounds sane when many shells go up at once
      if (o.quiet || nowS + d - lastSound < 90) return;
      lastSound = nowS + d;
      const pan = (x / fx.w - 0.5) * 1.3;
      snd.play("ny/launch", { bus: "ny", volume: 0.25, pan, delay: d / 1000, rate: 0.9 + Math.random() * 0.25 });
      const big = o.loud || size > 1.15 || kind === "salute" || kind === "kamuro";
      snd.play(big ? pick(["ny/boom-big", "ny/boom-big-2", "ny/boom-big-3"] as const) : "ny/boom-small", { bus: "ny", volume: big ? 0.65 : 0.4, pan, delay: (d + rise) / 1000, rate: 0.92 + Math.random() * 0.16 });
      if (kind === "strobe" || kind === "crossette" || kind === "willow" || (big && Math.random() < 0.4)) snd.play("ny/crackle", { bus: "ny", volume: 0.5, pan: pan * 0.6, delay: (d + rise + 250) / 1000 });
    };
    const volley = (nowS: number, n: number, spread: number, o: { size?: number; kind?: FwKind; loud?: boolean } = {}) => {
      for (let i = 0; i < n; i++) shell(nowS, { ...o, delay: (i / n) * spread, quiet: i % 2 === 1 });
    };

    let raf = 0, last = performance.now(), next = 0, opened = false, finaled = false, greeted = false;
    const loop = (p: number) => {
      const gap = p - last; last = p;
      const dt = Math.min(100, gap);
      const nowS = Date.now() + offRef.current, tt = nowS - at;
      if (gap > 1000) fx.shells = []; // back from a hidden tab: no pile of old shells bursting at once
      if (!opened) {
        opened = true;
        if (tt < 4000) { volley(nowS, 14, 1800, { size: 1.25, loud: true }); snd.play("ny/crackle", { bus: "ny", volume: 0.8, delay: 1.6 }); }
        next = nowS + 2500;
      }
      if (tt < SHOW_MS) {
        if (nowS >= next) {
          // busy start, a steady middle, building again toward the finale
          const left = SHOW_MS - tt;
          const busy = tt < 40_000 || left < 45_000;
          if (Math.random() < (busy ? 0.22 : 0.12)) volley(nowS, busy ? 6 : 4, 1200);
          else shell(nowS);
          next = nowS + (busy ? 280 + Math.random() * 300 : 520 + Math.random() * 520);
        }
      } else if (!finaled) {
        finaled = true;
        // grand finale: wave after wave, then the big gold ones
        volley(nowS, 16, 2500, { size: 1.2, loud: true });
        volley(nowS + 3000, 16, 2500, { size: 1.3, loud: true });
        volley(nowS + 6200, 10, 1600, { kind: "kamuro", size: 1.5, loud: true });
        volley(nowS + 8200, 8, 900, { kind: "salute", size: 1.4, loud: true });
      } else if (!greeted && tt >= SHOW_MS + 9_400) {
        greeted = true;
        snd.play("ny/crackle", { bus: "ny", volume: 0.9 });
        next = nowS + 1500;
      } else if (greeted && tt < SHOW_MS + GREET_MS - 4000 && nowS >= next) {
        // a few gentle ones behind the greeting
        shell(nowS, { size: 0.8, kind: pick(["willow", "peony", "heart"] as FwKind[]) });
        next = nowS + 1200 + Math.random() * 900;
      }
      ctx.clearRect(0, 0, fx.w, fx.h);
      fx.draw(ctx, nowS, dt);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); ctx.clearRect(0, 0, cv.width, cv.height); try { if (sess && prevType) sess.type = prevType; } catch { /* ignore */ } };
  }, [fireworks, at]);

  if (!on) return null;
  const greeting = t >= SHOW_MS + FINALE_MS - 2600;
  const fade = Math.max(0, Math.min(1, (SHOW_MS + GREET_MS - t) / 3000));
  const tapSound = () => { if (!local) toggle(); getSound().ensure(); };
  const soundBtn = !local || !ready
    ? <button type="button" onClick={tapSound} className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[#F5C66B]/70 bg-[#1a1530]/85 px-3 h-9 text-[12px] font-semibold text-[#F5C66B] shadow-lg"><VolumeX className="w-4 h-4" /> Tap for sound</button>
    : <button type="button" onClick={toggle} aria-label="Mute fireworks" className="pointer-events-auto w-9 h-9 rounded-full flex items-center justify-center bg-black/40 text-white"><Volume2 className="w-4 h-4" /></button>;

  return (
    <div ref={boxRef} className="absolute inset-0 z-[8] pointer-events-none overflow-hidden" style={{ opacity: fade }} aria-live="polite">
      {/* the countdown and the greeting dim the chat; the 5-minute show leaves it clear */}
      <div className="absolute inset-0 transition-[background-color] duration-700" style={{ backgroundColor: t < 0 ? "rgba(6,9,22,0.78)" : greeting ? "rgba(6,9,22,0.62)" : "rgba(6,9,22,0)" }} />
      <canvas ref={cvRef} className="absolute inset-0" />

      {t < 0 && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
          <p className="m-0 text-[15px] font-semibold tracking-wide text-[#cfd6ee]">Happy New Year in</p>
          <p key={sec} className="m-0 font-black leading-none text-[#FFD27A] animate-[ny-count_1s_ease-out]" style={{ fontSize: "min(38vw, 190px)", textShadow: "0 0 40px rgba(255,210,122,0.55)" }}>{sec}</p>
        </div>
      )}

      {t >= 0 && t < 6000 && (
        <div className="absolute inset-x-0 top-[22%] text-center px-4 animate-[xmas-card-in_0.5s_ease-out]">
          <p className="m-0 font-black text-white" style={{ fontSize: "min(10vw, 52px)", textShadow: "0 0 24px rgba(255,210,122,0.7)" }}>Happy New Year!</p>
        </div>
      )}

      {greeting && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4 animate-[xmas-card-in_0.8s_ease-out]">
          <p className="m-0 text-[15px] font-semibold tracking-[0.2em] uppercase text-[#cfd6ee]">Welcome</p>
          <p className="m-0 font-black leading-none text-[#FFD27A]" style={{ fontSize: "min(30vw, 150px)", textShadow: "0 0 48px rgba(255,210,122,0.6)" }}>2027</p>
          <p className="m-0 mt-3 text-[14px] text-white/90">Happy New Year from Investure Capital! 🎆</p>
        </div>
      )}

      <div className="absolute right-3 top-[74px] flex items-center gap-2">
        {soundBtn}
        <button type="button" onClick={() => setClosed(true)} aria-label="Close" className="pointer-events-auto w-9 h-9 rounded-full flex items-center justify-center bg-black/40 text-white/80 hover:text-white"><X className="w-4 h-4" /></button>
      </div>
    </div>
  );
}
