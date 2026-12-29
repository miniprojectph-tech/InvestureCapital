"use client";

/**
 * While a Pop 2027 round is on (the fireworks show, or balloons up), members on
 * any other page see a strip that takes them to the Community Room. While the
 * last-chance rush is on, the strip shows its countdown, then that it's running.
 */
import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { useServerOffset } from "@/lib/christmas";
import { cleanNewYear, roundPhase, rushShown, useNyRound, useNyRush } from "@/lib/newyear";
import { useNow } from "@/lib/compplan";

export function NyBanner() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const pathname = usePathname();
  const cfg = useMemo(() => cleanNewYear(settings.newYear), [settings.newYear]);
  const round = useNyRound(!!user && cfg.mode !== "off");
  const shown = round && (round.audience === "everyone" || user?.isAdmin) ? round : null;
  const real = useNyRush("rush", !!user && cfg.mode === "everyone");
  const test = useNyRush("rush_test", !!user?.isAdmin && cfg.mode !== "off");
  // a slow clock just for the 24-hour mark (the fast one below only runs while something shows)
  const clock = useNow(60_000);
  const rush = user?.isAdmin && test?.status === "on" ? test : real?.status === "on" && real.audience === "everyone" && rushShown(real, clock) ? real : null;
  const offset = useServerOffset(!!shown || !!rush);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!shown && !rush) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [shown, rush]);
  const phase = roundPhase(shown, now + offset);
  const [closed, setClosed] = useState<string | null>(null);
  if (rush && now + offset < cfg.revealAt) {
    const before = now + offset < rush.startAt;
    const key = `${rush.rid}:${before ? "c" : "r"}`;
    if (pathname?.startsWith("/community") || closed === key) return null;
    return (
      <Link
        href="/community"
        className="fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[80] w-[min(94vw,440px)] flex items-center gap-2.5 rounded-xl border border-[#6d5fb0]/50 bg-[linear-gradient(90deg,#241b45,#13284a)]/95 px-3.5 py-2.5 text-[12px] text-[#e6e0ff] shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur hover:brightness-110"
      >
        <span className="text-[18px] leading-none">🎉</span>
        <span className="min-w-0 flex-1">
          <b className="block font-semibold text-[#F5C66B]">{rush.audience === "admins" ? "Practice rush" : "Last-chance rush"}{before ? "" : " is on!"}</b>
          <span className="block text-[11px]">{before ? `Starts in ${clockText(rush.startAt - now - offset)} · in the Community Room` : "Finish 2-0-2-7 for a random mystery gift spot"}</span>
        </span>
        <span className="shrink-0 rounded-lg bg-[#F5C66B] px-2.5 py-1 text-[#241a05] font-bold">{before ? "Open" : "Play"}</span>
        <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setClosed(key); }} aria-label="Close" className="shrink-0 -mr-1 w-7 h-7 rounded-full flex items-center justify-center text-[#cfd6ee] hover:text-white"><X className="w-4 h-4" /></button>
      </Link>
    );
  }
  if (!shown || (phase !== "show" && phase !== "rise" && phase !== "play") || pathname?.startsWith("/community") || closed === `${shown.id}:${phase === "show" ? "s" : "b"}`) return null;
  const isShow = phase === "show";
  const left = shown.balloons.length - (shown.pops?.length ?? 0);
  return (
    <Link
      href="/community"
      className="fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[80] w-[min(94vw,440px)] flex items-center gap-2.5 rounded-xl border border-[#6d5fb0]/50 bg-[linear-gradient(90deg,#241b45,#13284a)]/95 px-3.5 py-2.5 text-[12px] text-[#e6e0ff] shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur hover:brightness-110"
    >
      <span className="text-[18px] leading-none">{isShow ? "🎆" : "🎈"}</span>
      <span className="min-w-0 flex-1">
        <b className="block font-semibold text-[#F5C66B]">{isShow ? "Fireworks show is on!" : "Balloons are up!"}</b>
        <span className="block text-[11px]">{isShow ? "In the Community Room · balloons after the song" : `Pop one with your firework · ${left} left`}</span>
      </span>
      <span className="shrink-0 rounded-lg bg-[#F5C66B] px-2.5 py-1 text-[#241a05] font-bold">{isShow ? "Watch" : "Play"}</span>
      <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setClosed(`${shown.id}:${isShow ? "s" : "b"}`); }} aria-label="Close" className="shrink-0 -mr-1 w-7 h-7 rounded-full flex items-center justify-center text-[#cfd6ee] hover:text-white"><X className="w-4 h-4" /></button>
    </Link>
  );
}

function clockText(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
}
