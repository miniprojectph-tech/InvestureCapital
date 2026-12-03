"use client";

/**
 * Santa drops, drawn over the Community Room chat.
 *  snow  — snow falls and a note says Santa is coming (3–5 minutes before)
 *  drop  — Santa flies across (right to left) and drops the gifts; the first
 *          members to tap one get a random letter (the server decides who was first)
 *  done  — "Santa's sack is empty" with who caught which letter
 * The drop itself comes from christmas_live/drop (useLiveDrop); catching goes
 * through the xmasCatch Cloud Function.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { getSound } from "@/lib/sound";
import { cn } from "@/lib/utils";
import { boardTiles, dropPhase, xmasCatch, type LiveDrop, type XmasPlayer } from "@/lib/christmas";
import { useSettings } from "@/lib/settings";
import { cleanMusic } from "@/lib/christmas-music";
import { SnowMusicButton } from "./SnowMusicButton";

const SLEIGH_SRC = "/christmas/sleigh.webp"; // faces left: reindeer lead, so Santa flies right → left
const RATIO = 273 / 640;
const GIFT_SRC = ["red", "green", "gold", "blue"].map((c) => `/christmas/gifts/gift-${c}.webp`);
const FLIGHT_MS = 4200;
const errText = (e: unknown) => {
  const t = (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "").trim();
  return !t || /^(internal|unavailable|deadline-exceeded|unknown)$/i.test(t) ? "Couldn't reach Santa. Try another gift." : t;
};

/**
 * Same gift spots on every phone for a drop (seeded by its id): a loose grid
 * (3 across up to 12 gifts, 4 up to 20, then 5), cells shuffled and each gift
 * nudged inside its cell, so they look scattered but never overlap.
 */
function giftSpots(id: string, n: number): { x: number; y: number }[] {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const rnd = () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const cols = n <= 12 ? 3 : n <= 20 ? 4 : 5;
  const rows = Math.ceil(n / cols);
  const cells: [number, number][] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) cells.push([x, y]);
  for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
  const cw = 80 / cols, ch = 56 / rows; // landing area: 10–90% across, 22–78% down
  return cells.slice(0, n).map(([x, y]) => ({ x: 10 + cw * (x + 0.5) + (rnd() - 0.5) * cw * 0.45, y: 22 + ch * (y + 0.5) + (rnd() - 0.5) * ch * 0.45 }));
}
/** Gift size on phones: 56 px up to 12 gifts, down to 40 px at 30 (computers get 8 px more). */
const giftPx = (n: number) => Math.round(n <= 12 ? 56 : Math.max(40, 56 - ((n - 12) * 16) / 18));

type Props = {
  drop: LiveDrop | null;
  uid: string;
  nextLabel: string | null;
  /** Server clock minus this phone's clock (from the realtime database), so every phone agrees on the moment. */
  offset: number;
  /** Phase changes (the header lights twinkle faster while it snows). */
  onPhase?: (snowing: boolean) => void;
};

export function SantaDrop({ drop, uid, nextLabel, offset, onPhase }: Props) {
  const [now, setNow] = useState(() => Date.now() + offset);
  const phase = dropPhase(drop, now);
  const live = phase !== "idle";
  const { settings } = useSettings();
  const music = useMemo(() => cleanMusic(settings.christmasMusic), [settings.christmasMusic]);
  const musicOn = music.on && music.tracks.length > 0;

  // a fast clock only while a drop exists; remembers that this member was here while the gifts were down
  const [saw, setSaw] = useState<string | null>(null);
  useEffect(() => {
    if (!drop) return;
    const id = window.setInterval(() => {
      const t = Date.now() + offset;
      setNow(t);
      if (dropPhase(drop, t) === "drop") setSaw(drop.id);
    }, 250);
    return () => window.clearInterval(id);
  }, [drop, offset]);

  // snow while Santa is coming and for the first minute of the drop (gifts can stay much longer)
  const snowing = phase === "snow" || (phase === "drop" && !!drop && now < drop.dropAt + 60_000);
  useEffect(() => { onPhase?.(snowing); }, [snowing, onPhase]);

  /* ── snow ── */
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = canvasRef.current, box = boxRef.current;
    if (!snowing || !cv || !box) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cx = cv.getContext("2d");
    if (!cx) return;
    const fit = () => { cv.width = box.clientWidth; cv.height = box.clientHeight; };
    fit();
    const flakes = Array.from({ length: Math.min(120, Math.round(cv.width / 6)) }, () => ({ x: Math.random() * cv.width, y: Math.random() * cv.height, r: Math.random() * 2.2 + 0.8, s: Math.random() * 0.9 + 0.4, a: Math.random() * 0.5 + 0.45, o: Math.random() * 100 }));
    let raf = 0;
    const loop = () => {
      cx.clearRect(0, 0, cv.width, cv.height);
      cx.fillStyle = "#fff";
      for (const f of flakes) {
        f.y += f.s; f.x += Math.sin((f.y + f.o) / 40) * 0.5;
        if (f.y > cv.height) { f.y = -6; f.x = Math.random() * cv.width; }
        cx.globalAlpha = f.a; cx.beginPath(); cx.arc(f.x, f.y, f.r, 0, 7); cx.fill();
      }
      cx.globalAlpha = 1;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    window.addEventListener("resize", fit);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", fit); cx.clearRect(0, 0, cv.width, cv.height); };
  }, [snowing]);

  /* ── Santa's flight (only when the member is here as he arrives) ── */
  const sleighRef = useRef<HTMLImageElement>(null);
  const flownRef = useRef<string | null>(null);
  const [flight, setFlight] = useState<{ id: string; t0: number } | null>(null);
  useEffect(() => {
    if (phase !== "drop" || !drop || flownRef.current === drop.id) return;
    flownRef.current = drop.id;
    const late = Date.now() + offset - drop.dropAt;
    if (late > 3000) return; // opened the room mid-drop: the gifts are already on the ground
    const el = sleighRef.current, box = boxRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    getSound().play("xmas/sleigh-bells", { volume: 0.85 });
    if (!el || !box || reduce) return;
    const W = box.clientWidth;
    const SW = Math.round(Math.min(300, Math.max(200, W * 0.6)));
    el.style.width = `${SW}px`;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = (t - t0) / FLIGHT_MS;
      const x = W + 20 - k * (W + SW + 60);
      const y = 64 + Math.sin(k * 7) * 10;
      el.style.transform = `translate(${x}px,${y}px) rotate(${Math.cos(k * 7) * -3}deg)`;
      if (k < 1) raf = requestAnimationFrame(step);
      else el.style.transform = "translate(-9999px,0)";
    };
    raf = requestAnimationFrame((t) => { setFlight({ id: drop.id, t0: Date.now() }); step(t); });
    return () => { cancelAnimationFrame(raf); el.style.transform = "translate(-9999px,0)"; };
  }, [phase, drop, offset]);

  /* ── gifts ── */
  const spots = useMemo(() => (drop ? giftSpots(drop.id, drop.gifts) : []), [drop]);
  const claims = useMemo(() => drop?.claims ?? [], [drop]);
  const taken = useMemo(() => new Map(claims.map((c) => [c.i, c])), [claims]);
  const mine = claims.find((c) => c.uid === uid) ?? null;
  const left = drop ? Math.max(0, drop.gifts - claims.length) : 0;
  const [busy, setBusy] = useState<number | null>(null);
  const [won, setWon] = useState<{ letters: string[]; repeats: number; player: XmasPlayer } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!won) return;
    const t = window.setTimeout(() => setWon(null), 4500);
    return () => window.clearTimeout(t);
  }, [won]);

  // names float up from the gifts other members caught
  const [floats, setFloats] = useState<{ key: string; i: number; text: string }[]>([]);
  const seenRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!drop) return;
    const fresh = claims.filter((c) => !seenRef.current.has(`${drop.id}:${c.i}`));
    if (!fresh.length) return;
    fresh.forEach((c) => seenRef.current.add(`${drop.id}:${c.i}`));
    const add = fresh.filter((c) => c.uid !== uid).map((c) => ({ key: `${drop.id}:${c.i}`, i: c.i, text: `${c.name} · ${c.letters.join(" ")}` }));
    if (!add.length) return;
    const r = requestAnimationFrame(() => setFloats((f) => [...f, ...add]));
    const t = window.setTimeout(() => setFloats((f) => f.filter((x) => !add.some((a) => a.key === x.key))), 1500);
    return () => { cancelAnimationFrame(r); window.clearTimeout(t); };
  }, [claims, drop, uid]);

  const tap = async (i: number) => {
    if (!drop || busy !== null || taken.has(i)) return;
    if (mine) { setToast("One gift per person per drop"); return; }
    setBusy(i);
    try {
      const r = await xmasCatch(drop.id, i);
      setWon({ letters: r.letters, repeats: r.repeats, player: r.player });
    } catch (e) {
      setToast(errText(e));
    } finally { setBusy(null); }
  };

  // when the gifts fall: with the flight they leave the sack one by one; otherwise they are already down
  const fallDelay = (i: number) => (flight && drop && flight.id === drop.id ? 500 + i * Math.min(330, (FLIGHT_MS - 900) / Math.max(1, drop.gifts)) : 0);

  const [closed, setClosed] = useState<string | null>(null);
  const showResult = phase === "done" && drop && saw === drop.id && closed !== drop.id;

  if (!live && !won) return null;

  return (
    <div ref={boxRef} className="absolute inset-0 z-[6] pointer-events-none overflow-hidden" aria-live="polite">
      <canvas ref={canvasRef} className="absolute inset-0" />
      {snowing && <div className="absolute inset-x-0 top-0 h-1/2 bg-[radial-gradient(ellipse_120%_55%_at_50%_0%,rgba(220,235,255,0.2),transparent_70%)]" />}

      {phase === "snow" && (
        <div className="absolute left-1/2 top-[74px] -translate-x-1/2 max-w-[92%] flex items-center gap-2 rounded-full border border-[#B5D4F4]/40 bg-[#111829]/90 pl-3.5 pr-1.5 py-1 text-[12px] text-[#DCEBFB] text-center shadow-lg">
          <span className="py-0.5">❄ Snow is falling… Santa is on his way. Stay in the chat!</span>
          <SnowMusicButton active={musicOn} tone="pill" />
        </div>
      )}
      {phase === "drop" && drop && (
        <div className="absolute left-1/2 top-[74px] -translate-x-1/2 flex items-center gap-2 rounded-full border border-[#F5C451]/50 bg-[#111829]/90 px-3.5 py-1.5 text-[12px] text-[#FBE3A6] shadow-lg whitespace-nowrap">
          🎁 Gifts left <b className="text-white text-[14px]">{left}</b>
          {drop.gifts <= 15 && <span className="flex gap-[3px]">{Array.from({ length: drop.gifts }, (_, k) => <i key={k} className={cn("block w-2 h-2 rounded-[3px] transition", k < left ? "bg-[#F5C451]" : "bg-white/15 scale-75")} />)}</span>}
        </div>
      )}

      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={sleighRef} src={SLEIGH_SRC} alt="" className="absolute left-0 top-0 drop-shadow-[0_6px_14px_rgba(0,0,0,0.45)]" style={{ transform: "translate(-9999px,0)", width: 260, aspectRatio: `${1 / RATIO}` }} draggable={false} />

      {phase === "drop" && drop && spots.map((p, i) => {
        const c = taken.get(i);
        return (
          <button
            key={`${drop.id}:${i}`}
            type="button"
            onClick={() => tap(i)}
            disabled={!!c}
            aria-label={c ? `Gift caught by ${c.name}` : "Catch this gift"}
            className={cn("absolute w-[var(--gs)] h-[var(--gs)] sm:w-[calc(var(--gs)+8px)] sm:h-[calc(var(--gs)+8px)] pointer-events-auto -translate-x-1/2 -translate-y-1/2 [-webkit-tap-highlight-color:transparent]", c && "pointer-events-none")}
            style={{ ["--gs" as string]: `${giftPx(drop.gifts)}px`, left: `${p.x}%`, top: `${p.y}%`, animation: fallDelay(i) ? `xmas-fall 1.3s cubic-bezier(.3,.6,.4,1) ${fallDelay(i)}ms both` : undefined }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={GIFT_SRC[i % 4]} alt="" draggable={false}
              className={cn("w-full h-full object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.5)] transition-transform hover:scale-110", c ? "animate-[xmas-gift-pop_.45s_ease-in_forwards]" : "xmas-gift-land animate-[xmas-wobble_2.4s_ease-in-out_infinite]", busy === i && "scale-110 brightness-125")}
            />
          </button>
        );
      })}

      {floats.map((f) => (
        <span key={f.key} className="absolute -translate-x-1/2 rounded-md border border-white/15 bg-[#1A2138] px-2 py-0.5 text-[12px] font-semibold text-text-muted animate-[xmas-rise_1.4s_ease-out_forwards] whitespace-nowrap" style={{ left: `${spots[f.i]?.x ?? 50}%`, top: `${spots[f.i]?.y ?? 50}%` }}>
          {f.text}
        </span>
      ))}

      {won && (
        <div className="absolute left-1/2 bottom-20 -translate-x-1/2 w-[min(92%,340px)] flex items-center gap-3 rounded-2xl border border-green/50 bg-[#0F2A20] px-3.5 py-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.45)] animate-[xmas-card-in_0.4s_cubic-bezier(.2,1.4,.4,1)]">
          <div className="flex gap-1 shrink-0">
            {won.letters.map((l, k) => <span key={k} className="w-10 h-12 rounded-lg bg-[linear-gradient(#FFE59A,#F5C451)] text-[#5a3b00] text-[24px] font-extrabold flex items-center justify-center">{l}</span>)}
          </div>
          <div className="min-w-0">
            <p className="m-0 text-[13px] font-semibold text-[#C9F5E2]">You caught a gift!</p>
            <p className="m-0 text-[11px] text-[#8FD9B8]">
              {won.repeats >= won.letters.length ? `You already have ${won.letters.join(" and ")}, so ${won.letters.length > 1 ? "they're spares" : "it's a spare"} (3 spares = 1 missing letter)` : won.repeats ? "Added to your board (one became a spare)" : `Letter${won.letters.length > 1 ? "s" : ""} ${won.letters.join(" and ")} added to your board`}
            </p>
            <div className="flex gap-[3px] mt-1">
              {boardTiles(won.player.have).map((t, k) => <span key={k} className={cn("w-4 h-[19px] rounded text-[10px] font-bold flex items-center justify-center", t.on ? (won.letters.includes(t.letter) ? "bg-green text-[#052418]" : "bg-[#F5C451] text-[#5a3b00]") : "bg-white/10 text-text-subtle")}>{t.letter}</span>)}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="absolute left-1/2 bottom-20 -translate-x-1/2 max-w-[90%] rounded-lg border border-white/15 bg-[#111829]/95 px-3 py-1.5 text-[12px] text-text-muted text-center">{toast}</div>
      )}

      {showResult && drop && (
        <div className="absolute inset-0 flex items-center justify-center bg-[rgba(10,15,31,0.72)] pointer-events-auto px-4 animate-[xmas-card-in_0.35s_ease-out]">
          <div className="w-full max-w-[330px] rounded-2xl border border-[#F5C451]/35 bg-card p-4 text-center shadow-[0_20px_50px_rgba(0,0,0,0.5)] relative">
            <button type="button" onClick={() => setClosed(drop.id)} aria-label="Close" className="absolute right-2 top-2 w-8 h-8 rounded-full flex items-center justify-center text-text-muted hover:text-text"><X className="w-4 h-4" /></button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={GIFT_SRC[0]} alt="" className="w-16 mx-auto opacity-60" />
            <h3 className="m-0 mt-1 text-[16px] font-bold text-[#FBE3A6]">{claims.length >= drop.gifts ? "Santa's sack is empty" : "Santa flew away"}</h3>
            <p className="m-0 mt-0.5 mb-3 text-[11px] text-text-muted">
              {claims.length >= drop.gifts
                ? `All ${drop.gifts} gifts caught in ${Math.max(1, Math.round((Math.max(...claims.map((c) => c.at)) - drop.dropAt) / 1000))} seconds`
                : `${claims.length} of ${drop.gifts} gifts caught`}
              {nextLabel ? ` · Santa comes back ${nextLabel}` : ""}
            </p>
            {claims.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5 text-left text-[11px] max-h-[180px] overflow-y-auto">
                {[...claims].sort((a, b) => a.at - b.at).map((c) => (
                  <div key={c.i} className={cn("flex items-center gap-1.5 rounded-md px-1.5 py-1 bg-white/[0.04]", c.uid === uid && "bg-green/15 text-[#C9F5E2]")}>
                    <b className="min-w-[18px] h-5 px-0.5 rounded bg-[#F5C451] text-[#5a3b00] text-[10px] flex items-center justify-center">{c.letters.join("")}</b>
                    <span className="truncate">{c.uid === uid ? "You" : c.name}</span>
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => setClosed(drop.id)} className="mt-3 h-9 px-4 rounded-lg border border-border bg-card-elev text-[12px] text-text hover:brightness-110">Back to chat</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Twinkling string of lights under the room header (Christmas theme). Faster while it snows. */
export function ChristmasLights({ fast }: { fast?: boolean }) {
  const n = 24;
  const cols = ["#FF5A5A", "#F5C451", "#3DD598", "#4F8EF7", "#FF8FD0"];
  const wire = Array.from({ length: n }, (_, i) => `Q ${(i + 0.5) * 100} 12 ${(i + 1) * 100} 4`).join(" ");
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 top-full h-[22px] z-[7]", fast && "xmas-fast")} aria-hidden="true">
      <svg viewBox={`0 0 ${n * 100} 22`} preserveAspectRatio="none" className="absolute inset-0 w-full h-[22px]"><path d={`M0 4 ${wire}`} stroke="#2b3a2f" strokeWidth="1.5" fill="none" vectorEffect="non-scaling-stroke" /></svg>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={cn("xmas-bulb", i % 2 === 1 && "max-sm:hidden")} style={{ left: `${((i + 0.5) / n) * 100}%`, background: cols[i % cols.length], boxShadow: `0 0 8px 2px ${cols[i % cols.length]}88`, animationDelay: `${(i * 0.37) % 2.4}s` }} />
      ))}
    </div>
  );
}
