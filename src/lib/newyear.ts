"use client";

/**
 * New Year "Pop 2027" in the Community Room: a fireworks show to one of the
 * admin's 4 songs, then balloons (2, 0, 7) to pop with fireworks, a 2-0-2-7
 * board, 10 lucky spots and the reveal at midnight. The server side is
 * functions/src/newyear.ts; settings live on settings/platform.newYear.
 */
import { useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, onSnapshot, orderBy, query, limit } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { getFirebase } from "./firebase";

export type NyMode = "off" | "admins" | "everyone";
export type Digit = "2" | "0" | "7";
export const DIGITS: Digit[] = ["2", "0", "7"];
export const NEED: Record<Digit, number> = { "2": 2, "0": 1, "7": 1 };
export const WORD: Digit[] = ["2", "0", "2", "7"];
export const SPARE_COST = 3;
export const SPOTS = 10;
export const RISE_MS = 4000;
export const DEFAULT_SHOW_MS = 20_000;
export const AFTER_MS = 60_000;
export const MUSIC_MAX_MB = 12;

/** Firework shapes the show can fire (drawn in code, on the beat). */
export type FwKind = "peony" | "ring" | "willow" | "palm" | "crossette" | "strobe" | "kamuro" | "heart" | "comet" | "fan" | "salute";
/** How the show ends. One is picked per round, or the admin fixes one per song. */
export type Ending = "waterfall" | "barrage" | "text" | "salute" | "hearts";
export type EndingChoice = Ending | "random";
export const ENDINGS: { id: Ending; label: string; clip: string; opacity: number }[] = [
  { id: "waterfall", label: "Golden waterfall", clip: "waterfall", opacity: 1 },
  { id: "barrage", label: "Rainbow barrage", clip: "barrage", opacity: 1 },
  { id: "text", label: "2027 in the sky", clip: "finale", opacity: 0.8 },
  { id: "salute", label: "White salute", clip: "salute", opacity: 0.7 },
  { id: "hearts", label: "Hearts and rings", clip: "hearts", opacity: 1 },
];
const ENDING_IDS = ENDINGS.map((e) => e.id) as string[];

/** The 4 show songs: the slot names the admin uploads into, the original tempo, and each song's fireworks look (clips, colors, favorite shapes). */
export const SONGS: { slot: number; title: string; artist: string; bpm: number; clips: string[]; palette: string[][]; style: FwKind[] }[] = [
  { slot: 1, title: "Firework", artist: "Katy Perry", bpm: 124, clips: ["mix", "gold", "color", "crossette", "palm", "kamuro"], palette: [["#FFD27A", "#FFF1C2"], ["#ff5d73", "#ffc2cc"], ["#6FA8FF", "#d6e5ff"], ["#b98cff", "#eadcff"]], style: ["peony", "crossette", "palm", "ring"] },
  { slot: 2, title: "Titanium", artist: "David Guetta ft. Sia", bpm: 126, clips: ["silver", "gold", "rings", "willow", "strobe", "kamuro"], palette: [["#ffffff", "#fff6d8"], ["#cfd8ff", "#ffffff"], ["#FFD27A", "#FFF1C2"], ["#8fc2ff", "#e3f0ff"]], style: ["willow", "strobe", "kamuro", "ring"] },
  { slot: 3, title: "I Gotta Feeling", artist: "Black Eyed Peas", bpm: 128, clips: ["rainbow", "color", "gold", "palm", "comet", "crossette"], palette: [["#ff5d73", "#ffc2cc"], ["#ffb347", "#ffe2b8"], ["#3DD68C", "#c8f7df"], ["#6FA8FF", "#d6e5ff"], ["#b98cff", "#eadcff"]], style: ["palm", "comet", "peony", "crossette"] },
  { slot: 4, title: "APT.", artist: "Rosé & Bruno Mars", bpm: 149, clips: ["pink", "rings", "color", "strobe", "comet"], palette: [["#ff7ad9", "#ffd3f2"], ["#ff4f6d", "#ffc2cc"], ["#e8ecff", "#ffffff"], ["#ff9fd0", "#fff0f8"]], style: ["heart", "ring", "strobe", "peony"] },
];
/** Clips for a round with no song. */
export const DEFAULT_CLIPS = ["gold", "color", "rings", "willow", "palm", "comet"];
export const songInfo = (slot: number | null | undefined) => SONGS.find((s) => s.slot === slot) ?? null;
export const clipSrc = (name: string) => `/newyear/clips/${name}.mp4`;

export type NySong = { slot: number; file: string; url: string; path: string; size: number; duration: number; start: number; end: number; shift: number; bpm: number; beats: number; updatedAt: number };
export type NyConfig = {
  mode: NyMode; startDate: string; endDate: string; revealAt: number; who: "plan" | "all";
  shots: number; countdown: number; play: number; mix: Record<Digit, number>;
  /** The fireworks show before each round. */
  show: boolean; volume: number; songs: NySong[];
  /** Spares needed to trade for 1 missing number (2-5). */
  spareCost: number;
  /** Fireworks sound volume, 0-100 (0 = no firework sounds). */
  fxVolume: number;
  /** The show's ending per song slot ("1"-"4"): one of ENDINGS, or "random" (picked per round). */
  endings: Record<string, EndingChoice>;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const clampInt = (x: unknown, lo: number, hi: number, d: number) => { const n = Math.floor(Number(x)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export const DEFAULT_REVEAL = Date.parse("2027-01-01T00:00:00+08:00");

export function cleanSongs(v: unknown): NySong[] {
  const seen = new Set<number>();
  return (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    .map((s) => {
      const duration = Math.max(0, Number(s?.duration) || 0);
      const start = Math.max(0, Math.min(duration, Number(s?.start) || 0));
      return {
        slot: clampInt(s?.slot, 1, 4, 0), file: String(s?.file ?? ""), url: String(s?.url ?? ""), path: String(s?.path ?? ""), size: Number(s?.size) || 0,
        duration, start, end: Math.max(start, Math.min(duration, Number(s?.end) || duration)), shift: Math.max(-2, Math.min(2, Number(s?.shift) || 0)),
        bpm: Number(s?.bpm) || 0, beats: Number(s?.beats) || 0, updatedAt: Number(s?.updatedAt) || 0,
      };
    })
    .filter((s) => s.slot >= 1 && /^https:\/\//.test(s.url) && !seen.has(s.slot) && (seen.add(s.slot), true))
    .sort((a, b) => a.slot - b.slot);
}

function cleanEndings(v: unknown): Record<string, EndingChoice> {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out: Record<string, EndingChoice> = {};
  for (const k of ["1", "2", "3", "4"]) out[k] = typeof o[k] === "string" && ENDING_IDS.includes(o[k] as string) ? (o[k] as Ending) : "random";
  return out;
}

export function cleanNewYear(v: Partial<NyConfig> | Record<string, unknown> | null | undefined): NyConfig {
  const o = (v ?? {}) as Record<string, unknown>;
  const s = (x: unknown, d: string) => (typeof x === "string" && DATE_RE.test(x) ? x : d);
  const mix = (o.mix ?? {}) as Record<string, unknown>;
  const revealAt = Number(o.revealAt);
  return {
    mode: o.mode === "admins" || o.mode === "everyone" ? o.mode : "off",
    startDate: s(o.startDate, "2026-12-28"), endDate: s(o.endDate, "2026-12-31"),
    revealAt: Number.isFinite(revealAt) && revealAt > 0 ? revealAt : DEFAULT_REVEAL,
    who: o.who === "all" ? "all" : "plan",
    shots: clampInt(o.shots, 1, 5, 3), countdown: clampInt(o.countdown, 5, 60, 15), play: clampInt(o.play, 10, 120, 30),
    mix: { "2": clampInt(mix["2"], 0, 100, 50), "0": clampInt(mix["0"], 0, 100, 35), "7": clampInt(mix["7"], 0, 100, 15) },
    show: o.show !== false, volume: clampInt(o.volume, 5, 100, 70), songs: cleanSongs(o.songs),
    spareCost: clampInt(o.spareCost, 2, 5, SPARE_COST),
    fxVolume: clampInt(o.fxVolume, 0, 100, 80),
    endings: cleanEndings(o.endings),
  };
}

const OFFSET = 8 * 3_600_000;
export const manilaDate = (ms: number) => new Date(ms + OFFSET).toISOString().slice(0, 10);
/** The event is on for this person right now (board chip, banner). Admins-only test mode ignores the dates. */
export function nyActive(c: NyConfig, isAdmin: boolean, now: number) {
  if (c.mode === "off") return false;
  if (c.mode === "admins") return isAdmin;
  const d = manilaDate(now);
  return d >= c.startDate && now < c.revealAt + 24 * 3_600_000;
}

/* ───────────── rounds ───────────── */
export type NyPop = { i: number; uid: string; name: string; d: Digit; at: number };
export type NyRound = {
  id: string; audience: "admins" | "everyone"; showAt: number; song: number | null; showMs: number;
  riseAt: number; goAt: number; endsAt: number; balloons: string; shots: number; pops: NyPop[];
  test?: boolean; by?: string;
  /** Last-chance rush round: `slots` balloons on screen; balloon i floats up once balloon i-slots is popped. */
  rush?: boolean; rid?: string; rk?: number; slots?: number;
};
export type NyPhase = "idle" | "show" | "rise" | "play" | "done";
export function roundPhase(r: NyRound | null, now: number): NyPhase {
  if (!r || now < r.showAt) return "idle";
  if (now < r.riseAt) return "show";
  if (now < r.goAt) return "rise";
  const empty = (r.pops?.length ?? 0) >= r.balloons.length;
  if (now < r.endsAt && !empty) return "play";
  const over = empty ? Math.max(...r.pops.map((p) => p.at), r.goAt) : r.endsAt;
  return now < over + AFTER_MS ? "done" : "idle";
}

/** Same balloon spots on every phone for a round (seeded by its id), in the top part of the room, as 0–1 fractions. */
export function balloonSpots(id: string, n: number): { x: number; y: number; ph: number }[] {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const rnd = () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const cols = n <= 8 ? 4 : n <= 20 ? 5 : n <= 36 ? 6 : 7;
  const rows = Math.ceil(n / cols);
  const out: { x: number; y: number; ph: number }[] = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols), off = r % 2 ? 0.5 : 0;
    const x = 0.07 + ((c + 0.25 + off * 0.5) / cols) * 0.86 + (rnd() - 0.5) * 0.03;
    const y = 0.2 + (rows > 1 ? (r / (rows - 1)) * 0.34 : 0.12) + (rnd() - 0.5) * 0.02;
    out.push({ x, y, ph: rnd() * 6.283 });
  }
  return out;
}

/** Rush round: the balloon index shown in each place (-1 = none left), from the pops so far. */
export function rushVisible(r: NyRound): number[] {
  const K = r.slots || 10;
  const n = new Array<number>(K).fill(0);
  for (const p of r.pops ?? []) if (p.i >= 0) n[p.i % K] += 1;
  return n.map((c, s) => { const i = s + K * c; return i < r.balloons.length ? i : -1; });
}

/* ───────────── last-chance rush ───────────── */
export type NyRushStatus = "off" | "on" | "filled" | "ended";
/** Members see the real rush (banner, room bar, countdown) only from 24 hours before it starts. A practice shows at once. */
export const RUSH_TEASE_MS = 24 * 3_600_000;
export const rushShown = (r: { audience: "admins" | "everyone"; startAt: number } | null | undefined, now: number) =>
  !!r && (r.audience === "admins" || now >= r.startAt - RUSH_TEASE_MS);
export type NyRush = {
  rid: string; status: NyRushStatus; audience: "admins" | "everyone";
  startAt: number; roundMs: number; breakMs: number; shots: number; showFirst: boolean;
  k: number; riseAt0: number | null; filledAt?: number | null; endedAt?: number | null; endReason?: string | null; by?: string; updatedAt: number;
};
/** The real rush ("rush") or the admins-only practice ("rush_test"). */
export const useNyRush = (which: "rush" | "rush_test", enabled: boolean) => useLiveDoc<NyRush>(which, enabled);
export const useNyPracticeSpots = (enabled: boolean) => useLiveDoc<NySpots>("rush_test_spots", enabled);
/** The pops of a rush round (kept off newyear_live/round so many pops a second don't fight over one doc). */
export function useRushPops(roundId: string | null) {
  const [state, setState] = useState<{ id: string; pops: NyPop[] } | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !roundId) return;
    return onSnapshot(doc(db, "newyear_rush_pops", roundId), (s) => setState({ id: roundId, pops: ((s.data()?.pops ?? []) as NyPop[]) }), () => {});
  }, [roundId]);
  return roundId && state?.id === roundId ? state.pops : [];
}

export function useNyRound(enabled: boolean) {
  const [round, setRound] = useState<NyRound | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !enabled) return;
    return onSnapshot(doc(db, "newyear_live", "round"), (s) => setRound(s.exists() ? (s.data() as NyRound) : null), () => {});
  }, [enabled]);
  return enabled ? round : null;
}

export type NyPlayer = {
  uid: string; name: string; have: Record<Digit, number>; spares: number; spareBy: Record<Digit, number>;
  completedAt: number | null; spot: number | null; pops: number; rounds: number; shots: number; trades: number;
  last: { d: Digit; spare: boolean; at: number; roundId: string } | null; updatedAt: number;
};
/** The member's board; `practice` reads their admins-only practice-rush board instead. */
export function useNyPlayer(uid: string | null | undefined, enabled = true, practice = false) {
  const [state, setState] = useState<{ key: string; player: NyPlayer | null } | null>(null);
  const key = `${practice ? "p" : "r"}:${uid ?? ""}`;
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !uid || !enabled) return;
    return onSnapshot(doc(db, practice ? "newyear_rush_test" : "newyear_players", uid), (s) => setState({ key, player: s.exists() ? (s.data() as NyPlayer) : null }), () => setState({ key, player: null }));
  }, [uid, enabled, practice, key]);
  const mine = state?.key === key ? state : null;
  return { player: mine?.player ?? null, loaded: !!mine };
}
/** Which board tiles (2 0 2 7) are filled. */
export function wordTiles(have: Record<Digit, number> | undefined): { d: Digit; on: boolean }[] {
  const left: Record<Digit, number> = { "2": have?.["2"] ?? 0, "0": have?.["0"] ?? 0, "7": have?.["7"] ?? 0 };
  return WORD.map((d) => { const on = left[d] > 0; if (on) left[d] -= 1; return { d, on }; });
}

export type NySpots = { taken: Record<string, { name: string; at: number }> };
export type NyReveal = { at: number; audience: "admins" | "everyone"; spots: { spot: number; name: string; gift: string; credit?: number; creditAt?: number }[] };
/** "Dec 31 at 10 PM" (Manila) — when the mystery gifts are revealed. */
export function revealWhen(at: number) {
  const d = new Date(at + 8 * 3_600_000);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${mon} ${d.getUTCDate()} at ${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
function useLiveDoc<T>(id: string, enabled: boolean) {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !enabled) return;
    return onSnapshot(doc(db, "newyear_live", id), (s) => setData(s.exists() ? (s.data() as T) : null), () => {});
  }, [id, enabled]);
  return enabled ? data : null;
}
export const useNySpots = (enabled: boolean) => useLiveDoc<NySpots>("spots", enabled);
export const useNyReveal = (enabled: boolean) => useLiveDoc<NyReveal>("reveal", enabled);

/** Beat map of a show song (newyear_music/{slot}): times in ms from the start of the file. */
export type BeatMap = { slot: number; bpm: number; beats: number[]; strong: number[]; energy: number[]; rate: number; duration: number; peaks?: number[]; updatedAt: number };
export function useBeatMap(slot: number | null | undefined) {
  const [map, setMap] = useState<BeatMap | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !slot) return;
    let off = false;
    getDoc(doc(db, "newyear_music", String(slot))).then((s) => { if (!off) setMap(s.exists() ? (s.data() as BeatMap) : null); }).catch(() => {});
    return () => { off = true; };
  }, [slot]);
  return slot ? map : null;
}

/* ───────────── callables ───────────── */
function call<A, R>(name: string) {
  return async (a: A): Promise<R> => {
    const { functions } = getFirebase();
    if (!functions) throw new Error("Not connected");
    return (await httpsCallable<A, R>(functions, name)(a)).data;
  };
}
export type ShotResult = { ok: true; result: "miss" | "taken" | "pop"; left: number; d?: Digit; spare?: boolean; completed?: boolean; player: NyPlayer; spot?: number | null };
export const nyShot = (roundId: string, i: number) => call<{ roundId: string; i: number }, ShotResult>("nyShot")({ roundId, i });
export const nyTrade = (digit: Digit, practice = false) => call<{ digit: Digit; practice: boolean }, { ok: true; completed: boolean; player: NyPlayer; spot?: number | null }>("nyTrade")({ digit, practice });
export const nyPickSpot = (spot: number) => call<{ spot: number }, { ok: true; spot: number; player: NyPlayer }>("nyPickSpot")({ spot });

export type NyTime = { id: string; at: string; balloons: number };
export const adminNySaveSchedule = (times: NyTime[]) => call<{ times: NyTime[] }, { ok: true; times: NyTime[] }>("adminNySaveSchedule")({ times });
export const adminNyStartNow = (audience: "admins" | "everyone", balloons: number, withShow: boolean) => call<{ audience: string; balloons: number; withShow: boolean }, { ok: true; id: string }>("adminNyStartNow")({ audience, balloons, withShow });
export const adminNyEndRound = () => call<Record<string, never>, { ok: true }>("adminNyEndRound")({});
export type NyAddWinnerPreview = { ok: true; uid: string; name: string; email: string; banned: boolean; activePlan: boolean; spot: number | null; have: Record<Digit, number>; open: number[] };
export const adminNyAddWinnerPreview = (who: string) => call<{ who: string; preview: true }, NyAddWinnerPreview>("adminNyAddWinner")({ who, preview: true });
export const adminNyAddWinner = (who: string, spot: number, reason: string) => call<{ who: string; spot: number; reason: string }, { ok: true; spot: number }>("adminNyAddWinner")({ who, spot, reason });
export const adminNySetGift = (spot: number, gift: string, credit: number) => call<{ spot: number; gift: string; credit: number }, { ok: true }>("adminNySetGift")({ spot, gift, credit });
export const adminNyLockGifts = (locked: boolean) => call<{ locked: boolean }, { ok: true; locked: boolean }>("adminNyLockGifts")({ locked });
export const adminNyClearTest = () => call<Record<string, never>, { ok: true; cleared: number }>("adminNyClearTest")({});
export type NyRushSettings = { startAt: number; roundSec: number; breakSec: number; shots: number; showFirst: boolean };
export const adminNyRushSave = (a: NyRushSettings) => call<NyRushSettings, { ok: true }>("adminNyRushSave")(a);
export const adminNyRushStart = (test: boolean, withShow = false) => call<{ test: boolean; withShow: boolean }, { ok: true; startAt: number }>("adminNyRushStart")({ test, withShow });
export const adminNyRushEnd = (test: boolean) => call<{ test: boolean }, { ok: true }>("adminNyRushEnd")({ test });
export const adminNyRushClearPractice = () => call<Record<string, never>, { ok: true }>("adminNyRushClearPractice")({});
export const adminNyRevealTest = () => call<Record<string, never>, { ok: true }>("adminNyRevealTest")({});

/* ───────────── admin reads ───────────── */
export function useNyAdminDoc<T>(id: "schedule" | "plan" | "stats" | "gifts") {
  const [data, setData] = useState<T | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(doc(db, "newyear_admin", id), (s) => { setData(s.exists() ? (s.data() as T) : null); setLoaded(true); }, () => setLoaded(true));
  }, [id]);
  return { data, loaded };
}
export type NyWinner = { spot: number; uid: string; name: string; short: string; email: string; completedAt: number; pickedAt: number; gift: string; credit?: number; creditedAt?: number; creditedAmount?: number; creditError?: string; giftAt?: number; giftBy?: string; test?: boolean; rush?: boolean; manual?: boolean; manualBy?: string; manualReason?: string };
export function useNyWinners() {
  const [rows, setRows] = useState<NyWinner[]>([]);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(collection(db, "newyear_winners"), (s) => setRows(s.docs.map((d) => d.data() as NyWinner).sort((a, b) => a.spot - b.spot)), () => {});
  }, []);
  return rows;
}
export function useNyRecentRounds(max = 12) {
  const [rows, setRows] = useState<(NyRound & { day?: string })[]>([]);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(query(collection(db, "newyear_rounds"), orderBy("showAt", "desc"), limit(max)), (s) => setRows(s.docs.map((d) => d.data() as NyRound & { day?: string })), () => {});
  }, [max]);
  return rows;
}
/** Admin: how many players are close (need 1 digit), read once. */
export type NyLog = { id: string; at: number; kind: "pop" | "miss" | "taken" | "trade" | "spot"; roundId?: string; shot?: number; of?: number; d?: Digit; spare?: boolean; completed?: boolean; cost?: number; spot?: number; rush?: boolean };
/** Admin: one player's history, newest first. */
export async function loadNyLog(uid: string): Promise<NyLog[]> {
  const { db } = getFirebase();
  if (!db) return [];
  const s = await getDocs(query(collection(db, "newyear_players", uid, "log"), orderBy("at", "desc"), limit(80)));
  return s.docs.map((d) => ({ ...(d.data() as Omit<NyLog, "id">), id: d.id }));
}
export async function loadNyPlayers(): Promise<NyPlayer[]> {
  const { db } = getFirebase();
  if (!db) return [];
  const s = await getDocs(collection(db, "newyear_players"));
  return s.docs.map((d) => ({ ...(d.data() as NyPlayer), uid: d.id }));
}
