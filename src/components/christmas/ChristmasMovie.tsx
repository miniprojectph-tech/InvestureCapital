"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { christmasCountdown, cleanChristmas, manilaDate, movieActive, type ChristmasConfig, type Countdown } from "@/lib/christmas";

/*
 * The Santa Express: a short movie (Artlist AI clips, our own Jingle Bells
 * soundtrack) that plays the first time a member opens the app each Manila day
 * and shows the days left until Christmas. The countdown is drawn here over the
 * last seconds, so one video serves every day. It closes by itself when it ends.
 * Separate from Santa's flyby and the letters in the Community Room.
 * Runs on the member's device only: no reads or writes beyond the settings
 * the app already has.
 */

const SRC = "/christmas/santa-express.mp4"; // 720×1288, 18.5 s, 4 MB
const POSTER = "/christmas/santa-express-end.jpg"; // the finale, for the reduced-motion card
const SHORT_AT = 13.9; // later days start at the finale
const COUNT_AT = 14.4; // the countdown appears here
const START_WAIT_MS = 8000; // a phone that can't start the video in time gets the card instead
const CARD_MS = 4000; // how long the card alone stays
const LS_DAY = "investure:xmas:movie";
const LS_FULL = "investure:xmas:movieFull";

const noopSubscribe = () => () => {};
const lsGet = (k: string) => { try { return window.localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };

function countText(c: Countdown): { big: string; word: boolean; unit: string; greet: string } | null {
  switch (c.phase) {
    case "days": return { big: String(c.days), word: false, unit: `${c.days === 1 ? "day" : "days"} until Christmas`, greet: "Maligayang Pasko!" };
    case "eve": return { big: "Tonight!", word: true, unit: "It's Christmas Eve", greet: "Noche Buena na!" };
    case "day": return { big: "Merry Christmas!", word: true, unit: "to our Investure Capital family", greet: "Maligayang Pasko!" };
    default: return null;
  }
}

/**
 * The player. `full` plays the whole movie; otherwise the finale only.
 * `card` skips the video and shows the countdown over the last frame.
 */
export function SantaExpressPlayer({ cfg, full, card = false, onClose }: { cfg: ChristmasConfig; full: boolean; card?: boolean; onClose: () => void }) {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [cardOnly, setCardOnly] = useState(card);
  const [muted, setMuted] = useState(true);
  const [leaving, setLeaving] = useState(false);
  // today's words, fixed for this showing
  const [text] = useState(() => countText(christmasCountdown(cfg, Date.now())));

  const close = useCallback(() => {
    setLeaving(true);
    window.setTimeout(onClose, 450);
  }, [onClose]);

  // the card alone: show it, then close by itself
  useEffect(() => {
    if (!cardOnly) return;
    const id = window.setTimeout(close, CARD_MS);
    return () => window.clearTimeout(id);
  }, [cardOnly, close]);

  // the video: start muted (phones only allow sound after a tap); fall back to the card if it can't start
  useEffect(() => {
    if (cardOnly || !mounted) return;
    const v = videoRef.current;
    if (!v) return;
    let started = false;
    const begin = () => {
      if (!full) { try { v.currentTime = SHORT_AT; } catch { /* seek when ready */ } }
      v.play().then(() => { started = true; }).catch(() => setCardOnly(true));
    };
    if (v.readyState >= 1) begin(); else v.addEventListener("loadedmetadata", begin, { once: true });
    const wait = window.setTimeout(() => { if (!started) setCardOnly(true); }, START_WAIT_MS);
    return () => { window.clearTimeout(wait); v.removeEventListener("loadedmetadata", begin); };
  }, [cardOnly, mounted, full]);

  // Escape closes, like Skip
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const toggleSound = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  if (!mounted) return null;
  const showCount = !!text && (cardOnly || t >= COUNT_AT);

  return createPortal(
    <div
      role="dialog"
      aria-label="Christmas countdown"
      className={`fixed inset-0 z-[100] bg-black flex items-center justify-center transition-opacity duration-500 ${leaving ? "opacity-0" : "opacity-100"}`}
    >
      <div className="relative h-full w-full max-w-[min(100vw,calc(100dvh*720/1288))] overflow-hidden">
        {cardOnly ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={POSTER} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <video
            ref={videoRef}
            src={SRC}
            muted
            playsInline
            preload="auto"
            disablePictureInPicture
            className="absolute inset-0 h-full w-full object-cover"
            onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
            onEnded={close}
            onError={() => setCardOnly(true)}
          />
        )}

        {/* opening titles (full movie only) */}
        {full && !cardOnly && (
          <>
            <p className={`absolute inset-x-0 bottom-[20%] m-0 text-center text-[12px] sm:text-[14px] uppercase tracking-[0.42em] text-white/75 [text-shadow:0_2px_18px_rgba(0,0,0,.8)] transition-all duration-700 ${t > 0.8 && t < 3 ? "opacity-100 translate-y-0" : "opacity-0 translate-y-2"}`}>
              Investure presents
            </p>
            <p className={`absolute inset-x-0 bottom-[13%] m-0 text-center font-serif italic text-[30px] sm:text-[42px] text-white [text-shadow:0_2px_18px_rgba(0,0,0,.8)] transition-all duration-700 ${t > 2.4 && t < 4.3 ? "opacity-100 translate-y-0" : "opacity-0 translate-y-2"}`}>
              The Santa Express
            </p>
          </>
        )}

        {/* the countdown */}
        <div className={`pointer-events-none absolute inset-x-0 top-0 h-[46%] bg-gradient-to-b from-[#040814]/80 via-[#040814]/45 to-transparent transition-opacity duration-1000 ${showCount ? "opacity-100" : "opacity-0"}`} />
        {text && (
          <div className="pointer-events-none absolute inset-x-0 top-[7%] px-[18px] text-center" aria-live="polite">
            <p
              className={`m-0 font-serif font-bold leading-[0.9] tracking-[-0.02em] bg-clip-text text-transparent drop-shadow-[0_4px_24px_rgba(243,197,107,.45)] transition-all duration-700 ${showCount ? "opacity-100 translate-y-0" : "opacity-0 translate-y-3"}`}
              style={{
                fontSize: text.word ? "min(clamp(46px, 8.6dvh, 78px), 12.5vw)" : "clamp(84px, 17dvh, 150px)",
                lineHeight: text.word ? 1 : 0.9,
                backgroundImage: "linear-gradient(180deg,#fff3cf 0%,#f3c56b 45%,#c98d2e 100%)",
                fontFamily: "Georgia, 'Times New Roman', serif",
              }}
            >
              {text.big}
            </p>
            <p className={`m-0 mt-[0.4em] text-[14px] sm:text-[18px] font-semibold uppercase tracking-[0.34em] [text-wrap:balance] text-white [text-shadow:0_2px_12px_rgba(0,0,0,.9)] transition-all duration-700 delay-150 ${showCount ? "opacity-100 translate-y-0" : "opacity-0 translate-y-3"}`}>
              {text.unit}
            </p>
            <div className={`mx-auto mt-3.5 mb-2.5 h-px w-16 bg-gradient-to-r from-transparent via-[#f3c56b] to-transparent transition-opacity duration-700 delay-300 ${showCount ? "opacity-100" : "opacity-0"}`} />
            <p
              className={`m-0 italic text-[19px] sm:text-[24px] text-[#f3c56b] [text-shadow:0_2px_14px_rgba(0,0,0,.9)] transition-all duration-700 delay-500 ${showCount ? "opacity-100 translate-y-0" : "opacity-0 translate-y-3"}`}
              style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}
            >
              {text.greet}
            </p>
          </div>
        )}

        {/* controls */}
        {!cardOnly && (
          <button
            type="button"
            onClick={toggleSound}
            aria-label={muted ? "Turn sound on" : "Turn sound off"}
            className="absolute left-3.5 top-[max(14px,env(safe-area-inset-top))] h-[34px] w-[34px] rounded-full border border-white/25 bg-[#080c18]/50 backdrop-blur text-[14px] text-white"
          >
            {muted ? "🔇" : "🔊"}
          </button>
        )}
        <button
          type="button"
          onClick={close}
          className="absolute right-3.5 top-[max(14px,env(safe-area-inset-top))] h-[34px] rounded-full border border-white/25 bg-[#080c18]/50 backdrop-blur px-3.5 text-[13px] font-semibold text-white"
        >
          Skip ›
        </button>
        {!cardOnly && muted && (
          <button
            type="button"
            onClick={toggleSound}
            className="absolute left-1/2 bottom-[max(6%,env(safe-area-inset-bottom))] -translate-x-1/2 h-[34px] rounded-full border border-white/25 bg-[#080c18]/50 backdrop-blur px-3.5 text-[13px] font-semibold text-white whitespace-nowrap"
          >
            🔇 Tap for sound
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Mounted in the member app layout: on the first app open of each Manila day
 * (while the movie is on for this person) it plays once — the full movie the
 * first time ever, the finale only after that — then closes by itself.
 */
export function ChristmasMovie() {
  const { user, loading: authLoading } = useAuth();
  const { settings, loading } = useSettings();
  const pathname = usePathname();
  const cfg = useMemo(() => cleanChristmas(settings.christmas), [settings.christmas]);
  const [run, setRun] = useState<{ full: boolean; card: boolean } | null>(null);
  const decided = useRef(false);

  const inGame = pathname.startsWith("/tongits") || pathname.startsWith("/color-game") || pathname.startsWith("/play");

  useEffect(() => {
    if (decided.current || loading || authLoading || !user || inGame) return; // admin rights are known once the user record loads
    decided.current = true;
    const now = Date.now();
    if (!movieActive(cfg, !!user.isAdmin, now)) return;
    const today = manilaDate(now);
    if (lsGet(LS_DAY) === today) return;
    lsSet(LS_DAY, today);
    const full = lsGet(LS_FULL) !== "1";
    lsSet(LS_FULL, "1");
    const card = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- decided once per app open
    setRun({ full, card });
  }, [loading, authLoading, user, inGame, cfg]);

  if (!run) return null;
  return <SantaExpressPlayer cfg={cfg} full={run.full} card={run.card} onClose={() => setRun(null)} />;
}
