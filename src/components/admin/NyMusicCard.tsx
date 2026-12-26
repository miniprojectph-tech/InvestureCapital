"use client";

/**
 * Admin › New Year › Show music: one slot per song (Firework, Titanium,
 * I Gotta Feeling, APT.). On upload the page finds the beats in the browser
 * (newyear-beats.ts), uploads the MP3 to Storage newyear-music/, saves the beat
 * map to newyear_music/{slot} and the song to settings/platform.newYear.songs.
 * Each slot has the show part (start/end), a fireworks shift and a preview.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Play, Square, Trash2, Upload, X } from "lucide-react";
import { ref as sRef, uploadBytesResumable, getDownloadURL, deleteObject } from "firebase/storage";
import { doc, setDoc, deleteDoc } from "firebase/firestore";
import { Card } from "@/components/Card";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings } from "@/lib/settings";
import { ENDINGS, MUSIC_MAX_MB, SONGS, clipSrc, cleanNewYear, useBeatMap, type BeatMap, type Ending, type EndingChoice, type NyConfig, type NySong } from "@/lib/newyear";
import { analyzeSong } from "@/lib/newyear-beats";
import { getSound } from "@/lib/sound";
import { Fx, Choreo, buildScript } from "@/lib/newyear-fx";
import { showBoomer, duckAudio } from "@/lib/newyear-sfx";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "") || "Something went wrong. Try again.";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;

export function NyMusicCard() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const cfg = useMemo(() => cleanNewYear(settings.newYear), [settings.newYear]);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);

  const save = async (patch: Partial<NyConfig>) => {
    const { db } = getFirebase();
    if (!db || !user) throw new Error("Not signed in.");
    await saveSettings(db, { newYear: { ...cfg, ...patch } }, user.uid);
    setSaved(true); window.setTimeout(() => setSaved(false), 1800);
  };
  const saveSong = (s: NySong) => save({ songs: [...cfg.songs.filter((x) => x.slot !== s.slot), s].sort((a, b) => a.slot - b.slot) });

  const [vol, setVol] = useState<number | null>(null);
  useEffect(() => {
    if (vol === null || vol === cfg.volume) return;
    const id = window.setTimeout(() => { void save({ volume: vol }).then(() => setVol(null)).catch((e) => setErr(errText(e))); }, 600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol]);
  const [fxVol, setFxVol] = useState<number | null>(null);
  useEffect(() => {
    if (fxVol === null || fxVol === cfg.fxVolume) return;
    const id = window.setTimeout(() => { void save({ fxVolume: fxVol }).then(() => setFxVol(null)).catch((e) => setErr(errText(e))); }, 600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxVol]);
  const testBoom = () => {
    const s = getSound();
    s.setNyLevel((fxVol ?? cfg.fxVolume) / 100);
    s.play("ny/boom-big", { bus: "ny", volume: 0.6 });
    s.play("ny/crackle", { bus: "ny", volume: 1.6 });
  };

  return (
    <Card>
      <div className="flex items-start gap-3">
        <span className="text-[20px] leading-none mt-0.5">🎆</span>
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[14px] font-semibold text-text">Show music</p>
          <p className="m-0 text-[11px] text-text-muted">One slot per song. Upload your recording into the slot with the same song name. The page listens to the file and marks the beats, so the fireworks land on them. Rounds play the songs in order: 1, 2, 3, 4, then 1 again.</p>
        </div>
        <label className="shrink-0 flex items-center gap-2 cursor-pointer">
          <span className="text-[11px] text-text-muted">Show {cfg.show ? "on" : "off"}</span>
          <input type="checkbox" role="switch" aria-label="Fireworks show before each round" className="peer sr-only" checked={cfg.show} onChange={(e) => void save({ show: e.target.checked }).catch((x) => setErr(errText(x)))} />
          <span className={cn("relative w-9 h-5 rounded-full transition", cfg.show ? "bg-green" : "bg-white/15")}><span className={cn("absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all", cfg.show ? "left-[18px]" : "left-0.5")} /></span>
        </label>
      </div>
      <div className="flex items-center gap-3 mt-3">
        <span className="text-[12px] text-text-muted w-14">Volume</span>
        <input type="range" min={5} max={100} step={5} value={vol ?? cfg.volume} onChange={(e) => setVol(Number(e.target.value))} className="flex-1 accent-[#F5C66B]" aria-label="Show music volume" />
        <span className="text-[12px] text-text w-12 text-right tabular-nums">{vol ?? cfg.volume}%</span>
      </div>
      <div className="flex items-center gap-3 mt-2">
        <span className="text-[12px] text-text-muted w-14 leading-tight">Fireworks</span>
        <input type="range" min={0} max={100} step={5} value={fxVol ?? cfg.fxVolume} onChange={(e) => setFxVol(Number(e.target.value))} className="flex-1 accent-[#F5C66B]" aria-label="Fireworks sound volume" />
        <span className="text-[12px] text-text w-12 text-right tabular-nums">{(fxVol ?? cfg.fxVolume) ? `${fxVol ?? cfg.fxVolume}%` : "Off"}</span>
        <button type="button" onClick={testBoom} className="shrink-0 rounded-lg border border-border px-2 py-1 text-[11px] text-text-muted hover:text-text">Test boom</button>
      </div>
      <p className="m-0 mt-1 text-[11px] text-text-subtle">Volume is the song; Fireworks is the booms, the rocket whistle and the pops. Members&apos; own phone volume and speaker switch still apply.</p>

      <div className="mt-2 divide-y divide-border">
        {SONGS.map((info) => (
          <SongSlot key={info.slot} info={info} song={cfg.songs.find((s) => s.slot === info.slot) ?? null} onSave={saveSong}
            onRemove={(slot) => save({ songs: cfg.songs.filter((x) => x.slot !== slot) })} onPreview={() => setPreview(info.slot)} onError={setErr}
            ending={cfg.endings[String(info.slot)] ?? "random"} onEnding={(e) => void save({ endings: { ...cfg.endings, [String(info.slot)]: e } }).catch((x) => setErr(errText(x)))} />
        ))}
      </div>
      {err && <p className="text-[11px] text-red mt-2 m-0">{err}</p>}
      <p className="text-[11px] text-text-subtle mt-3 m-0">
        {saved ? <span className="text-green">Saved · </span> : null}
        The bright part of the wave is what plays. Gold ticks are beats; tall ones are the big moments (chorus, drop), where the big clips come in. If the fireworks feel early or late in Preview, nudge &quot;Shift fireworks&quot;. A round with no song plays a 20-second show to a built-in beat.
      </p>
      {preview !== null && <ShowPreview slot={preview} song={cfg.songs.find((s) => s.slot === preview) ?? null} ending={cfg.endings[String(preview)] ?? "random"} volume={vol ?? cfg.volume} fxVolume={fxVol ?? cfg.fxVolume} onVolume={setVol} onFxVolume={setFxVol} onClose={() => setPreview(null)} />}
    </Card>
  );
}

/** The ending options, for a select. */
function EndingSelect({ value, onChange, label }: { value: EndingChoice; onChange: (e: EndingChoice) => void; label: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as EndingChoice)} aria-label={label}
      className="h-7 rounded-lg border border-border bg-canvas px-2 text-[12px] text-text">
      <option value="random">Random (different each round)</option>
      {ENDINGS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
    </select>
  );
}

function SongSlot({ info, song, onSave, onRemove, onPreview, onError, ending, onEnding }: {
  info: (typeof SONGS)[number]; song: NySong | null;
  onSave: (s: NySong) => Promise<void>; onRemove: (slot: number) => Promise<void>; onPreview: () => void; onError: (e: string | null) => void;
  ending: EndingChoice; onEnding: (e: EndingChoice) => void;
}) {
  const map = useBeatMap(song ? info.slot : null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<string | null>(null);
  const [pct, setPct] = useState(0);
  const [draft, setDraft] = useState<{ start: number; end: number; shift: number } | null>(null);
  const cur = draft ?? (song ? { start: song.start, end: song.end, shift: song.shift } : { start: 0, end: 0, shift: 0 });
  const dirty = !!draft && !!song && (draft.start !== song.start || draft.end !== song.end || draft.shift !== song.shift);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    onError(null);
    const { storage, db } = getFirebase();
    if (!storage || !db) return;
    if (!/\.mp3$/i.test(file.name) && file.type !== "audio/mpeg") { onError("Choose an MP3 file."); return; }
    if (file.size > MUSIC_MAX_MB * 1024 * 1024) { onError(`That file is ${mb(file.size)}. Songs can be up to ${MUSIC_MAX_MB} MB; export it at 128 kbps to make it smaller.`); return; }
    try {
      const a = await analyzeSong(file, info.bpm, setStep);
      setStep("Uploading…");
      const id = `slot${info.slot}-${Date.now().toString(36)}`;
      const path = `newyear-music/${id}.mp3`;
      const task = uploadBytesResumable(sRef(storage, path), file, { contentType: "audio/mpeg", cacheControl: "public, max-age=31536000" });
      task.on("state_changed", (s) => setPct(Math.round((s.bytesTransferred / Math.max(1, s.totalBytes)) * 100)));
      await task;
      const url = await getDownloadURL(sRef(storage, path));
      const beatMap: BeatMap = { slot: info.slot, bpm: a.bpm, beats: a.beats, strong: a.strong, energy: a.energy, rate: a.rate, duration: a.duration, peaks: a.peaks, updatedAt: Date.now() };
      await setDoc(doc(db, "newyear_music", String(info.slot)), beatMap);
      const old = song?.path;
      await onSave({ slot: info.slot, file: file.name, url, path, size: file.size, duration: Math.round(a.duration * 10) / 10, start: 0, end: Math.floor(a.duration), shift: 0, bpm: a.bpm, beats: a.beats.length, updatedAt: Date.now() });
      setDraft(null);
      if (old && old !== path) await deleteObject(sRef(storage, old)).catch(() => {});
    } catch (e) { onError(errText(e)); } finally { setStep(null); setPct(0); }
  };

  const remove = async () => {
    if (!song || !window.confirm(`Remove your "${info.title}" recording? Rounds will skip this song until you upload it again.`)) return;
    const { storage, db } = getFirebase();
    try {
      await onRemove(info.slot);
      if (storage && song.path) await deleteObject(sRef(storage, song.path)).catch(() => {});
      if (db) await deleteDoc(doc(db, "newyear_music", String(info.slot))).catch(() => {});
    } catch (e) { onError(errText(e)); }
  };

  return (
    <div className="grid grid-cols-[34px_1fr] gap-3 py-3.5">
      <span className="w-[34px] h-[34px] rounded-[10px] bg-[#1c1838] border border-[#4a3f7a] flex items-center justify-center font-mono font-extrabold text-[15px] text-[#F5C66B]">{info.slot}</span>
      <div className="min-w-0">
        <p className="m-0 text-[14px] font-bold text-text">{info.title} <span className="font-normal text-[12px] text-text-muted ml-1">{info.artist} · about {info.bpm} BPM</span></p>
        <label className="mt-1 flex items-center gap-2 text-[11px] text-text-muted">Ending <EndingSelect value={ending} onChange={onEnding} label={`Ending for ${info.title}`} /></label>
        {step ? (
          <div className="mt-2 rounded-lg border border-border bg-canvas px-3 py-2 text-[12px] text-text flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#F5C66B]" /> {step}{step.startsWith("Uploading") ? ` ${pct}%` : ""}
          </div>
        ) : song ? (
          <>
            <p className="m-0 mt-0.5 text-[12px] text-text-muted"><span className="text-green font-semibold">✓ Uploaded</span> · {song.file || "song.mp3"} · {mmss(song.duration)} · {song.beats} beats found ({song.bpm} BPM){map ? ` · ${map.strong.length} big moment${map.strong.length === 1 ? "" : "s"}` : ""}</p>
            <Wave map={map} duration={song.duration} start={cur.start} end={cur.end} shift={cur.shift} />
            <div className="mt-2 grid sm:grid-cols-3 gap-2 text-[11px] text-text-muted">
              <label className="flex flex-col gap-1">Show starts at <b className="text-text font-mono">{mmss(cur.start)}</b>
                <input type="range" min={0} max={Math.max(0, song.duration - 10)} step={0.5} value={cur.start} onChange={(e) => { const v = Number(e.target.value); setDraft({ ...cur, start: v, end: Math.max(cur.end, v + 10) }); }} className="accent-[#F5C66B]" />
              </label>
              <label className="flex flex-col gap-1">Show ends at <b className="text-text font-mono">{mmss(cur.end)} <span className="text-text-muted font-sans">({mmss(cur.end - cur.start)} show)</span></b>
                <input type="range" min={10} max={song.duration} step={0.5} value={cur.end} onChange={(e) => { const v = Number(e.target.value); setDraft({ ...cur, end: v, start: Math.min(cur.start, v - 10) }); }} className="accent-[#F5C66B]" />
              </label>
              <label className="flex flex-col gap-1">Shift fireworks <b className="text-text font-mono">{cur.shift > 0 ? "+" : ""}{cur.shift.toFixed(2)} s</b>
                <input type="range" min={-1} max={1} step={0.05} value={cur.shift} onChange={(e) => setDraft({ ...cur, shift: Number(e.target.value) })} className="accent-[#F5C66B]" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2 mt-2">
              {dirty && <button type="button" onClick={() => void onSave({ ...song, ...cur }).then(() => setDraft(null)).catch((e) => onError(errText(e)))} className="h-8 px-3 rounded-lg bg-green text-[#052418] text-[12px] font-semibold">Save show part</button>}
              {dirty && <button type="button" onClick={() => setDraft(null)} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text-muted">Undo</button>}
              <button type="button" onClick={onPreview} disabled={dirty} title={dirty ? "Save first" : undefined} className="h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold inline-flex items-center gap-1 disabled:opacity-50"><Play className="w-3.5 h-3.5" /> Preview show</button>
              <button type="button" onClick={() => fileRef.current?.click()} className="h-8 px-3 rounded-lg border border-[#F5C66B]/50 text-[#F5C66B] text-[12px]">Replace file</button>
              <button type="button" onClick={() => void remove()} aria-label={`Remove ${info.title}`} className="h-8 w-8 rounded-lg border border-border text-text-muted hover:text-red flex items-center justify-center"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          </>
        ) : (
          <button type="button" onClick={() => fileRef.current?.click()} className="mt-2 w-full rounded-lg border-[1.5px] border-dashed border-[#3b4a7a] px-3 py-3 text-[12.5px] text-text-muted hover:border-[#F5C66B]/60 text-center">
            <Upload className="w-4 h-4 inline mr-1 text-[#F5C66B]" /><b className="text-text">Upload your recording of &quot;{info.title}&quot;</b><br />MP3, up to {MUSIC_MAX_MB} MB. The beats are found right here before it uploads.
          </button>
        )}
        <input ref={fileRef} type="file" accept="audio/mpeg,.mp3" className="hidden" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
    </div>
  );
}

function Wave({ map, duration, start, end, shift }: { map: BeatMap | null; duration: number; start: number; end: number; shift: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !duration) return;
    const w = (c.width = c.clientWidth * 2), h = (c.height = 116);
    const x = c.getContext("2d");
    if (!x) return;
    x.clearRect(0, 0, w, h);
    const px = (t: number) => (t / duration) * w;
    const peaks = map?.peaks ?? [];
    const bw = w / Math.max(1, peaks.length);
    peaks.forEach((p, i) => {
      const t = (i / peaks.length) * duration, bh = Math.max(2, (Math.min(100, p) / 100) * (h - 26));
      x.fillStyle = t >= start && t <= end ? "#9a8cf0" : "#2a3458";
      x.fillRect(i * bw, (h - 20) / 2 - bh / 2, Math.max(1, bw - 1), bh);
    });
    for (const b of map?.beats ?? []) {
      const t = b / 1000 + shift;
      if (t < start || t > end) continue;
      x.fillStyle = "rgba(245,198,107,.55)"; x.fillRect(px(t), h - 14, 1.5, 10);
    }
    for (const s of map?.strong ?? []) { const t = s / 1000 + shift; if (t >= start && t <= end) { x.fillStyle = "#ffdd8a"; x.fillRect(px(t), 2, 3, h - 4); } }
    x.fillStyle = "rgba(7,11,22,.55)"; x.fillRect(0, 0, px(start), h); x.fillRect(px(end), 0, w - px(end), h);
    for (const t of [start, end]) { x.fillStyle = "#F5C66B"; x.fillRect(px(t) - 2, 0, 4, h); }
  }, [map, duration, start, end, shift]);
  return <canvas ref={ref} className="block w-full h-[58px] mt-2 rounded-lg bg-canvas border border-border" />;
}

function playFrom(a: HTMLAudioElement, volume: number, at: number) {
  a.volume = volume;
  a.currentTime = at;
  return a.play();
}

/** Plays the song with its show, phone-sized, on this page only (members see nothing). */
function ShowPreview({ slot, song, ending, volume, fxVolume, onVolume, onFxVolume, onClose }: {
  slot: number; song: NySong | null; ending: EndingChoice; volume: number; fxVolume: number;
  onVolume: (v: number) => void; onFxVolume: (v: number) => void; onClose: () => void;
}) {
  const info = SONGS.find((s) => s.slot === slot)!;
  const map = useBeatMap(song ? slot : null);
  const boxRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const v0 = useRef<HTMLVideoElement>(null), v1 = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  // try any ending here (the song keeps the one chosen under it); which one this play got
  const [tryEnding, setTryEnding] = useState<EndingChoice>(ending);
  const [got, setGot] = useState<Ending | null>(null);
  // live mix: drag while it plays; the card saves the values
  const volRef = useRef(volume);
  useEffect(() => { volRef.current = volume; const a = audioRef.current; if (a && !a.paused) a.volume = volume / 100; }, [volume]);
  useEffect(() => { getSound().setNyLevel(fxVolume / 100); }, [fxVolume]);

  useEffect(() => () => { audioRef.current?.pause(); }, []);
  const start = () => {
    if (!song) return;
    if (!audioRef.current) audioRef.current = new Audio(song.url);
    getSound().ensure();
    void playFrom(audioRef.current, volume / 100, song.start).then(() => setPlaying(true)).catch(() => setPlaying(false));
  };
  const stop = () => { audioRef.current?.pause(); setPlaying(false); };

  useEffect(() => {
    if (!playing || !song) return;
    const cv = cvRef.current, box = boxRef.current, a = audioRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !box || !a || !ctx) return;
    const W = box.clientWidth, H = box.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fx = new Fx(W, H);
    // no seed: every Play is a fresh mix of shapes and clips
    const script = buildScript({ map, start: song.start * 1000, end: song.end * 1000, shift: song.shift * 1000, bpm: info.bpm, clips: info.clips, style: info.style, finale: true, ending: tryEnding, slot });
    setGot(script.ending);
    const ch = new Choreo(script, info.palette);
    const boom = showBoomer(() => duckAudio(a, () => volRef.current / 100, () => !a.paused));
    const vids = [v0.current!, v1.current!];
    let vc = 0, raf = 0, last = performance.now();
    const cut = (name: string | null, op: number) => {
      if (!name || op <= 0) { vids.forEach((v) => { v.style.opacity = "0"; }); return; }
      const next = vids[vc ^ 1], curV = vids[vc];
      next.src = clipSrc(name);
      void next.play().catch(() => {});
      next.style.opacity = String(op); curV.style.opacity = "0"; vc ^= 1;
    };
    const loop = (t: number) => {
      const dt = t - last; last = t;
      const st = a.currentTime * 1000;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "rgba(5,7,20,0.42)"; ctx.fillRect(0, 0, W, H);
      const c = ch.tick(st, fx, boom); if (c) cut(c.name, c.opacity);
      fx.draw(ctx, st, dt);
      setPos(a.currentTime);
      if (a.currentTime >= song.end) { a.pause(); setPlaying(false); ctx.clearRect(0, 0, W, H); vids.forEach((v) => { v.style.opacity = "0"; v.pause(); }); return; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); vids.forEach((v) => { v.style.opacity = "0"; v.pause(); }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, song, map, info]);

  return (
    <div className="fixed inset-0 z-[90] bg-black/75 flex items-center justify-center p-4" role="dialog" aria-label={`Preview the ${info.title} show`}>
      <div className="w-full max-w-[380px] rounded-2xl border border-border bg-card p-3">
        <div className="flex items-center gap-2 mb-2">
          <b className="text-[13px] text-text flex-1">Preview · {info.title}</b>
          <button type="button" onClick={() => { stop(); onClose(); }} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center text-text-muted hover:text-text"><X className="w-4 h-4" /></button>
        </div>
        <div ref={boxRef} className="relative h-[min(520px,58vh)] rounded-xl overflow-hidden bg-[#0B1020]">
          <div className="absolute inset-0 p-3 flex flex-col justify-end gap-2 text-[12px] text-[#cfd6ee]">
            {["Good evening team!", "ready na ako", "Happy New Year in advance!", "go go go", "ang ganda!"].map((m, i) => (
              <div key={i} className={cn("max-w-[75%] rounded-xl border border-border px-2.5 py-1.5", i % 2 ? "self-end bg-[#163a2b]" : "bg-[#141B30]")}>{m}</div>
            ))}
          </div>
          <canvas ref={cvRef} className="absolute inset-0 w-full h-full" />
          <video ref={v0} muted playsInline loop className="absolute inset-0 w-full h-full object-cover mix-blend-screen opacity-0 transition-opacity duration-500" />
          <video ref={v1} muted playsInline loop className="absolute inset-0 w-full h-full object-cover mix-blend-screen opacity-0 transition-opacity duration-500" />
          {playing && song && pos - song.start < 4 && (
            <div className="absolute left-3 right-3 top-3 mx-auto max-w-[230px] rounded-xl border border-[#6d5fb0]/50 bg-[#0e1226]/90 px-3 py-2 text-center text-[#e6e0ff] animate-[ny-intro_4s_ease-in-out_forwards]">
              <span className="block text-[10px] uppercase tracking-[0.12em] text-[#cfc8ff]">🎆 New Year fireworks show</span>
              <b className="block text-[15px] text-white">{info.title}</b>
            </div>
          )}
          {playing && song && (
            <div className="absolute left-1/2 bottom-3 -translate-x-1/2 rounded-full border border-[#6d5fb0]/50 bg-[#0e1226]/85 px-3 py-1 text-[11px] text-[#e6e0ff] whitespace-nowrap">
              🎵 <b className="text-white">{info.title}</b> · <span className="tabular-nums">{mmss(Math.max(0, song.end - pos))}</span> left
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 mt-2">
          {playing
            ? <button type="button" onClick={stop} className="h-9 px-3 rounded-lg border border-border text-[12px] text-text inline-flex items-center gap-1"><Square className="w-3.5 h-3.5" /> Stop</button>
            : <button type="button" onClick={start} disabled={!song} className="h-9 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold inline-flex items-center gap-1 disabled:opacity-50"><Play className="w-3.5 h-3.5" /> Play</button>}
          <span className="text-[12px] text-text-muted tabular-nums">{song ? `${mmss(Math.max(0, pos - song.start))} / ${mmss(song.end - song.start)}` : "No song uploaded"}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-text-muted">
          <span>Try ending</span>
          <EndingSelect value={tryEnding} onChange={(e) => { setTryEnding(e); stop(); }} label="Ending to try in this preview" />
          {got && playing && <span>· this play ends with <b className="text-text">{ENDINGS.find((e) => e.id === got)?.label}</b></span>}
        </div>
        <p className="m-0 mt-1 text-[10.5px] text-text-subtle">Each Play mixes the shapes and clips differently, like a new round. To keep one ending for this song, choose it under the song.</p>
        <div className="mt-3 rounded-lg border border-border px-3 py-2">
          <p className="m-0 mb-1.5 text-[11px] text-text-muted">Mix · drag while it plays. Saves for every round.</p>
          <label className="flex items-center gap-2.5 text-[12px] text-text-muted">
            <span className="w-16">Music</span>
            <input type="range" min={5} max={100} step={5} value={volume} onChange={(e) => onVolume(Number(e.target.value))} className="flex-1 accent-[#F5C66B]" aria-label="Song volume" />
            <span className="w-10 text-right text-text tabular-nums">{volume}%</span>
          </label>
          <label className="flex items-center gap-2.5 mt-1.5 text-[12px] text-text-muted">
            <span className="w-16">Fireworks</span>
            <input type="range" min={0} max={100} step={5} value={fxVolume} onChange={(e) => onFxVolume(Number(e.target.value))} className="flex-1 accent-[#F5C66B]" aria-label="Fireworks sound volume" />
            <span className="w-10 text-right text-text tabular-nums">{fxVolume ? `${fxVolume}%` : "Off"}</span>
          </label>
        </div>
      </div>
    </div>
  );
}
