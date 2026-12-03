"use client";

import { Music, Volume2, VolumeX } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSound } from "@/lib/sound";
import { snowMusic, useSnowMusic } from "@/lib/christmas-music";

const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };

/**
 * The snow music control on the snow banner and the room's snow pill:
 * "Play music" when the phone hasn't allowed sound yet, otherwise a speaker
 * that mutes/unmutes (the same switch as the game sounds).
 */
export function SnowMusicButton({ active, tone = "blue" }: { active: boolean; tone?: "blue" | "pill" }) {
  const { state, soundOn } = useSnowMusic();
  if (!active) return null;
  const ring = tone === "blue" ? "border-[#4F8EF7]/40 text-[#E6F1FB]" : "border-[#B5D4F4]/40 text-[#DCEBFB]";
  if (!soundOn) {
    return (
      <button type="button" onClick={(e) => { stop(e); getSound().setLocal(true); }} aria-label="Turn sound on" title="Sound is off · tap to turn it on" className={cn("pointer-events-auto shrink-0 w-7 h-7 rounded-lg border flex items-center justify-center opacity-80 hover:opacity-100", ring)}>
        <VolumeX className="w-3.5 h-3.5" />
      </button>
    );
  }
  if (state === "blocked") {
    return (
      <button type="button" onClick={(e) => { stop(e); snowMusic().tap(); }} className="pointer-events-auto shrink-0 inline-flex items-center gap-1 rounded-lg border border-[#F5C66B]/60 bg-[#F5C66B]/10 px-2 py-1 text-[11px] font-semibold text-[#F5C66B] hover:bg-[#F5C66B]/20">
        <Music className="w-3.5 h-3.5" /> Play music
      </button>
    );
  }
  if (state === "playing") {
    return (
      <button type="button" onClick={(e) => { stop(e); getSound().setLocal(false); }} aria-label="Mute music" title="Mute" className={cn("pointer-events-auto shrink-0 w-7 h-7 rounded-lg border flex items-center justify-center hover:brightness-125", ring)}>
        <Volume2 className="w-3.5 h-3.5" />
      </button>
    );
  }
  return null;
}
