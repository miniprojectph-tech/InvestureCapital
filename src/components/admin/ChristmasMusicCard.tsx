"use client";

/**
 * Admin › Christmas › Santa drops › Music during snow: up to 5 MP3s (Storage
 * christmas-music/) that members hear quietly from the snow until Santa
 * arrives. Saves right away to settings/platform.christmasMusic.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Music, Pause, Play, Trash2, Upload, X } from "lucide-react";
import { ref as sRef, uploadBytesResumable, getDownloadURL, deleteObject, type UploadTask } from "firebase/storage";
import { Card } from "@/components/Card";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings } from "@/lib/settings";
import { cleanMusic, fmtDuration, MUSIC_MAX_MB, MUSIC_SLOTS, type MusicConfig, type MusicTrack } from "@/lib/christmas-music";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "") || "Something went wrong. Try again.";
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const newMusicId = () => `m${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** Length of a local audio file in seconds (0 if the browser can't tell). */
function readDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (s: number) => { URL.revokeObjectURL(url); resolve(Number.isFinite(s) ? Math.round(s) : 0); };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(a.duration);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    a.src = url;
  });
}

type Uploading = { slot: number; name: string; pct: number; task: UploadTask | null };

export function ChristmasMusicCard() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const music = useMemo(() => cleanMusic(settings.christmasMusic), [settings.christmasMusic]);
  const [vol, setVol] = useState<number | null>(null);
  const volume = vol ?? music.volume;
  const [uploading, setUploading] = useState<Uploading | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const target = useRef<{ slot: number; replace: MusicTrack | null }>({ slot: 0, replace: null });

  // preview player (this page only)
  const preview = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [pos, setPos] = useState(0);
  useEffect(() => () => { preview.current?.pause(); }, []);
  const togglePreview = (t: MusicTrack) => {
    if (!preview.current) {
      const a = new Audio();
      a.ontimeupdate = () => setPos(a.currentTime);
      a.onended = () => setPlaying(null);
      preview.current = a;
    }
    const a = preview.current;
    if (playing === t.id) { a.pause(); setPlaying(null); return; }
    a.src = t.url; a.volume = volume / 100; a.currentTime = 0; setPos(0);
    void a.play().then(() => setPlaying(t.id)).catch(() => setErr("Couldn't play that song here."));
  };
  useEffect(() => { if (preview.current) preview.current.volume = volume / 100; }, [volume]);

  const save = async (patch: Partial<MusicConfig>) => {
    const { db } = getFirebase();
    if (!db || !user) throw new Error("Not signed in.");
    const next: MusicConfig = { ...music, ...patch };
    await saveSettings(db, { christmasMusic: next }, user.uid);
    setSaved(true); window.setTimeout(() => setSaved(false), 1800);
  };

  // volume saves a moment after the slider stops
  useEffect(() => {
    if (vol === null || vol === music.volume) return;
    const id = window.setTimeout(() => { void save({ volume: vol }).then(() => setVol(null)).catch((e) => setErr(errText(e))); }, 600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol]);

  const pick = (slot: number, replace: MusicTrack | null) => {
    setErr(null);
    target.current = { slot, replace };
    if (fileRef.current) { fileRef.current.value = ""; fileRef.current.click(); }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const { storage } = getFirebase();
    if (!storage) return;
    if (!/\.mp3$/i.test(file.name) && file.type !== "audio/mpeg") { setErr("Choose an MP3 file."); return; }
    if (file.size > MUSIC_MAX_MB * 1024 * 1024) { setErr(`That file is ${mb(file.size)}. Songs can be up to ${MUSIC_MAX_MB} MB; export it at 128 kbps to make it smaller.`); return; }
    const { slot, replace } = target.current;
    const id = newMusicId();
    const path = `christmas-music/${id}.mp3`;
    const duration = await readDuration(file);
    const task = uploadBytesResumable(sRef(storage, path), file, { contentType: "audio/mpeg", cacheControl: "public, max-age=31536000" });
    setUploading({ slot, name: file.name, pct: 0, task });
    task.on("state_changed", (s) => setUploading((u) => (u ? { ...u, pct: Math.round((s.bytesTransferred / Math.max(1, s.totalBytes)) * 100) } : u)));
    try {
      await task;
      const url = await getDownloadURL(sRef(storage, path));
      const track: MusicTrack = { id, name: file.name.replace(/\.mp3$/i, ""), path, url, size: file.size, duration };
      const tracks = replace ? music.tracks.map((t) => (t.id === replace.id ? track : t)) : [...music.tracks, track].slice(0, MUSIC_SLOTS);
      await save({ tracks });
      if (replace?.path) await deleteObject(sRef(storage, replace.path)).catch(() => {});
    } catch (e) {
      if (!/canceled/i.test(String(e))) setErr(errText(e));
    } finally { setUploading(null); }
  };

  const remove = async (t: MusicTrack) => {
    if (!window.confirm(`Remove "${t.name}"? Members won't hear it any more.`)) return;
    const { storage } = getFirebase();
    setBusy(t.id); setErr(null);
    try {
      if (playing === t.id) { preview.current?.pause(); setPlaying(null); }
      await save({ tracks: music.tracks.filter((x) => x.id !== t.id) });
      if (storage && t.path) await deleteObject(sRef(storage, t.path)).catch(() => {});
    } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };

  const toggleOn = async (on: boolean) => {
    setBusy("on"); setErr(null);
    try { await save({ on }); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };

  const slots = Array.from({ length: MUSIC_SLOTS }, (_, i) => music.tracks[i] ?? null);
  const firstEmpty = slots.findIndex((s) => !s);

  return (
    <Card>
      <div className="flex items-start gap-3">
        <Music className="w-5 h-5 text-[#F5C66B] mt-0.5 shrink-0" aria-hidden />
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[14px] font-semibold text-text">Music during snow</p>
          <p className="m-0 text-[11px] text-text-muted">Plays quietly from the moment the snow starts until Santa arrives, then fades out. Everyone hears the same song at the same spot; a different one each drop.</p>
        </div>
        <label className="shrink-0 flex items-center gap-2 cursor-pointer">
          {busy === "on" && <Loader2 className="w-3.5 h-3.5 animate-spin text-text-muted" />}
          <span className="text-[11px] text-text-muted">{music.on ? "On" : "Off"}</span>
          <input type="checkbox" role="switch" aria-label="Music during snow" className="peer sr-only" checked={music.on} disabled={busy === "on"} onChange={(e) => void toggleOn(e.target.checked)} />
          <span className={cn("relative w-9 h-5 rounded-full transition peer-focus-visible:ring-2 peer-focus-visible:ring-[#F5C66B]/60", music.on ? "bg-green" : "bg-white/15")}>
            <span className={cn("absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all", music.on ? "left-[18px]" : "left-0.5")} />
          </span>
        </label>
      </div>

      <div className="flex items-center gap-3 mt-4">
        <span className="text-[12px] text-text-muted w-14">Volume</span>
        <input type="range" min={5} max={100} step={5} value={volume} onChange={(e) => setVol(Number(e.target.value))} className="flex-1 accent-[#F5C66B]" aria-label="Music volume" />
        <span className="text-[12px] text-text w-20 text-right tabular-nums">{volume}%{volume <= 35 ? " · low" : volume >= 70 ? " · loud" : ""}</span>
      </div>

      <p className="text-[11px] text-text-subtle mt-4 mb-1.5 m-0">Songs · {music.tracks.length} of {MUSIC_SLOTS} · MP3, up to {MUSIC_MAX_MB} MB each</p>
      <div className="flex flex-col gap-1.5">
        {slots.map((t, i) => {
          const up = uploading && uploading.slot === i ? uploading : null;
          if (up) {
            return (
              <div key={`u${i}`} className="flex items-center gap-2.5 rounded-lg border border-border bg-canvas px-2.5 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#F5C66B] shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="m-0 text-[12px] text-text truncate">{up.name}</p>
                  <div className="h-1 rounded bg-white/10 mt-1"><div className="h-1 rounded bg-green transition-all" style={{ width: `${up.pct}%` }} /></div>
                </div>
                <span className="text-[11px] text-text-muted tabular-nums">{up.pct}%</span>
                <button type="button" onClick={() => up.task?.cancel()} aria-label="Cancel upload" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-red"><X className="w-3.5 h-3.5" /></button>
              </div>
            );
          }
          if (!t) {
            if (i !== firstEmpty && firstEmpty !== -1 && i > firstEmpty) {
              return <div key={`e${i}`} className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[12px] text-text-subtle text-center">Empty</div>;
            }
            return (
              <button key={`e${i}`} type="button" disabled={!!uploading} onClick={() => pick(i, null)} className="rounded-lg border border-dashed border-[#F5C66B]/40 px-2.5 py-2 text-[12px] text-[#F5C66B] hover:bg-[#F5C66B]/5 flex items-center justify-center gap-1.5 disabled:opacity-50">
                <Upload className="w-3.5 h-3.5" /> Upload MP3
              </button>
            );
          }
          const on = playing === t.id;
          return (
            <div key={t.id} className="flex items-center gap-2.5 rounded-lg border border-border bg-canvas px-2.5 py-2">
              <button type="button" onClick={() => togglePreview(t)} aria-label={on ? `Pause ${t.name}` : `Play ${t.name}`} className={cn("w-8 h-8 rounded-lg shrink-0 flex items-center justify-center border", on ? "bg-[#F5C66B] border-[#F5C66B] text-[#2A1D05]" : "border-[#F5C66B]/50 text-[#F5C66B] hover:bg-[#F5C66B]/10")}>
                {on ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <div className="flex-1 min-w-0">
                <p className="m-0 text-[12px] text-text truncate">{t.name}</p>
                <p className={cn("m-0 text-[11px] tabular-nums", on ? "text-[#F5C66B]" : "text-text-subtle")}>{on ? `Playing ${fmtDuration(pos)} / ${fmtDuration(t.duration)}` : `${fmtDuration(t.duration)} · ${mb(t.size)}`}</p>
              </div>
              <button type="button" disabled={!!uploading} onClick={() => pick(i, t)} className="px-2.5 py-1 rounded-md border border-[#F5C66B]/50 text-[#F5C66B] text-[11px] font-medium hover:bg-[#F5C66B]/10 disabled:opacity-50">Replace</button>
              <button type="button" disabled={busy === t.id} onClick={() => void remove(t)} aria-label={`Remove ${t.name}`} className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-red disabled:opacity-50">
                {busy === t.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          );
        })}
      </div>
      <input ref={fileRef} type="file" accept="audio/mpeg,.mp3" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
      {err && <p className="text-[11px] text-red mt-2 m-0">{err}</p>}
      <p className="text-[11px] text-text-subtle mt-2 m-0">
        {saved ? <span className="text-green">Saved · </span> : null}
        Changes save right away. Members hear it only while the snow falls; the speaker button mutes it. Use only songs you have the rights to play publicly (Suno: made on a paid plan).
      </p>
    </Card>
  );
}
