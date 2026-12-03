"use client";

/**
 * While it snows (Santa is a few minutes away) or Santa's gifts are on the
 * ground, members on any other page see a strip that takes them to the
 * Community Room. Reads the same christmas_live/drop document as the room.
 */
import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { cleanChristmas, dropPhase, useLiveDrop, useServerOffset } from "@/lib/christmas";
import { cleanMusic, snowMusic, useSnowMusic } from "@/lib/christmas-music";
import { SnowMusicButton } from "./SnowMusicButton";

export function SnowBanner() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const pathname = usePathname();
  const xmas = useMemo(() => cleanChristmas(settings.christmas), [settings.christmas]);
  const drop = useLiveDrop(!!user && xmas.mode !== "off" && xmas.letters);
  const shown = drop && (drop.audience === "everyone" || user?.isAdmin) ? drop : null;
  const offset = useServerOffset(!!shown);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!shown) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [shown]);
  const phase = dropPhase(shown, now + offset);
  // the member can close it for this drop (gifts may stay in the room for a long time)
  const [closed, setClosed] = useState<string | null>(() => { try { return window.sessionStorage.getItem("investure:xmas:banner"); } catch { return null; } });

  // Christmas music while it snows (every page, the room too), until Santa arrives
  const music = useMemo(() => cleanMusic(settings.christmasMusic), [settings.christmasMusic]);
  const { soundOn } = useSnowMusic();
  const musicActive = !!shown && phase === "snow" && music.on && music.tracks.length > 0 && closed !== shown.id;
  const musicDrop = musicActive && soundOn ? shown!.id : null;
  const snowAt = shown?.snowAt ?? 0;
  useEffect(() => {
    const p = snowMusic();
    if (!musicDrop) { p.stop(phase === "drop" ? 3000 : 600); return; }
    p.start(musicDrop, music.tracks, music.volume, (Date.now() + offset - snowAt) / 1000);
    // offset is read once when the song starts; it only nudges the position
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicDrop, music.tracks, music.volume, snowAt, phase]);
  useEffect(() => () => snowMusic().stop(600), []);

  const close = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    if (!shown) return;
    setClosed(shown.id);
    snowMusic().dismiss(shown.id);
    try { window.sessionStorage.setItem("investure:xmas:banner", shown.id); } catch { /* private mode */ }
  };
  if (!shown || (phase !== "snow" && phase !== "drop") || pathname?.startsWith("/community") || closed === shown.id) return null;
  const left = Math.max(0, shown.gifts - (shown.claims?.length ?? 0));
  return (
    <Link
      href="/community"
      className="fixed left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[80] w-[min(94vw,440px)] flex items-center gap-2.5 rounded-xl border border-[#4F8EF7]/40 bg-[#0F1A30]/95 px-3.5 py-2.5 text-[12px] text-[#B5D4F4] shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur hover:brightness-110"
    >
      <span className="text-[18px] leading-none">{phase === "snow" ? "❄" : "🎁"}</span>
      <span className="min-w-0 flex-1">
        <b className="block font-semibold text-[#E6F1FB]">{phase === "snow" ? "It's snowing in the community chat" : `Santa is dropping gifts · ${left} left`}</b>
        <span className="block text-[11px]">{phase === "snow" ? "Santa is close, be there when he arrives." : "Be quick, first to tap gets a letter."}</span>
      </span>
      <SnowMusicButton active={musicActive} />
      <span className="shrink-0 rounded-lg bg-[#4F8EF7]/25 px-2.5 py-1 text-[#E6F1FB] font-medium">Go to chat</span>
      <button type="button" onClick={close} aria-label="Close" className="shrink-0 -mr-1 w-7 h-7 rounded-full flex items-center justify-center text-[#B5D4F4] hover:text-white"><X className="w-4 h-4" /></button>
    </Link>
  );
}
