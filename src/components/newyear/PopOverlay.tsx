"use client";

/**
 * Pop 2027, drawn over the Community Room chat (the chat stays visible behind it).
 *  show — a fireworks show to the round's song; clips blend over the chat and
 *         code-drawn shells burst on the song's beats
 *  rise — balloons with 2, 0 or 7 float up and settle; a countdown so everyone starts together
 *  play — the launcher swings; FIRE sends a firework; the first pop ends your round
 *         (in a last-chance rush round: 20 fireworks, balloons keep coming, a fixed timer)
 *  done — the result, then back to the chat
 * Also: the 2027 board chip (spares, trades, the lucky-spot picker) and the
 * reveal on New Year's Eve (cfg.revealAt). The round comes from newyear_live/round;
 * every pop goes through the nyShot Cloud Function, which decides who was first.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Music, Rocket, Volume2, VolumeX, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSound } from "@/lib/sound";
import {
  DEFAULT_CLIPS, DIGITS, NEED, RISE_MS, SPOTS, balloonSpots, clipSrc, nyPickSpot, nyShot, nyTrade, roundPhase, rushVisible, songInfo, useBeatMap, wordTiles,
  type Digit, type NyConfig, type NyPlayer, type NyReveal, type NyRound, type NyRush, type NySpots,
  revealWhen,
} from "@/lib/newyear";
import { Fx, Choreo, buildScript, seedOf } from "@/lib/newyear-fx";
import { showBoomer } from "@/lib/newyear-sfx";
import { showMusic, useShowMusic } from "@/lib/newyear-music";
import { friendlyError } from "@/lib/errors";

const BALLOON: Record<Digit, string> = { "2": "/newyear/balloon-red.webp", "0": "/newyear/balloon-blue.webp", "7": "/newyear/balloon-gold.webp" };
const POP_COLOR: Record<Digit, string> = { "2": "#ff5d73", "0": "#5b8cff", "7": "#F5C66B" };
const DEFAULT_PALETTE = [["#FFD27A", "#FFF1C2"], ["#ff5d73", "#ffc2cc"], ["#6FA8FF", "#d6e5ff"], ["#3DD68C", "#c8f7df"], ["#ff7ad9", "#ffd3f2"]];
const errText = (e: unknown) => friendlyError(e, "Couldn't reach the game. Try again.");
/** How long the "Now playing" card stays at the start of the show. */
const INTRO_MS = 4000;
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
/** The launcher swings the same way on every phone: the angle comes from the time since GO. */
const aimAt = (sinceGo: number) => Math.sin(sinceGo / 650) * 1.05;

function useImages(srcs: string[]) {
  const ref = useRef<Record<string, HTMLImageElement>>({});
  useEffect(() => {
    for (const s of srcs) if (!ref.current[s]) { const im = new Image(); im.src = s; ref.current[s] = im; }
  }, [srcs]);
  return ref;
}

type Props = {
  round: NyRound | null;
  uid: string;
  /** Server clock minus this phone's clock. */
  offset: number;
  cfg: NyConfig;
  player: NyPlayer | null;
  spots: NySpots | null;
  reveal: NyReveal | null;
  isAdmin: boolean;
  /** The board panel's open state; its chip lives in the room header (NyBoardChip). */
  board: [boolean, React.Dispatch<React.SetStateAction<boolean>>];
  /** The last-chance rush shown to this member (the real one, or an admin's practice run). */
  rush: NyRush | null;
  /** An admin's practice rush: practice board and spots (no spot picking, no real records). */
  practice: boolean;
};

type Result = { kind: "pop"; d: Digit; spare: boolean; completed: boolean; spot?: number | null } | { kind: "out" } | { kind: "taken" };

const HIDE_KEY = "nyRushHidden";

/**
 * Rush places: a fan around the cannon (which swings about ±60°), each place on its own line
 * from the cannon at one of three depths, so no balloon hides another one behind it.
 * Worked out for screens from 320×480 phones to wide desktops and short windows (every line
 * clears its neighbours by the hit size plus the wobble). Returned as fractions of the box.
 */
/**
 * The rush's patterns, one per round in this order (the same for everyone). Each is a curve
 * seen from the cannon: every balloon on its own line at its own angle, so none hides another.
 * shape(u, k): how far along its line a place sits (0..1 of the room there), u = -1 (left) .. 1 (right).
 */
const RUSH_PATTERNS: { name: string; shape: (u: number, k: number) => number; fan?: true }[] = [
  { name: "Rainbow", shape: () => 1 },
  { name: "Heart", shape: (u) => 0.72 + 0.28 * Math.sin(Math.PI * Math.abs(u)) },
  { name: "Crown", shape: (u) => 0.74 + 0.26 * Math.abs(Math.cos(2.5 * Math.PI * u)) },
  { name: "Flower", shape: (u) => 0.7 + 0.3 * Math.abs(Math.cos(1.5 * Math.PI * u)) },
  { name: "Butterfly", shape: (u) => 0.68 + 0.32 * Math.abs(u) },
  { name: "Mountain", shape: (u) => 1 - 0.32 * Math.pow(Math.abs(u), 1.3) },
  { name: "Fan", shape: (_u, k) => [0.82, 1, 0.9][k % 3], fan: true },
];
export const rushPattern = (rk: number | undefined) => RUSH_PATTERNS[((rk ?? 1) - 1) % RUSH_PATTERNS.length];

/**
 * Rush places for this round's pattern, around the cannon (which swings about ±60°). Nothing above
 * the top 20% of the box (the room's header and pinned message sit there, same line as the regular
 * rounds) or past the sides. Checked for screens from 320×480 phones to wide desktops and short
 * windows: each line clears its neighbours by the hit size plus the wobble. Returned as fractions of the box.
 */
function fanSpots(id: string, n: number, W: number, H: number, R: number, rk: number | undefined): { x: number; y: number; ph: number }[] {
  const cx = W / 2, cy = H - 168, span = (58 * Math.PI) / 180, top = Math.max(58 + R, H * 0.2);
  const pat = rushPattern(rk);
  const a = W / 2 - R - 4, b = cy - top;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const out: { x: number; y: number; ph: number }[] = [];
  for (let k = 0; k < n; k++) {
    const th = n > 1 ? -span + (2 * span * k) / (n - 1) : 0;
    const sn = Math.sin(th), s = Math.abs(sn), c = Math.cos(th);
    // the room along this line: to the sides and the top line (the fan), or to an oval that fills the box (the shapes)
    const room = pat.fan
      ? Math.max(R * 3, Math.min(s > 1e-6 ? a / s : Infinity, b / c, cy * 1.1))
      : 1 / Math.sqrt((sn / a) ** 2 + (c / b) ** 2);
    const d = pat.shape(th / span, k) * room;
    h = Math.imul(h ^ k, 16777619);
    out.push({ x: (cx + d * sn) / W, y: (cy - d * c) / H, ph: ((h >>> 0) / 4294967296) * 6.283 });
  }
  return out;
}

export function PopOverlay({ round: roundIn, uid, offset, cfg, player, spots, reveal, isAdmin, board, rush, practice }: Props) {
  const [now, setNow] = useState(() => Date.now() + offset);
  // a member with a spot can hide the rush (balloons, cannon, show, break card) and keep the chat clear; remembered on this device for this rush
  const [hiddenRid, setHiddenRid] = useState<string | null>(() => { try { return typeof window === "undefined" ? null : window.localStorage.getItem(HIDE_KEY); } catch { return null; } });
  const canHide = !!roundIn?.rush && !!rush?.rid && !!player?.completedAt;
  const rushHidden = canHide && hiddenRid === rush!.rid;
  const setRushHidden = (h: boolean) => {
    const v = h && rush?.rid ? rush.rid : null;
    setHiddenRid(v);
    try { if (v) window.localStorage.setItem(HIDE_KEY, v); else window.localStorage.removeItem(HIDE_KEY); } catch { /* private mode: this visit only */ }
  };
  const round = rushHidden ? null : roundIn;
  const phase = roundPhase(round, now);
  const live = phase !== "idle";
  const revealOn = !!reveal && (reveal.audience === "everyone" || isAdmin) && now >= reveal.at - 1500 && now < reveal.at + 20 * 60_000;
  const midnight = cfg.mode === "everyone" && now >= cfg.revealAt - 10_000 && now < cfg.revealAt + 120_000 && !reveal;
  useEffect(() => {
    const fast = !!round || !!reveal || cfg.mode !== "off";
    const id = window.setInterval(() => setNow(Date.now() + offset), fast ? 250 : 5000);
    return () => window.clearInterval(id);
  }, [round, reveal, offset, cfg.mode]);

  /* ── per-round state (fireworks left, done, result) ── */
  const [shotsLeft, setShotsLeft] = useState(3);
  const [myDone, setMyDone] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roundId = round?.id ?? null;
  const [seenRound, setSeenRound] = useState<string | null>(null);
  if (roundId !== seenRound) { setSeenRound(roundId); setShotsLeft(round?.shots ?? 3); setMyDone(false); setResult(null); }
  useEffect(() => { if (!toast) return; const t = window.setTimeout(() => setToast(null), 2200); return () => window.clearTimeout(t); }, [toast]);
  useEffect(() => { if (!result || result.kind === "pop" && result.completed) return; const t = window.setTimeout(() => setResult(null), 5000); return () => window.clearTimeout(t); }, [result]);
  const finished = !!player?.completedAt;

  /* ── refs the animation loop reads ── */
  const boxRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const vRefs = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const roundRef = useRef(round);
  const offRef = useRef(offset);
  const fxRef = useRef<Fx>(new Fx());
  const rocketRef = useRef<{ x: number; y: number; vx: number; vy: number; a: number } | null>(null);
  const pendingRef = useRef<Set<number>>(new Set());
  const stateRef = useRef({ shotsLeft, myDone, finished, busy });
  const cfgRef = useRef(cfg);
  const revealOnRef = useRef(revealOn);
  const midnightRef = useRef(midnight);
  // the animation loop and the FIRE handler read the latest values through these
  useLayoutEffect(() => {
    roundRef.current = round; offRef.current = offset; cfgRef.current = cfg;
    stateRef.current = { shotsLeft, myDone, finished, busy };
    revealOnRef.current = revealOn; midnightRef.current = midnight;
  });
  const [flying, setFlying] = useState(false);
  const imgs = useImages(useMemo(() => [...Object.values(BALLOON), "/newyear/launcher.webp", "/newyear/rocket.webp"], []));

  /* ── the show's song, beat map and script ── */
  const songSlot = round?.song ?? null;
  const song = useMemo(() => (songSlot ? cfg.songs.find((s) => s.slot === songSlot) ?? null : null), [songSlot, cfg.songs]);
  const info = songInfo(round?.song);
  const map = useBeatMap(phase === "show" ? round?.song : null);
  const script = useMemo(() => {
    if (!round || round.showMs <= 0) return null;
    const start = song ? song.start * 1000 : 0;
    // seeded by the round: everyone in the room gets the same shapes, clip order and ending
    return buildScript({
      map: song ? map : null, start, end: start + round.showMs, shift: song ? song.shift * 1000 : 0, bpm: info?.bpm ?? 124,
      clips: info?.clips ?? DEFAULT_CLIPS, style: info?.style, finale: true, seed: seedOf(round.id), slot: round.song ?? null,
      ending: round.song ? cfg.endings[String(round.song)] ?? "random" : "random",
    });
  }, [round, song, map, info, cfg.endings]);
  const choreoRef = useRef<Choreo | null>(null);
  useEffect(() => { choreoRef.current = script ? new Choreo(script, info?.palette ?? DEFAULT_PALETTE) : null; }, [script, info]);
  /** Song (file) time in ms: what the member hears when the song plays, otherwise the show clock. */
  const songTime = useCallback(() => {
    const r = roundRef.current;
    const heard = showMusic().time();
    if (heard !== null) return heard * 1000;
    return Date.now() + offRef.current - (r?.showAt ?? 0) + (song ? song.start * 1000 : 0);
  }, [song]);

  /* ── music during the show ── */
  const { state: musicState, soundOn } = useShowMusic();
  useEffect(() => { getSound().setNyLevel(cfg.fxVolume / 100); }, [cfg.fxVolume]);
  const showKey = phase === "show" && song && cfg.show && soundOn ? round!.id : null;
  useEffect(() => {
    const p = showMusic();
    if (!showKey || !song) { if (p.key) p.stop(300); return; }
    p.start(showKey, song.url, (Date.now() + offset - round!.showAt) / 1000 + song.start, cfg.volume);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showKey, song, cfg.volume]);
  useEffect(() => () => showMusic().stop(300), []);

  /* ── clips ── */
  const vcur = useRef(0);
  const cutTo = useCallback((name: string | null, opacity: number) => {
    const vs = vRefs.map((r) => r.current);
    if (!vs[0] || !vs[1]) return;
    if (!name || opacity <= 0) { vs.forEach((v) => { v!.style.opacity = "0"; }); return; }
    const next = vs[vcur.current ^ 1]!, cur = vs[vcur.current]!;
    const src = clipSrc(name);
    if (!next.src.endsWith(src)) next.src = src;
    try { next.currentTime = 0; } catch { /* not loaded */ }
    void next.play().catch(() => {});
    next.style.opacity = String(opacity);
    cur.style.opacity = "0";
    window.setTimeout(() => { if (cur.style.opacity === "0") cur.pause(); }, 700);
    vcur.current ^= 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (phase !== "show") vRefs.forEach((r) => { const v = r.current; if (v) { v.style.opacity = "0"; window.setTimeout(() => v.pause(), 700); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  /* ── others' pops: a burst and a line in the feed ── */
  const [feed, setFeed] = useState<{ key: string; text: string }[]>([]);
  const seenPops = useRef<Set<string>>(new Set());
  const layout = useRef<{ W: number; H: number; R: number; spots: { x: number; y: number; ph: number }[] }>({ W: 0, H: 0, R: 30, spots: [] });
  useEffect(() => {
    if (!round) return;
    const fresh = (round.pops ?? []).filter((p) => !seenPops.current.has(`${round.id}:${p.i}`));
    if (!fresh.length) return;
    fresh.forEach((p) => seenPops.current.add(`${round.id}:${p.i}`));
    // our own pops arrive here too: they're no longer "on the way" (left pending, they'd stay hidden in the next round)
    for (const p of fresh) if (p.uid === uid) pendingRef.current.delete(p.i);
    const others = fresh.filter((p) => p.uid !== uid);
    const L = layout.current;
    for (const p of others) {
      const s = L.spots[round.rush ? p.i % (round.slots || 10) : p.i];
      if (s && !pendingRef.current.has(p.i)) { fxRef.current.pop(s.x * L.W, s.y * L.H, POP_COLOR[p.d]); getSound().play("ny/boom-small", { bus: "ny", volume: 0.3, rate: 1.05 + Math.random() * 0.15, pan: (s.x - 0.5) * 1.3 }); }
      pendingRef.current.delete(p.i);
    }
    if (!others.length) return;
    const add = others.slice(-3).map((p) => ({ key: `${round.id}:${p.i}`, text: `${p.name} popped a ${p.d}` }));
    const r = requestAnimationFrame(() => setFeed((f) => [...add.reverse(), ...f].slice(0, 4)));
    const t = window.setTimeout(() => setFeed((f) => f.filter((x) => !add.some((a) => a.key === x.key))), 2600);
    return () => { cancelAnimationFrame(r); window.clearTimeout(t); };
  }, [round, uid]);

  /* ── firing ── */
  const send = useCallback(async (roundId: string, i: number) => {
    try {
      const res = await nyShot(roundId, i);
      setShotsLeft(res.left);
      const rushNow = !!roundRef.current?.rush;
      if (res.result === "pop" && res.d && rushNow && !res.completed) {
        // the rush: a pop doesn't end the round; a short note instead of the card
        if (res.left <= 0) { setMyDone(true); setResult({ kind: "out" }); }
        else setToast(res.spare ? `A spare ${res.d} · ${res.left} left` : `Got a ${res.d}! · ${res.left} left`);
        getSound().play("slot/win-small");
      } else if (res.result === "pop" && res.d) {
        setMyDone(true);
        setResult({ kind: "pop", d: res.d, spare: !!res.spare, completed: !!res.completed, spot: res.spot ?? null });
        getSound().play(res.completed ? "slot/win-big" : "slot/win-small");
      } else if (res.result === "taken") {
        pendingRef.current.delete(i);
        if (res.left <= 0) { setMyDone(true); setResult({ kind: rushNow ? "out" : "taken" }); }
        else setToast(`Someone popped it first! ${res.left} firework${res.left === 1 ? "" : "s"} left`);
      } else {
        if (res.left <= 0) { setMyDone(true); setResult({ kind: "out" }); }
        else setToast(`Missed! ${res.left} firework${res.left === 1 ? "" : "s"} left`);
      }
    } catch (e) {
      pendingRef.current.delete(i);
      const t = errText(e);
      setToast(t);
      if (/done|finished|no fireworks|only for|active plan|suspended|over|time is up/i.test(t)) setMyDone(true);
      else setShotsLeft((n) => n + 1); // not counted by the server: give it back
    } finally { if (i >= 0) setBusy(false); }
  }, []);
  // Shots go to the server one at a time, in order, at least 320 ms apart. A miss
  // doesn't hold the cannon (the next firework is ready as soon as it lands); a hit
  // does, until the server says whether it was ours (a pop ends the round).
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const lastCallRef = useRef(0);
  const shoot = useCallback((i: number) => {
    const r = roundRef.current;
    if (!r) return;
    // a normal round waits for a hit's answer (a pop ends it); a rush round keeps firing
    if (i >= 0 && !r.rush) setBusy(true);
    queueRef.current = queueRef.current.then(async () => {
      const wait = lastCallRef.current + 320 - Date.now();
      if (wait > 0) await new Promise((ok) => window.setTimeout(ok, wait));
      lastCallRef.current = Date.now();
      await send(r.id, i);
    });
  }, [send]);


  const fire = () => {
    const r = roundRef.current, st = stateRef.current;
    if (!r || roundPhase(r, Date.now() + offRef.current) !== "play" || rocketRef.current || st.busy || st.myDone || st.finished || st.shotsLeft <= 0) return;
    const L = layout.current;
    const a = aimAt(Date.now() + offRef.current - r.goAt);
    const len = L.H * 0.085;
    const bx = L.W / 2, by = L.H - 168;
    const sp = L.H / 620; // px per ms
    rocketRef.current = { x: bx + Math.sin(a) * len, y: by - Math.cos(a) * len, vx: Math.sin(a) * sp, vy: -Math.cos(a) * sp, a };
    setShotsLeft((n) => n - 1);
    setFlying(true);
    getSound().play("ny/launch", { bus: "ny", volume: 0.45 });
  };

  /* ── the animation loop ── */
  const animate = live || revealOn || midnight;
  useEffect(() => {
    const cv = cvRef.current, box = boxRef.current;
    if (!animate || !cv || !box) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fit = () => {
      const W = box.clientWidth, H = box.clientHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`; cv.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fxRef.current.resize(W, H);
      const r = roundRef.current;
      const n = r?.rush ? r.slots || 10 : r?.balloons.length ?? 0;
      const cols = n <= 8 ? 4 : n <= 20 ? 5 : n <= 36 ? 6 : 7;
      if (r?.rush) {
        const R = Math.max(14, Math.min(30, W * 0.0487, (H - 168) * 0.035));
        layout.current = { W, H, R, spots: fanSpots(r.id, n, W, H, R, r.rk) };
      } else layout.current = { W, H, R: Math.max(16, Math.min(34, (W * 0.86) / cols * 0.34)), spots: r ? balloonSpots(r.id, n) : [] };
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(box);
    let raf = 0, last = performance.now(), lastTick = -1, lastId = roundRef.current?.id, lastPh = roundPhase(roundRef.current, Date.now() + offRef.current);
    // iPhone: let the fireworks play even with the silent switch on, like the song does
    const sess = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    const prevType = sess?.type;
    try { if (sess) sess.type = "playback"; } catch { /* older iOS */ }
    // the show's bursts: booms under the song (big ones on the loud parts, a crackle on the biggest)
    const boom = showBoomer(() => { if (cfgRef.current.fxVolume > 0) showMusic().duck(); });
    const loop = (t: number) => {
      const dt = t - last; last = t;
      const r = roundRef.current;
      if (r?.id !== lastId) { lastId = r?.id; pendingRef.current.clear(); fit(); fxRef.current.clear(); if (rocketRef.current) { rocketRef.current = null; setFlying(false); } }
      const nowS = Date.now() + offRef.current;
      const ph = roundPhase(r, nowS);
      const { W, H, R, spots } = layout.current;
      const fx = fxRef.current;
      ctx.clearRect(0, 0, W, H);
      // a light tint so fireworks pop and the chat still shows through
      if (ph === "show" || ph === "rise" || ph === "play") { ctx.fillStyle = ph === "show" ? "rgba(5,7,20,0.42)" : "rgba(8,11,26,0.34)"; ctx.fillRect(0, 0, W, H); }

      // show: shells on the beat, clips on the bar
      let shellClock = nowS;
      if (ph === "show" && r) {
        const st = songTime();
        shellClock = st;
        const ch = choreoRef.current;
        if (ch) { const cut = ch.tick(st, fx, boom); if (cut) cutTo(cut.name, cut.opacity); }
        const want = (nowS - r.showAt) / 1000 + (song ? song.start : 0);
        showMusic().sync(want);
      }
      // the song ended: the fireworks and clips end with it
      if (ph !== "show" && lastPh === "show") {
        fx.stop(450);
        vRefs.forEach((v) => { const el = v.current; if (el) { el.style.transition = "none"; el.style.opacity = "0"; el.pause(); requestAnimationFrame(() => { el.style.transition = ""; }); } });
      }
      lastPh = ph;
      if (revealOn || midnight) {
        if (Math.random() < dt / 380) fx.launch(nowS, nowS + 450, 0.9 + Math.random() * 0.4, DEFAULT_PALETTE[Math.floor(Math.random() * DEFAULT_PALETTE.length)]);
      }
      fx.draw(ctx, ph === "show" ? shellClock : nowS, dt);

      // balloons
      const allPopped = !!r && (r.pops?.length ?? 0) >= r.balloons.length;
      const overAt = r ? (allPopped ? Math.max(r.goAt, ...(r.pops ?? []).map((p) => p.at)) : r.endsAt) : 0;
      const leave = ph === "done" ? Math.min(1, (nowS - overAt) / 1800) : 0;
      if ((ph === "rise" || ph === "play" || (ph === "done" && leave < 1)) && r) {
        const popped = new Set((r.pops ?? []).map((p) => p.i));
        // a rush round: each place shows its next balloon, which floats up once the one before was popped
        const vis = r.rush ? rushVisible(r) : null;
        const bornAt = vis ? new Map((r.pops ?? []).map((p) => [p.i, p.at])) : null;
        const riseK = Math.min(1, (nowS - r.riseAt) / 3200);
        const bw = R * 2.05, bh = bw * (332 / 220);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = `800 ${Math.round(R * 0.95)}px system-ui, "Segoe UI", sans-serif`;
        spots.forEach((s, slot) => {
          const i = vis ? vis[slot] : slot;
          if (i < 0 || popped.has(i) || pendingRef.current.has(i)) { (s as { cx?: number }).cx = undefined; return; }
          const d = r.balloons[i] as Digit;
          const born = vis && i >= spots.length ? (bornAt!.get(i - spots.length) ?? r.riseAt) + 250 : null;
          const k = born !== null ? Math.max(0, Math.min(1, (nowS - born) / 1300)) : Math.max(0, Math.min(1, riseK * 1.4 - (slot % 7) * 0.05));
          const e = 1 - Math.pow(1 - k, 3);
          const tx = s.x * W + Math.sin(nowS / 900 + s.ph) * 4, ty = s.y * H + Math.sin(nowS / 700 + s.ph) * 5;
          // time's up: the balloons that are left float away
          const y = H + bh + (ty - H - bh) * e - leave * leave * (ty + bh * 1.2);
          const im = imgs.current[BALLOON[d]];
          if (im?.complete && im.naturalWidth) ctx.drawImage(im, tx - bw / 2, y - bh * 0.33, bw, bh);
          else { ctx.fillStyle = POP_COLOR[d]; ctx.beginPath(); ctx.ellipse(tx, y, R, R * 1.2, 0, 0, 6.283); ctx.fill(); }
          ctx.fillStyle = d === "7" ? "#5a3b00" : "#fff";
          ctx.shadowColor = "rgba(0,0,0,0.35)"; ctx.shadowBlur = 4;
          ctx.fillText(d, tx, y + 1);
          ctx.shadowBlur = 0;
          (s as { cx?: number; cy?: number }).cx = tx; (s as { cx?: number; cy?: number }).cy = y;
        });

        // countdown before GO
        if (ph === "rise") {
          const left = r.goAt - nowS;
          const n = Math.ceil(left / 1000);
          if (nowS - r.riseAt < 1600 && r.showMs > 0) {
            ctx.fillStyle = "#F5C66B"; ctx.font = `900 ${Math.round(W * 0.075)}px system-ui`; ctx.fillText("Balloons are coming!", W / 2, H * 0.62);
          } else if (n <= (cfgRef.current.countdown) && n > 0) {
            ctx.fillStyle = "rgba(5,8,18,0.55)"; ctx.fillRect(0, H * 0.58, W, H * 0.16);
            ctx.fillStyle = "#cfd6ee"; ctx.font = `600 ${Math.round(W * 0.036)}px system-ui`;
            ctx.fillText(n <= 3 ? "Get ready…" : "Everyone starts together", W / 2, H * 0.61);
            ctx.fillStyle = n <= 3 ? "#F5C66B" : "#fff"; ctx.font = `800 ${Math.round(W * (n <= 3 ? 0.15 : 0.11))}px system-ui`;
            ctx.fillText(String(n), W / 2, H * 0.68);
            if (n <= 3 && n !== lastTick) { lastTick = n; getSound().play("color/countdown-tick"); }
          }
        }
        if (ph === "done" && !allPopped && nowS - overAt < 1600) {
          ctx.globalAlpha = 1 - Math.max(0, (nowS - overAt - 1000) / 600);
          ctx.fillStyle = "#F5C66B"; ctx.font = `900 ${Math.round(W * 0.1)}px system-ui`;
          ctx.fillText("Time's up!", W / 2, H * 0.6); ctx.globalAlpha = 1;
        }
        if (ph === "play" && nowS - r.goAt < 900) {
          const p = (nowS - r.goAt) / 900;
          ctx.globalAlpha = 1 - p; ctx.fillStyle = "#3DD68C"; ctx.font = `900 ${Math.round(W * (0.2 + p * 0.08))}px system-ui`;
          ctx.fillText("GO!", W / 2, H * 0.66); ctx.globalAlpha = 1;
        }
      }

      // rocket in flight
      const rk = rocketRef.current;
      if (rk && r) {
        rk.x += rk.vx * dt; rk.y += rk.vy * dt;
        const im = imgs.current["/newyear/rocket.webp"];
        const rh = H * 0.07, rw = rh * (120 / 614);
        ctx.save(); ctx.translate(rk.x, rk.y); ctx.rotate(rk.a);
        if (im?.complete && im.naturalWidth) ctx.drawImage(im, -rw / 2, -rh * 0.25, rw, rh);
        else { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(0, 0, 5, 0, 6.283); ctx.fill(); }
        ctx.restore();
        const popped = new Set((r.pops ?? []).map((p) => p.i));
        const vis = r.rush ? rushVisible(r) : null;
        const hitSlot = spots.findIndex((s, slot) => {
          const i = vis ? vis[slot] : slot;
          const c = s as { cx?: number; cy?: number };
          return i >= 0 && !popped.has(i) && !pendingRef.current.has(i) && c.cx !== undefined && Math.hypot(c.cx - rk.x, (c.cy ?? 0) - rk.y) < R * 1.1;
        });
        if (hitSlot >= 0) {
          const hit = vis ? vis[hitSlot] : hitSlot;
          const c = spots[hitSlot] as { cx?: number; cy?: number };
          pendingRef.current.add(hit);
          fx.pop(c.cx ?? rk.x, c.cy ?? rk.y, POP_COLOR[r.balloons[hit] as Digit]);
          fx.explode(c.cx ?? rk.x, c.cy ?? rk.y, 0.5, ["#F5C66B", "#fff3cf"]);
          const hitPan = ((c.cx ?? rk.x) / Math.max(1, W) - 0.5) * 1.3;
          getSound().play("ny/boom-big", { bus: "ny", volume: 0.7, pan: hitPan });
          getSound().play("ny/crackle", { bus: "ny", volume: 0.8, pan: hitPan * 0.6, delay: 0.2 });
          rocketRef.current = null;
          setFlying(false);
          void shoot(hit);
        } else if (rk.y < -20 || rk.x < -20 || rk.x > W + 20) {
          fx.explode(Math.max(10, Math.min(W - 10, rk.x)), Math.max(10, rk.y), 0.4, ["#9AA3B5", "#d9dee8"]);
          getSound().play("ny/fizzle", { bus: "ny", volume: 2.2 });
          rocketRef.current = null;
          setFlying(false);
          void shoot(-1);
        }
      }

      // launcher (swings after GO)
      if ((ph === "rise" || ph === "play") && r) {
        const bx = W / 2, by = H - 168;
        const st = stateRef.current;
        const a = ph === "play" ? aimAt(nowS - r.goAt) : 0;
        const canAim = ph === "play" && !st.myDone && !st.finished && st.shotsLeft > 0;
        if (!rocketRef.current && canAim) {
          ctx.save(); ctx.translate(bx, by); ctx.rotate(a);
          ctx.setLineDash([8, 10]); ctx.strokeStyle = "rgba(245,198,107,0.55)"; ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.moveTo(0, -H * 0.1); ctx.lineTo(0, -H * 0.3); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = "#F5C66B"; ctx.beginPath(); ctx.moveTo(0, -H * 0.33); ctx.lineTo(-9, -H * 0.3); ctx.lineTo(9, -H * 0.3); ctx.fill();
          ctx.restore();
        }
        const im = imgs.current["/newyear/launcher.webp"];
        const lh = H * 0.11, lw = lh * (200 / 321);
        ctx.save(); ctx.translate(bx, by + lh * 0.35); ctx.rotate(a * 0.85); ctx.globalAlpha = ph === "rise" || !canAim ? 0.55 : 1;
        if (im?.complete && im.naturalWidth) ctx.drawImage(im, -lw / 2, -lh * 0.85, lw, lh);
        ctx.restore(); ctx.globalAlpha = 1;
      }

      const more = ph !== "idle" || fx.parts.length > 0 || fx.shells.length > 0 || revealOnRef.current || midnightRef.current;
      if (more) raf = requestAnimationFrame(loop);
      else ctx.clearRect(0, 0, W, H);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); ctx.clearRect(0, 0, cv.width, cv.height); /* nothing left frozen on screen (round over, or hidden) */ try { if (sess && prevType) sess.type = prevType; } catch { /* ignore */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, roundId, songTime, cutTo, shoot]);
  /* ── board chip + panel ── */
  const [open, setOpen] = board;
  const autoOpened = useRef(false);
  useEffect(() => {
    if (finished && !player?.spot && !autoOpened.current) { const r = requestAnimationFrame(() => { autoOpened.current = true; setOpen(true); }); return () => cancelAnimationFrame(r); }
  }, [finished, player?.spot, setOpen]);
  const tiles = wordTiles(player?.have);
  const taken = spots?.taken ?? {};
  const spotsFull = Object.keys(taken).length >= SPOTS;
  const spotsLeft = SPOTS - Object.keys(taken).length;
  const isRush = !!round?.rush;
  const view = rushView(rush, roundIn, now, roundPhase(roundIn, now), cfg.revealAt);
  const [panelBusy, setPanelBusy] = useState<string | null>(null);
  const [panelMsg, setPanelMsg] = useState<string | null>(null);
  const trade = async (d: Digit) => {
    setPanelBusy(`t${d}`); setPanelMsg(null);
    try {
      const r = await nyTrade(d, practice);
      setPanelMsg(r.completed ? (r.spot ? `You did it! Spot ${r.spot} is yours, picked at random.` : "You did it! Pick your lucky spot below.") : `Traded ${cfg.spareCost} spares for a ${d}.`);
      if (r.spot) getSound().play("slot/win-big");
    }
    catch (e) { setPanelMsg(errText(e)); } finally { setPanelBusy(null); }
  };
  const pick = async (n: number) => {
    setPanelBusy(`s${n}`); setPanelMsg(null);
    try { await nyPickSpot(n); getSound().play("slot/win-big"); }
    catch (e) { setPanelMsg(errText(e)); } finally { setPanelBusy(null); }
  };

  const playLeft = round ? round.endsAt - now : 0;
  const balloonsLeft = round ? round.balloons.length - (round.pops?.length ?? 0) : 0;
  const showLeft = round ? round.riseAt - now : 0;
  const showPct = round && round.showMs > 0 ? Math.min(100, Math.max(0, ((now - round.showAt) / round.showMs) * 100)) : 0;
  const canFire = phase === "play" && !myDone && !finished && shotsLeft > 0 && !busy;
  // with the rush bar up (under the header), the cards that sit at the top move down below it
  const barUp = !!view && !revealOn && !midnight;
  const topCard = barUp ? "top-[104px]" : "top-[74px]";
  const fireLabel = phase === "rise" ? "WAIT" : isRush && finished ? "WATCH" : finished || myDone || shotsLeft <= 0 ? "DONE" : "FIRE";

  return (
    <div ref={boxRef} className="absolute inset-0 z-[6] pointer-events-none overflow-hidden" aria-live="polite">
      <canvas ref={cvRef} className="absolute inset-0" />
      {[0, 1].map((k) => (
        <video key={k} ref={vRefs[k]} muted playsInline loop preload="none" aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover mix-blend-screen opacity-0 transition-opacity duration-500" />
      ))}

      {/* show: a short "Now playing" card, then a slim pill at the bottom so the sky stays clear */}
      {phase === "show" && round && now - round.showAt < INTRO_MS && (
        <div key={`intro-${round.id}`} className={cn("absolute left-2 right-[84px] mx-auto max-w-[260px]", topCard, " rounded-xl border border-[#6d5fb0]/50 bg-[#0e1226]/90 px-3 py-2 text-center text-[#e6e0ff] shadow-lg pointer-events-none animate-[ny-intro_4s_ease-in-out_forwards]")}>
          <span className="block text-[10px] uppercase tracking-[0.12em] text-[#cfc8ff]">🎆 New Year fireworks show</span>
          <b className="block text-[15px] text-white truncate">{info ? info.title : "Fireworks"}</b>
          <span className="block text-[11px] text-[#cfd6ee]">Balloons after the song</span>
        </div>
      )}
      {phase === "show" && round && (
        <div className="absolute left-1/2 bottom-[96px] -translate-x-1/2 max-w-[calc(100%-24px)] flex items-center gap-2 rounded-full border border-[#6d5fb0]/50 bg-[#0e1226]/85 pl-3 pr-1.5 py-1 text-[11px] text-[#e6e0ff] shadow-lg pointer-events-auto whitespace-nowrap">
          <span aria-hidden="true">🎵</span>
          <span className="truncate"><b className="text-white">{info ? info.title : "Fireworks show"}</b> · <span className="tabular-nums">{mmss(showLeft)}</span> left</span>
          <span className="relative w-10 h-1 rounded bg-white/10 overflow-hidden" aria-hidden="true"><span className="absolute inset-y-0 left-0 bg-[linear-gradient(90deg,#F5C66B,#ff5d73)]" style={{ width: `${showPct}%` }} /></span>
          <ShowMusicButton active={!!song && cfg.show} state={musicState} soundOn={soundOn} />
        </div>
      )}
      {phase === "play" && round && !isRush && (
        <div className={cn("absolute left-2 right-[84px] mx-auto w-fit max-w-[calc(100%-92px)]", topCard, "truncate rounded-full border border-[#F5C66B]/50 bg-[#111829]/90 px-3.5 py-1.5 text-[12px] text-[#FBE3A6] shadow-lg whitespace-nowrap")}>
          🎈 <b className="text-white tabular-nums">{mmss(playLeft)}</b> · {balloonsLeft} balloon{balloonsLeft === 1 ? "" : "s"} left
        </div>
      )}
      {phase === "done" && round && !isRush && !result && now < round.endsAt + 8000 && (
        <div className={cn("absolute left-2 right-[84px] mx-auto w-fit max-w-[calc(100%-92px)]", topCard, "truncate rounded-full border border-white/15 bg-[#111829]/90 px-3.5 py-1.5 text-[12px] text-text-muted whitespace-nowrap")}>
          {balloonsLeft === 0 ? "All balloons popped!" : "Round over"} · see you next round
        </div>
      )}

      {/* others' pops */}
      {(phase === "play" || phase === "done") && feed.length > 0 && (
        <div className={cn("absolute left-2 flex flex-col gap-1", barUp ? "top-[142px]" : "top-[112px]")}>
          {feed.map((f) => <span key={f.key} className="rounded-full border border-white/10 bg-[#111830]/85 px-2.5 py-0.5 text-[11px] text-[#cfd6ee] animate-[xmas-card-in_0.3s_ease-out]">{f.text}</span>)}
        </div>
      )}

      {/* FIRE + fireworks left */}
      {(phase === "rise" || phase === "play") && round && (
        <div className="absolute inset-x-0 bottom-[84px] grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          {isRush ? (
            <div className="justify-self-end flex items-center gap-1 rounded-full bg-[#0b1020]/85 px-3 py-1.5 text-white" aria-label={finished ? "You already have a spot" : `${myDone ? 0 : shotsLeft} fireworks left`}>
              {finished ? <span className="text-[11px] font-semibold text-[#F5C66B]">{player?.spot ? `Spot ${player.spot}` : "Finished"}</span> : (
                <><Rocket className="w-4 h-4 text-[#ff5d73]" aria-hidden="true" /><b className="text-[15px] tabular-nums">×{myDone ? 0 : shotsLeft}</b></>
              )}
            </div>
          ) : (
            <div className="justify-self-end flex items-center gap-1.5 rounded-full bg-[#0b1020]/85 px-2.5 py-1 text-[11px] text-[#cfd6ee]">
              {Array.from({ length: round.shots }, (_, k) => <i key={k} className={cn("block w-2.5 h-2.5 rounded-full", k < shotsLeft && !myDone && !finished ? "bg-[#ff5d73] shadow-[0_0_6px_#ff5d73]" : "bg-[#2a3458]")} />)}
              <span className="ml-0.5">{finished ? "finished" : myDone ? "done" : `${shotsLeft} left`}</span>
            </div>
          )}
          <button type="button" onClick={fire} disabled={!canFire || flying}
            className={cn("pointer-events-auto w-16 h-16 rounded-full border-[3px] font-black tracking-wide text-[15px] transition active:translate-y-1 [-webkit-tap-highlight-color:transparent] touch-manipulation",
              canFire ? "border-[#ffd0d7] text-white bg-[linear-gradient(180deg,#ff6b7f,#c8233f)] shadow-[0_5px_0_#7d1427] active:shadow-[0_1px_0_#7d1427]" : "border-[#2c365c] bg-[#1f2747] text-[#6b7488] text-[12px] shadow-[0_5px_0_#141a33] cursor-not-allowed")}>
            {fireLabel}
          </button>
          <span />
        </div>
      )}

      {/* result of my round */}
      {result && (
        <div className="absolute left-1/2 bottom-[236px] -translate-x-1/2 w-[min(92%,340px)] rounded-2xl border border-[#F5C66B]/40 bg-[#14182e]/95 px-4 py-3 text-center shadow-[0_10px_30px_rgba(0,0,0,0.45)] pointer-events-auto animate-[xmas-card-in_0.4s_cubic-bezier(.2,1.4,.4,1)]">
          {result.kind === "pop" && result.spot ? (
            <>
              <p className="m-0 text-[14px] font-bold text-[#F5C66B]">You did it!</p>
              <p className="m-0 my-1 text-[30px] font-black text-white leading-none">Spot {result.spot}</p>
              <p className="m-0 text-[12px] text-[#cfd6ee]">Picked for you at random. Your mystery gift is revealed {revealWhen(cfg.revealAt).replace(/^.* at /, "at ")}.</p>
              <button type="button" onClick={() => setResult(null)} className="mt-2 h-8 px-4 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold">OK</button>
            </>
          ) : result.kind === "pop" ? (
            <>
              <p className="m-0 text-[17px] font-extrabold text-white">You popped a <span style={{ color: POP_COLOR[result.d] }}>{result.d}</span>!</p>
              <p className="m-0 mt-0.5 text-[12px] text-[#cfd6ee]">
                {result.completed ? "You did it! You completed 2027. Pick your lucky spot." : result.spare ? `You already have it, so it's a spare. ${cfg.spareCost} spares trade for 1 missing digit.` : "Saved to your board."}
                {!result.completed && shotsLeft > 0 ? " Your round is done once you pop one." : ""}
              </p>
              <div className="flex justify-center gap-1 mt-2">{tiles.map((t, k) => <span key={k} className={cn("w-7 h-8 rounded-md text-[15px] font-extrabold flex items-center justify-center", t.on ? "bg-[#F5C66B] text-[#5a3b00]" : "border border-dashed border-white/25 text-white/30")}>{t.d}</span>)}</div>
              {result.completed && <button type="button" onClick={() => { setResult(null); setOpen(true); }} className="mt-2 h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold">Pick my spot</button>}
            </>
          ) : result.kind === "taken" ? (
            <><p className="m-0 text-[15px] font-bold text-white">Someone popped it first!</p><p className="m-0 mt-0.5 text-[12px] text-[#cfd6ee]">No fireworks left this round. Be quick after GO next time.</p></>
          ) : (
            isRush ? (
              <><p className="m-0 text-[15px] font-bold text-white">Out of fireworks</p><p className="m-0 mt-0.5 text-[12px] text-[#cfd6ee]">You get {round?.shots ?? 20} again next round{spotsLeft > 0 ? `, while ${spotsLeft} mystery gift${spotsLeft === 1 ? " is" : "s are"} left` : ""}.</p></>
            ) : <><p className="m-0 text-[15px] font-bold text-white">Out of fireworks</p><p className="m-0 mt-0.5 text-[12px] text-[#cfd6ee]">All {round?.shots ?? 3} missed this time. Next round comes later.</p></>
          )}
        </div>
      )}
      {toast && <div className="absolute left-1/2 bottom-[236px] -translate-x-1/2 max-w-[90%] rounded-lg border border-white/15 bg-[#111829]/95 px-3 py-1.5 text-[12px] text-[#F5C66B] font-semibold text-center">{toast}</div>}

      {open && !revealOn && (
        <div className="absolute right-2 top-[60px] w-[min(310px,calc(100%-16px))] max-h-[calc(100%-72px)] overflow-y-auto rounded-2xl border border-white/10 bg-[#0e1328]/97 p-3 shadow-[0_16px_40px_rgba(0,0,0,0.5)] pointer-events-auto animate-[xmas-card-in_0.25s_ease-out]">
          <div className="flex items-center justify-between">
            <b className="text-[13px] text-white">Pop 2027</b>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="w-7 h-7 rounded-full flex items-center justify-center text-text-muted hover:text-text"><X className="w-4 h-4" /></button>
          </div>
          <div className="flex justify-center gap-1.5 my-2">
            {tiles.map((t, k) => <span key={k} className={cn("w-11 h-12 rounded-xl text-[24px] font-extrabold flex items-center justify-center", t.on ? "bg-[linear-gradient(#FFE59A,#F5C66B)] text-[#5a3b00]" : "border-[1.5px] border-dashed border-[#34406a] text-[#3a4670]")}>{t.d}</span>)}
          </div>
          {!finished && (
            <>
              <p className="m-0 text-[11.5px] text-[#cfd6ee] text-center">
                Spares: <b className="text-white">{player?.spares ?? 0}</b>
                {player && player.spares > 0 ? ` (${DIGITS.filter((d) => player.spareBy?.[d]).map((d) => `${player.spareBy[d]} × ${d}`).join(", ")})` : ""}
                {" · "}{cfg.spareCost} spares = 1 missing digit
              </p>
              {player && player.spares >= cfg.spareCost && (
                <div className="flex justify-center gap-1.5 mt-2">
                  {DIGITS.filter((d) => (player.have?.[d] ?? 0) < NEED[d]).map((d) => (
                    <button key={d} type="button" disabled={!!panelBusy} onClick={() => void trade(d)} className="h-8 px-2.5 rounded-lg bg-green/15 border border-green/40 text-green text-[12px] font-semibold disabled:opacity-50">Trade for a {d}</button>
                  ))}
                </div>
              )}
              <p className="m-0 mt-2 text-[11px] text-text-muted text-center">Rounds start with a fireworks show right here. Pop a balloon to collect 2, 0, 2, 7. The first 10 to finish pick a lucky spot.</p>
              <LuckySpots taken={taken} mine={null} />
            </>
          )}
          {finished && (
            player?.spot ? (
              <>
                <p className="m-0 text-[12.5px] text-center text-[#FBE3A6]"><b>Spot {player.spot} is yours!</b><br /><span className="text-[#cfd6ee] text-[11.5px]">Your personalized mystery gift will be revealed on {revealWhen(cfg.revealAt)}.</span></p>
                <LuckySpots taken={taken} mine={player.spot} />
              </>
            ) : spotsFull || practice ? (
              <>
                <p className="m-0 text-[12px] text-center text-[#cfd6ee]">{practice && !spotsFull ? "Practice board finished." : "You completed 2027! All 10 spots are taken this time. Thank you for playing."}</p>
                <LuckySpots taken={taken} mine={null} />
              </>
            ) : (
              <>
                <p className="m-0 text-[13px] font-bold text-center text-white">You did it! Pick your lucky spot</p>
                <p className="m-0 text-[11px] text-center text-[#cfd6ee]">Your personalized mystery gift will be revealed on {revealWhen(cfg.revealAt)}.</p>
                <SpotDots taken={taken} />
                <p className="m-0 text-[11px] text-center text-[#F5C66B]">{SPOTS - Object.keys(taken).length} of {SPOTS} spots left</p>
                <div className="grid grid-cols-5 gap-1.5 mt-2">
                  {Array.from({ length: SPOTS }, (_, k) => {
                    const n = k + 1, t = taken[String(n)];
                    return (
                      <button key={n} type="button" disabled={!!t || !!panelBusy} onClick={() => void pick(n)}
                        className={cn("aspect-[3/4] rounded-lg border font-mono font-extrabold flex items-center justify-center", t ? "bg-[#0e1428] border-[#222c4c] text-[#4a5680] text-[13px] flex-col leading-tight px-0.5" : "bg-[linear-gradient(160deg,#1d2850,#121a36)] border-[#3b4a7a] text-[#F5C66B] text-[18px] hover:border-[#F5C66B]", panelBusy === `s${n}` && "animate-pulse")}
                        aria-label={t ? `Spot ${n}, taken by ${t.name}` : `Pick spot ${n}`}>
                        {t ? <>{n}<span className="block max-w-full truncate font-sans font-medium text-[9.5px] text-[#8a93b3]">{t.name}</span></> : n}
                      </button>
                    );
                  })}
                </div>
                <p className="m-0 mt-1.5 text-[10.5px] text-text-subtle text-center">First come, first served. Spot 10 is the finale of the reveal.</p>
              </>
            )
          )}
          {panelMsg && <p className="m-0 mt-2 text-[11.5px] text-center text-[#F5C66B]">{panelMsg}</p>}
        </div>
      )}

      {view && !revealOn && !midnight && (
        <RushLayer view={view} rush={rush!} spotsLeft={spotsLeft} player={player} practice={practice} canHide={canHide} hidden={rushHidden} onHide={setRushHidden} revealAt={cfg.revealAt} />
      )}

      {(revealOn || midnight) && <RevealShow reveal={revealOn ? reveal : null} now={now} revealAt={cfg.revealAt} uidSpot={player?.spot ?? null} />}
    </div>
  );
}

function ShowMusicButton({ active, state, soundOn }: { active: boolean; state: string; soundOn: boolean }) {
  if (!active) return null;
  const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
  if (!soundOn) return <button type="button" onClick={(e) => { stop(e); getSound().setLocal(true); }} aria-label="Turn sound on" className="shrink-0 w-7 h-7 rounded-lg border border-[#6d5fb0] flex items-center justify-center text-[#e6e0ff]"><VolumeX className="w-3.5 h-3.5" /></button>;
  if (state === "blocked") return <button type="button" onClick={(e) => { stop(e); showMusic().tap(); }} className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[#F5C66B]/60 bg-[#F5C66B]/10 px-2 py-1 text-[11px] font-semibold text-[#F5C66B]"><Music className="w-3.5 h-3.5" /> Play music</button>;
  return <button type="button" onClick={(e) => { stop(e); getSound().setLocal(false); }} aria-label="Mute music" className="shrink-0 w-7 h-7 rounded-lg border border-[#6d5fb0] flex items-center justify-center text-[#e6e0ff]"><Volume2 className="w-3.5 h-3.5" /></button>;
}

/** Midnight: a countdown, then the 10 mystery gifts flip one by one (same moment on every phone). */
function RevealShow({ reveal, now, revealAt, uidSpot }: { reveal: NyReveal | null; now: number; revealAt: number; uidSpot: number | null }) {
  const [closed, setClosed] = useState<number | null>(null);
  if (reveal && closed === reveal.at) return null;
  const pre = revealAt - now;
  const flipAt = (i: number, n: number) => (reveal ? reveal.at + 2500 + i * 3200 + (i === n - 1 && n > 1 ? 1800 : 0) : Infinity);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[rgba(6,9,22,0.72)] px-4 pointer-events-auto animate-[xmas-card-in_0.35s_ease-out]">
      {reveal && <button type="button" onClick={() => setClosed(reveal.at)} aria-label="Close" className="absolute right-3 top-[74px] w-9 h-9 rounded-full flex items-center justify-center text-text-muted hover:text-white bg-black/30"><X className="w-4 h-4" /></button>}
      {!reveal && pre > 0 ? (
        <div className="text-center">
          <p className="m-0 text-[14px] text-[#cfd6ee]">Mystery gift reveal in</p>
          <p className="m-0 text-[96px] font-black text-[#F5C66B] leading-none tabular-nums">{Math.ceil(pre / 1000)}</p>
        </div>
      ) : (
        <div className="w-full max-w-[380px]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/newyear/title.webp" alt="Pop 2027" className="w-[62%] mx-auto drop-shadow-[0_6px_18px_rgba(0,0,0,0.5)]" />
          <h3 className="m-0 mt-1 text-center text-[20px] font-extrabold text-white">The mystery gifts are here!</h3>
          <p className="m-0 mb-3 text-center text-[12px] text-[#cfd6ee]">{reveal ? (reveal.spots.length ? `The ${reveal.spots.length} mystery gift${reveal.spots.length === 1 ? "" : "s"}, one by one` : "Thank you for playing Pop 2027!") : "Getting the mystery gifts ready…"}</p>
          {reveal && reveal.spots.length > 0 && (
            <div className="grid grid-cols-2 gap-2 max-h-[52vh] overflow-y-auto">
              {reveal.spots.map((s, i) => {
                const flipped = now >= flipAt(i, reveal.spots.length);
                const finale = i === reveal.spots.length - 1 && reveal.spots.length > 1;
                return (
                  <div key={s.spot} className={cn("h-[64px] [perspective:600px]", finale && "col-span-2")}>
                    <div className={cn("relative w-full h-full transition-transform duration-700 [transform-style:preserve-3d]", flipped && "[transform:rotateY(180deg)]")}>
                      <div className="absolute inset-0 rounded-xl border border-[#3b4a7a] bg-[linear-gradient(160deg,#1d2850,#121a36)] flex items-center gap-2 px-3 [backface-visibility:hidden]">
                        <span className="w-7 font-mono font-extrabold text-[18px] text-[#F5C66B]">{s.spot}</span>
                        <span className="text-[12px] text-white">Mystery gift<small className="block text-[10.5px] text-text-muted">{finale ? "The finale" : `Spot ${s.spot}`}</small></span>
                      </div>
                      <div className={cn("absolute inset-0 rounded-xl border flex items-center gap-2 px-3 [backface-visibility:hidden] [transform:rotateY(180deg)]", s.spot === uidSpot ? "border-green bg-[linear-gradient(160deg,#0f3b2a,#0a2419)]" : "border-[#F5C66B] bg-[linear-gradient(160deg,#3b2f0d,#1c1606)]")}>
                        <span className="w-7 font-mono font-extrabold text-[18px] text-[#F5C66B]">{s.spot}</span>
                        <span className="min-w-0 text-[12px] leading-tight"><b className="block text-white truncate">{s.gift}</b><small className="block text-[10.5px] text-text-muted truncate">{s.spot === uidSpot ? (s.credit && now < (s.creditAt ?? 0) ? "You! · in your wallet Jan 1, 12:01 AM" : "You!") : s.name}</small></span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {reveal && <button type="button" onClick={() => setClosed(reveal.at)} className="mt-3 mx-auto block h-9 px-4 rounded-lg border border-border bg-card-elev text-[12px] text-text">Back to chat</button>}
        </div>
      )}
    </div>
  );
}


const spotTime = (at: number) => at > 1e12 ? new Date(at).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" }) : "";

/** 10 bars, lit for the spots already taken. */
function SpotDots({ taken }: { taken: NySpots["taken"] }) {
  return (
    <div className="flex gap-[3px] my-1.5" aria-hidden="true">
      {Array.from({ length: SPOTS }, (_, k) => <i key={k} className={cn("flex-1 h-[5px] rounded-full", taken[String(k + 1)] ? "bg-[#F5C66B]" : "bg-[#222c4c]")} />)}
    </div>
  );
}

/** Who has which lucky spot and how many are left — everyone sees it. */
function LuckySpots({ taken, mine }: { taken: NySpots["taken"]; mine: number | null }) {
  const left = SPOTS - Object.keys(taken).length;
  const row = (n: number) => {
    const t = taken[String(n)], me = n === mine;
    return (
      <div key={n} className={cn("flex items-center gap-1.5 min-w-0 rounded-lg border px-1.5 py-1", me ? "border-green/60 bg-[#0f2e22]" : "border-[#1d2540]")}>
        <b className="w-4 shrink-0 font-mono text-[13px] text-[#F5C66B]">{n}</b>
        {t ? (
          <span className="min-w-0 leading-tight"><span className={cn("block truncate text-[11px]", me ? "text-[#7ee2b0] font-semibold" : "text-[#cfd6ee]")}>{me ? "You" : t.name}</span><span className="block text-[10px] text-[#6f7899]">{spotTime(t.at)}</span></span>
        ) : <span className="text-[11px] text-[#5d6788]">Open</span>}
      </div>
    );
  };
  return (
    <div className="mt-2.5 pt-2.5 border-t border-[#1d2540]">
      <div className="flex items-center justify-between text-[12px]"><b className="text-white">Lucky spots</b><span className="text-[#F5C66B] font-semibold">{left ? `${left} of ${SPOTS} left` : "All taken"}</span></div>
      <SpotDots taken={taken} />
      <div className="grid grid-cols-2 gap-1">{[1, 6, 2, 7, 3, 8, 4, 9, 5, 10].map(row)}</div>
      {!mine && left > 0 && <p className="m-0 mt-1.5 text-[10.5px] text-text-subtle text-center">Finish 2027 to pick one. First come, first served.</p>}
    </div>
  );
}

/** The 2027 board chip beside the room title: 2 0 2 7 with the collected numbers lit; opens the board. */
export function NyBoardChip({ player, open, onClick }: { player: NyPlayer | null; open: boolean; onClick: () => void }) {
  const tiles = wordTiles(player?.have);
  const got = tiles.filter((t) => t.on).length;
  return (
    <button type="button" onClick={onClick} aria-expanded={open}
      aria-label={player?.spot ? `My 2027 board: finished, spot ${player.spot}` : `My 2027 board: ${got} of 4 collected`}
      className="shrink-0 inline-flex items-center gap-[3px] rounded-full border border-[#F5C66B]/55 bg-[#111829] pl-1.5 pr-1 py-[3px]">
      {tiles.map((t, k) => (
        <b key={k} className={cn("w-[15px] h-[18px] rounded text-[11px] leading-none flex items-center justify-center", t.on ? "bg-[#F5C66B] text-[#3A2700]" : "bg-white/[0.08] text-[#7d86a3]")}>{t.d}</b>
      ))}
      {player?.spot ? <span className="ml-0.5 text-[10px] font-bold text-[#F5C66B] whitespace-nowrap">Spot {player.spot}</span> : null}
      <ChevronDown className={cn("w-3 h-3 text-[#F5C66B] transition", open && "rotate-180")} />
    </button>
  );
}

/* ───────────── last-chance rush ───────────── */
type RushView =
  | { kind: "countdown"; left: number }
  | { kind: "starting" }
  | { kind: "show" }
  | { kind: "play"; n: number; left: number; rise: boolean }
  | { kind: "break"; n: number; left: number }
  | { kind: "filled" };

/** What the rush bar says right now: the countdown, the show, a round's timer, the break before the next round, or "all filled". */
function rushView(rush: NyRush | null, round: NyRound | null, now: number, phase: ReturnType<typeof roundPhase>, revealAt: number): RushView | null {
  if (!rush) return null;
  if (rush.status === "filled") return now < revealAt ? { kind: "filled" } : null;
  if (rush.status !== "on") return null;
  if (now < rush.startAt) return { kind: "countdown", left: rush.startAt - now };
  const r = round?.rush && round.rid === rush.rid ? round : null;
  if (!r) return { kind: "starting" };
  if (phase === "show") return { kind: "show" };
  if (phase === "rise" || phase === "play") return { kind: "play", n: r.rk ?? 1, left: r.endsAt - now, rise: phase === "rise" };
  // the next round is already on its way (written at the start of the break)
  if (now < r.riseAt) return { kind: "break", n: r.rk ?? 1, left: r.riseAt - now };
  // this round is over and the next one isn't here yet
  return { kind: "break", n: (r.rk ?? 1) + 1, left: r.riseAt + RISE_MS + rush.roundMs + rush.breakMs - now };
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
};

/** The slim bar at the top of the room (tap for the rules), the card between rounds, and the "all filled" card. */
function RushLayer({ view, rush, spotsLeft, player, practice, canHide, hidden, onHide, revealAt }: { view: RushView; rush: NyRush; spotsLeft: number; player: NyPlayer | null; practice: boolean; canHide: boolean; hidden: boolean; onHide: (h: boolean) => void; revealAt: number }) {
  const [rules, setRules] = useState(false);
  const [closedFilled, setClosedFilled] = useState<string | null>(null);
  const tag = practice ? "Practice rush" : "Last-chance rush";
  const left = `${spotsLeft} spot${spotsLeft === 1 ? "" : "s"} left`;
  const bar: { title: string; pill: string; sub: string | null } =
    view.kind === "countdown" ? { title: tag, pill: clock(view.left), sub: null }
    : view.kind === "starting" ? { title: tag, pill: "Starting…", sub: null }
    : view.kind === "show" ? { title: tag, pill: "Round 1 after the show", sub: null }
    : view.kind === "play" ? { title: `Rush · Round ${view.n} · ${rushPattern(view.n).name}`, pill: view.rise ? "Get ready" : clock(view.left), sub: left }
    : view.kind === "break" ? { title: `Round ${view.n} in`, pill: clock(view.left), sub: left }
    : { title: "All gifts filled!", pill: `Reveal ${revealWhen(revealAt).replace(/^.* at /, "at ")}`, sub: null };
  const toggle = canHide && view.kind !== "filled";
  const sub = hidden && player?.spot ? `Spot ${player.spot} is yours` : bar.sub;
  return (
    <>
      {/* just under the room header (the header sits above this layer with the Christmas theme, and holds the back button) */}
      <div className="absolute left-1/2 top-[64px] -translate-x-1/2 z-[3] max-w-[calc(100%-16px)] flex items-center gap-1.5 rounded-full border border-[#6d5fb0]/60 bg-[#241b45]/95 pr-1.5 text-[12px] text-[#e6e0ff] shadow-[0_6px_18px_rgba(0,0,0,0.4)] pointer-events-auto whitespace-nowrap">
        <button type="button" onClick={() => setRules((o) => !o)} aria-expanded={rules} className="min-w-0 flex items-center gap-2 pl-3 py-1">
          <span aria-hidden="true">🎉</span>
          <b className="font-semibold text-[#F5C66B] truncate">{bar.title}</b>
          {sub && <span className={cn("text-[11px] truncate", hidden ? "text-[#FBE3A6]" : "text-[#cfd6ee]")}>· {sub}</span>}
          {!hidden && <span className="shrink-0 rounded-full bg-[#F5C66B] px-2.5 py-0.5 text-[#2a1d05] font-bold tabular-nums">{bar.pill}</span>}
        </button>
        {toggle && (hidden
          ? <button type="button" onClick={() => onHide(false)} className="shrink-0 rounded-full bg-[#F5C66B] px-2.5 py-0.5 text-[#2a1d05] font-bold">Watch</button>
          : <button type="button" onClick={() => onHide(true)} className="shrink-0 rounded-full border border-[#6d5fb0] px-2.5 py-0.5 text-[#e6e0ff]">Hide</button>)}
      </div>
      {rules && (
        <div className="absolute left-1/2 top-[100px] -translate-x-1/2 z-[3] w-[min(92%,330px)] rounded-xl border border-[#6d5fb0]/50 bg-[#14182e]/97 px-3.5 py-3 text-[12px] text-[#cfd6ee] shadow-[0_10px_30px_rgba(0,0,0,0.45)] pointer-events-auto animate-[xmas-card-in_0.25s_ease-out]">
          <div className="flex items-center justify-between"><b className="text-[13px] text-white">{tag}</b><button type="button" onClick={() => setRules(false)} aria-label="Close" className="w-7 h-7 -mr-1.5 rounded-full flex items-center justify-center text-text-muted hover:text-white"><X className="w-4 h-4" /></button></div>
          <p className="m-0 mt-1">Balloons keep coming. You get <b className="text-white">{rush.shots} fireworks</b> every {Math.round(rush.roundMs / 1000)}-second round, and popping one doesn&apos;t end your turn.</p>
          <p className="m-0 mt-1.5">Finish 2-0-2-7 and a <b className="text-white">random lucky spot</b> is yours right away. Rounds repeat until all mystery gifts are filled. First come, first served.</p>
          <p className="m-0 mt-1.5">Already have a spot? You can watch (or tap Hide), but you can&apos;t join.</p>
          {practice && <p className="m-0 mt-1.5 text-[#F5C66B]">Practice: only admins see this. Nothing touches the real boards or spots.</p>}
        </div>
      )}
      {view.kind === "break" && view.n > 1 && !hidden && (
        <div className="absolute left-1/2 top-[28%] -translate-x-1/2 w-[min(88%,300px)] rounded-2xl border border-[#F5C66B]/40 bg-[#14182e]/95 px-4 py-3 text-center shadow-[0_10px_30px_rgba(0,0,0,0.45)] animate-[xmas-card-in_0.35s_ease-out]">
          <p className="m-0 text-[15px] font-bold text-[#F5C66B]">{spotsLeft} mystery gift{spotsLeft === 1 ? "" : "s"} still left!</p>
          <p className="m-0 mt-0.5 text-[12px] text-[#cfd6ee]">{player?.spot ? `Spot ${player.spot} is yours · you're watching` : `Everyone gets ${rush.shots} fireworks again`}</p>
          <p className="m-0 mt-2 text-[11px] text-[#cfd6ee]">Round {view.n} starts in</p>
          <p className="m-0 text-[30px] font-black text-white leading-none tabular-nums">{clock(view.left)}</p>
          {!player?.completedAt && <p className="m-0 mt-2 text-[11px] text-text-muted">Your 2-0-2-7 progress is kept.</p>}
        </div>
      )}
      {view.kind === "filled" && closedFilled !== rush.rid && (
        <div className="absolute left-1/2 top-[28%] -translate-x-1/2 w-[min(88%,300px)] rounded-2xl border border-[#F5C66B]/40 bg-[#14182e]/95 px-4 py-3 text-center shadow-[0_10px_30px_rgba(0,0,0,0.45)] pointer-events-auto animate-[xmas-card-in_0.35s_ease-out]">
          <p className="m-0 text-[16px] font-bold text-[#F5C66B]">All {SPOTS} mystery gifts are filled!</p>
          <p className="m-0 mt-1 text-[12px] text-[#cfd6ee]">{practice ? "Practice over." : `Thank you for playing. See you ${revealWhen(revealAt).replace(/^.* at /, "at ")} for the reveal.`}</p>
          <button type="button" onClick={() => setClosedFilled(rush.rid)} className="mt-2.5 h-8 px-4 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold">OK</button>
        </div>
      )}
    </>
  );
}
