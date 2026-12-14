"use client";

/**
 * Christmas season in the Community Room: Santa's daily flyby with the
 * countdown to Dec 25 (Manila time), and the CHRISTMAS letter game (one letter
 * a day, 3 spares buy a missing letter, a full word redeems a random gift).
 * Settings live on `settings/platform` (`christmas`), which every member
 * already downloads. Letters and gifts are handed out by the Cloud Functions
 * in functions/src/christmas.ts.
 */
import { useEffect, useState } from "react";
import { collection, doc, getDocs, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { onValue, ref as rtdbRef } from "firebase/database";
import { getFirebase } from "./firebase";

export type ChristmasMode = "off" | "admins" | "everyone";

export type ChristmasConfig = {
  /** off · admins (test: admins see it now, dates ignored) · everyone (between the dates). */
  mode: ChristmasMode;
  /** First day Santa flies, "YYYY-MM-DD" in Manila time. */
  startDate: string;
  /** Last day Santa flies (and letters are given), "YYYY-MM-DD" in Manila time. */
  endDate: string;
  /** The CHRISTMAS letter game is on. */
  letters: boolean;
  /** Last day to trade spares and redeem gifts. */
  redeemUntil: string;
  /** Manila days when Santa leaves 2 letters. */
  doubleDays: string[];
  /** The free letter a day for opening the Community Room. */
  dailyLetter: boolean;
  /** Community Room look: one theme, or a different one each day. */
  theme: ThemeChoice;
  /** Santa drops: snow, then Santa drops gifts the first members to tap them catch. */
  drops: DropsConfig;
  /** The Santa Express countdown movie on the first app open of each day (separate from the flyby). */
  movie: ChristmasMode;
};

export type DropTime = { id: string; at: string };
export type DropsConfig = {
  on: boolean;
  /**
   * Only older settings' public windows, read as snow times at their start. The real
   * snow times live in christmas_admin/schedule (admins only) and never in these settings.
   */
  times: DropTime[];
  gifts: number;
  /** Santa arrives this many minutes after the snow starts: a random point between snowMin and snowMax. */
  snowMin: number;
  snowMax: number;
  /** % chance a gift holds 2 letters. */
  doubleChance: number;
  /** How long the gifts stay on screen. */
  catchSeconds: number;
  /** Gifts stay until all are taken (they fly away when the next drop's snow starts, or after 12 hours). */
  untilTaken: boolean;
};
export const DEFAULT_DROPS: DropsConfig = {
  on: false,
  times: [{ id: "lunch", at: "12:00" }, { id: "afternoon", at: "15:00" }, { id: "evening", at: "20:00" }],
  gifts: 10, snowMin: 3, snowMax: 5, doubleChance: 10, catchSeconds: 60, untilTaken: false,
};

/* ───────────── Community Room themes ───────────── */
export type ThemeId = "a" | "b" | "c" | "d" | "e";
export type ThemeChoice = "rotate" | "none" | ThemeId;
export type ChatTheme = { id: ThemeId; name: string; wall: string; wallM: string; mine: string };
export const XMAS_THEMES: ChatTheme[] = [
  { id: "a", name: "Cozy pine", wall: "/christmas/room-a.webp", wallM: "/christmas/room-a-m.webp", mine: "linear-gradient(135deg,#B4232F,#8E1622)" },
  { id: "b", name: "Golden lights", wall: "/christmas/room-b.webp", wallM: "/christmas/room-b-m.webp", mine: "linear-gradient(135deg,#B4232F,#8E1622)" },
  { id: "c", name: "White Christmas", wall: "/christmas/room-c.webp", wallM: "/christmas/room-c-m.webp", mine: "linear-gradient(135deg,#3B6FB8,#24497E)" },
  { id: "d", name: "Parol night", wall: "/christmas/room-d.webp", wallM: "/christmas/room-d-m.webp", mine: "linear-gradient(135deg,#C0392B,#8E1622)" },
  { id: "e", name: "Red and gold", wall: "/christmas/room-e.webp", wallM: "/christmas/room-e-m.webp", mine: "linear-gradient(135deg,#C9A23F,#8C6A1C)" },
];

export const DEFAULT_CHRISTMAS: ChristmasConfig = { mode: "off", startDate: "2026-12-01", endDate: "2026-12-25", letters: false, redeemUntil: "2027-01-06", doubleDays: [], dailyLetter: true, theme: "rotate", drops: DEFAULT_DROPS, movie: "admins" };

const OFFSET = 8 * 3_600_000; // Manila is UTC+8, no daylight saving
const DAY = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" of a moment in Manila. */
export const manilaDate = (ms: number) => new Date(ms + OFFSET).toISOString().slice(0, 10);

/** Midnight (start of the day) in Manila of a "YYYY-MM-DD", as a timestamp. */
const manilaMidnight = (date: string) => Date.parse(`${date}T00:00:00Z`) - OFFSET;

export function cleanChristmas(v: Partial<ChristmasConfig> | null | undefined): ChristmasConfig {
  const mode: ChristmasMode = v?.mode === "admins" || v?.mode === "everyone" ? v.mode : "off";
  const startDate = v?.startDate && DATE_RE.test(v.startDate) ? v.startDate : DEFAULT_CHRISTMAS.startDate;
  const endDate = v?.endDate && DATE_RE.test(v.endDate) && v.endDate >= startDate ? v.endDate : DEFAULT_CHRISTMAS.endDate >= startDate ? DEFAULT_CHRISTMAS.endDate : startDate;
  const redeemUntil = v?.redeemUntil && DATE_RE.test(v.redeemUntil) && v.redeemUntil >= endDate ? v.redeemUntil : DEFAULT_CHRISTMAS.redeemUntil >= endDate ? DEFAULT_CHRISTMAS.redeemUntil : endDate;
  const doubleDays = Array.isArray(v?.doubleDays) ? Array.from(new Set(v.doubleDays.filter((d) => typeof d === "string" && DATE_RE.test(d)))).sort() : [];
  const theme: ThemeChoice = v?.theme === "none" || XMAS_THEMES.some((t) => t.id === v?.theme) ? (v!.theme as ThemeChoice) : "rotate";
  // the movie starts as admins-only until an admin picks Off or Everyone
  const movie: ChristmasMode = v?.movie === "off" || v?.movie === "everyone" ? v.movie : "admins";
  return { mode, startDate, endDate, letters: v?.letters === true, redeemUntil, doubleDays, dailyLetter: v?.dailyLetter !== false, theme, drops: cleanDrops(v?.drops), movie };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const clampInt = (x: unknown, lo: number, hi: number, d: number) => { const n = Math.floor(Number(x)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
/** Up to 8 distinct "HH:MM" snow times, earliest first. */
export function cleanTimes(v: unknown): DropTime[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? (v as { id?: unknown; at?: unknown }[]) : [])
    .map((t, i) => ({ id: typeof t?.id === "string" && /^[A-Za-z0-9_-]{1,30}$/.test(t.id) ? t.id : `t${i}`, at: String(t?.at ?? "") }))
    .filter((t) => TIME_RE.test(t.at) && !seen.has(t.at) && (seen.add(t.at), true))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 8);
}
export function cleanDrops(v: Partial<DropsConfig> | null | undefined): DropsConfig {
  if (!v) return DEFAULT_DROPS;
  // older settings had windows {start, end}: each becomes a snow time at its start
  const legacy = (v as { windows?: { id?: unknown; start?: unknown }[] }).windows;
  const times = cleanTimes(Array.isArray(legacy) ? legacy.map((w) => ({ id: w?.id, at: w?.start })) : []);
  const snowMin = clampInt(v.snowMin, 1, 15, 3);
  return {
    on: v.on === true, times,
    gifts: clampInt(v.gifts, 1, 30, 10),
    snowMin, snowMax: Math.max(snowMin, clampInt(v.snowMax, 1, 15, 5)),
    doubleChance: clampInt(v.doubleChance, 0, 100, 10),
    catchSeconds: clampInt(v.catchSeconds, 20, 3600, 60),
    untilTaken: v.untilTaken === true,
  };
}

/** Today's Community Room theme (rotating themes change at midnight, Manila). */
export function themeFor(cfg: ChristmasConfig, now = Date.now()): ChatTheme | null {
  if (cfg.theme === "none") return null;
  if (cfg.theme !== "rotate") return XMAS_THEMES.find((t) => t.id === cfg.theme) ?? null;
  const days = Math.round((manilaMidnight(manilaDate(now)) - manilaMidnight(cfg.startDate)) / DAY);
  return XMAS_THEMES[((days % XMAS_THEMES.length) + XMAS_THEMES.length) % XMAS_THEMES.length];
}

/**
 * Whether this person gets the Santa Express countdown movie today: from the
 * season's start date through Christmas Day (Manila). Admins-only ignores the
 * start date so it can be tested early; nobody gets it after Dec 25.
 */
export function movieActive(cfg: ChristmasConfig, isAdmin: boolean, now = Date.now()): boolean {
  if (cfg.movie === "off") return false;
  if (christmasCountdown(cfg, now).phase === "after") return false;
  if (cfg.movie === "admins") return isAdmin;
  return manilaDate(now) >= cfg.startDate;
}

/** Whether this person sees Santa today. */
export function christmasActive(cfg: ChristmasConfig, isAdmin: boolean, now = Date.now()): boolean {
  if (cfg.mode === "off") return false;
  if (cfg.mode === "admins") return isAdmin; // test mode: dates don't apply
  const today = manilaDate(now);
  return today >= cfg.startDate && today <= cfg.endDate;
}

export type Countdown =
  | { phase: "days"; days: number }
  | { phase: "eve"; hours: number; minutes: number }
  | { phase: "day" }
  | { phase: "after" };

/** Where we are against Christmas Day (Dec 25 of the season's year, Manila). */
export function christmasCountdown(cfg: ChristmasConfig, now = Date.now()): Countdown {
  const year = cfg.startDate.slice(0, 4);
  const xmas = `${year}-12-25`;
  const today = manilaDate(now);
  if (today === xmas) return { phase: "day" };
  if (today > xmas) return { phase: "after" };
  const target = manilaMidnight(xmas);
  if (today === `${year}-12-24`) {
    const left = Math.max(0, target - now);
    return { phase: "eve", hours: Math.floor(left / 3_600_000), minutes: Math.floor((left % 3_600_000) / 60_000) };
  }
  return { phase: "days", days: Math.round((target - manilaMidnight(today)) / DAY) };
}

/** Short label for the header chip: "21d", "7h", "Today". */
export function countdownChip(c: Countdown): string {
  if (c.phase === "days") return `${c.days}d`;
  if (c.phase === "eve") return c.hours >= 1 ? `${c.hours}h` : `${Math.max(1, c.minutes)}m`;
  return c.phase === "day" ? "Today" : "🎄";
}

const LS_KEY = "investure:xmas:flyby";
/** Santa flies by itself once a Manila day per device. */
export function flybyDueToday(now = Date.now()): boolean {
  try { return window.localStorage.getItem(LS_KEY) !== manilaDate(now); } catch { return false; }
}
export function markFlybyShown(now = Date.now()): void {
  try { window.localStorage.setItem(LS_KEY, manilaDate(now)); } catch { /* private mode */ }
}

/* ───────────── CHRISTMAS letter game ───────────── */

export const XMAS_WORD = "CHRISTMAS";
export const XMAS_LETTERS = Array.from(new Set(XMAS_WORD.split("")));
export const XMAS_NEED: Record<string, number> = Object.fromEntries(XMAS_LETTERS.map((l) => [l, XMAS_WORD.split("").filter((c) => c === l).length]));
export const SPARE_COST = 3;

export type XmasPlayer = {
  uid: string; name: string;
  have: Record<string, number>; spares: number;
  /** Which letters the spares are; older spares may be unnamed (spares − sum). */
  spareBy?: Record<string, number>;
  lastDay: string | null; today: { day: string; letters: string[] } | null;
  lettersTotal: number; daysCollected: number; setsDone: number; updatedAt: number;
  dropsCaught?: number; lastLetter?: { letters: string[]; source: LetterSource; at: number } | null;
};
export type LetterSource = "daily" | "drop" | "trade" | "redeem";
export type LetterLog = { id: string; at: number; source: LetterSource; letters: string[]; spares?: number; note?: string };
export type GiftKind = "points" | "wallet" | "load";
export type XmasGift = {
  id: string; uid: string; name: string; kind: GiftKind; amount: number; label: string; itemId: string; set: number; at: number;
  status: "credited" | "needs_number" | "to_send" | "sent";
  mobile?: string; numberAt?: number; sentAt?: number; sentByName?: string; sentRef?: string;
};
/** paused: stays in the list (and the shuffle names) but is never drawn. */
export type PoolItem = { id: string; kind: GiftKind; amount: number; chance: number; limit: number | null; paused?: boolean };
export type XmasStats = {
  players?: number; letters?: number; spares?: number; trades?: number; sets?: number; dropLetters?: number; dropCatches?: number;
  gifts?: Partial<Record<GiftKind, number>>; giftAmounts?: Partial<Record<GiftKind, number>>; days?: Record<string, number>;
};

export const GIFT_KIND_LABEL: Record<GiftKind, string> = { points: "Game Points", wallet: "Wallet credit", load: "Mobile load" };
export const giftLabel = (g: { kind: GiftKind; amount: number }) =>
  g.kind === "points" ? `${g.amount.toLocaleString("en-PH")} Game Points` : g.kind === "wallet" ? `₱${g.amount.toLocaleString("en-PH")} wallet credit` : `₱${g.amount.toLocaleString("en-PH")} load`;

/**
 * Which of the 9 tiles are filled (the two S tiles fill in order), and the
 * small badge on the last tile of a letter: "+N" = N spare copies of it.
 */
export function boardTiles(have: Record<string, number> | undefined, spareBy?: Record<string, number>): { letter: string; on: boolean; badge: string | null }[] {
  const used: Record<string, number> = {};
  return XMAS_WORD.split("").map((l, i) => {
    used[l] = (used[l] ?? 0) + 1;
    const on = (have?.[l] ?? 0) >= used[l];
    const extra = Math.max(0, Math.floor(spareBy?.[l] ?? 0));
    const last = XMAS_WORD.lastIndexOf(l) === i;
    const badge = !last || extra === 0 ? null : `+${extra}`;
    return { letter: l, on, badge };
  });
}
/** Which spares a trade would use, in order (older unnamed ones first, then the biggest pile). Null when any are unnamed. */
export function spareUseOrder(spares: number, spareBy: Record<string, number> | undefined, n = SPARE_COST): string[] | null {
  const by = { ...(spareBy ?? {}) };
  const named = XMAS_LETTERS.reduce((s, l) => s + Math.max(0, by[l] ?? 0), 0);
  if (named < spares) return null;
  const out: string[] = [];
  for (let k = 0; k < n; k++) {
    let best: string | null = null;
    for (const l of XMAS_LETTERS) if ((by[l] ?? 0) > 0 && (best === null || by[l] > by[best])) best = l;
    if (!best) break;
    by[best] -= 1; out.push(best);
  }
  return out;
}
export const lettersHeld = (have: Record<string, number> | undefined) => XMAS_LETTERS.reduce((s, l) => s + Math.min(XMAS_NEED[l], have?.[l] ?? 0), 0);
export const missingLetters = (have: Record<string, number> | undefined) => XMAS_LETTERS.filter((l) => (have?.[l] ?? 0) < XMAS_NEED[l]);
export const wordComplete = (have: Record<string, number> | undefined) => missingLetters(have).length === 0;

/** Letters are handed out (same dates as Santa). */
export function lettersOpen(cfg: ChristmasConfig, isAdmin: boolean, now = Date.now()): boolean {
  return cfg.letters && christmasActive(cfg, isAdmin, now);
}
/** Trading and redeeming stay open until redeemUntil (admins-only test mode ignores dates). */
export function redeemOpen(cfg: ChristmasConfig, isAdmin: boolean, now = Date.now()): boolean {
  if (!cfg.letters || cfg.mode === "off") return false;
  if (cfg.mode === "admins") return isAdmin;
  const today = manilaDate(now);
  return today >= cfg.startDate && today <= cfg.redeemUntil;
}

/** The signed-in member's board (null until they get their first letter). */
export function useXmasPlayer(uid: string | null | undefined, enabled = true) {
  const [player, setPlayer] = useState<XmasPlayer | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !uid || !enabled) return;
    return onSnapshot(doc(db, "christmas_players", uid), (s) => { setPlayer(s.exists() ? (s.data() as XmasPlayer) : null); setLoaded(true); }, () => setLoaded(true));
  }, [uid, enabled]);
  return { player, loaded };
}

/** The signed-in member's gifts, newest first. */
export function useMyXmasGifts(uid: string | null | undefined, enabled = true) {
  const [gifts, setGifts] = useState<XmasGift[]>([]);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !uid || !enabled) return;
    return onSnapshot(query(collection(db, "christmas_gifts"), where("uid", "==", uid), limit(50)), (s) => {
      setGifts(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<XmasGift, "id">) })).sort((a, b) => b.at - a.at));
    }, () => {});
  }, [uid, enabled]);
  return gifts;
}

export type CollectResult = {
  ok: true; status: "new" | "already" | "closed" | "no-plan" | "suspended";
  drawn?: string[]; repeats?: number; double: boolean; player: XmasPlayer;
};
function call<A, R>(name: string) {
  return async (a: A): Promise<R> => {
    const { functions } = getFirebase();
    if (!functions) throw new Error("Not connected");
    return (await httpsCallable<A, R>(functions, name)(a)).data;
  };
}
export const xmasCollect = () => call<Record<string, never>, CollectResult>("xmasCollect")({});
export const xmasTrade = (letter: string) => call<{ letter: string }, { ok: true; player: XmasPlayer }>("xmasTrade")({ letter });
export const xmasRedeem = () => call<Record<string, never>, { ok: true; gift: XmasGift; labels: string[]; player: XmasPlayer }>("xmasRedeem")({});
export const xmasSetLoadNumber = (giftId: string, mobile: string) => call<{ giftId: string; mobile: string }, { ok: true; mobile: string }>("xmasSetLoadNumber")({ giftId, mobile });
export const adminXmasSavePool = (items: PoolItem[]) => call<{ items: PoolItem[] }, { ok: true; items: PoolItem[] }>("adminXmasSavePool")({ items });
export const adminXmasLoadSent = (giftId: string, ref?: string) => call<{ giftId: string; ref?: string }, { ok: true }>("adminXmasLoadSent")({ giftId, ref });

/** Admin: a christmas_admin document (pool, stock, stats). */
export function useXmasAdminDoc<T>(id: "pool" | "stock" | "stats" | "dropPlan" | "schedule") {
  const [data, setData] = useState<T | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(doc(db, "christmas_admin", id), (s) => { setData(s.exists() ? (s.data() as T) : null); setLoaded(true); }, () => setLoaded(true));
  }, [id]);
  return { data, loaded };
}

/** Admin: the most recent gifts (all members). */
export function useAllXmasGifts(max = 500) {
  const [gifts, setGifts] = useState<XmasGift[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(query(collection(db, "christmas_gifts"), orderBy("at", "desc"), limit(max)), (s) => {
      setGifts(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<XmasGift, "id">) })));
      setLoaded(true);
    }, () => setLoaded(true));
  }, [max]);
  return { gifts, loaded };
}


/* ───────────── Santa drops ───────────── */
export type DropClaim = { i: number; uid: string; name: string; letters: string[]; at: number };
export type LiveDrop = { id: string; audience: "admins" | "everyone"; snowAt: number; dropAt: number; endsAt: number; gifts: number; claims: DropClaim[]; windowId?: string; test?: boolean; by?: string; untilTaken?: boolean; /** Santa comes back later today (never says when). */ moreToday?: boolean };
export type DropPhase = "idle" | "snow" | "drop" | "done";
/** How long the "Santa's sack is empty" result stays after a drop. */
export const DROP_RESULT_MS = 90_000;

/** Where a drop is at `now`: snow (Santa is coming), drop (gifts on screen), done (result card), or idle. */
export function dropPhase(d: LiveDrop | null, now: number): DropPhase {
  if (!d || now < d.snowAt) return "idle";
  if (now < d.dropAt) return "snow";
  const empty = (d.claims?.length ?? 0) >= d.gifts;
  if (now < d.endsAt && !empty) return "drop";
  const over = empty ? Math.max(...d.claims.map((c) => c.at), d.dropAt) : d.endsAt;
  return now < over + DROP_RESULT_MS ? "done" : "idle";
}

/** The drop on screen (one small document every signed-in member listens to while Christmas is on). */
export function useLiveDrop(enabled: boolean) {
  const [drop, setDrop] = useState<LiveDrop | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !enabled) return;
    return onSnapshot(doc(db, "christmas_live", "drop"), (s) => setDrop(s.exists() ? (s.data() as LiveDrop) : null), () => {});
  }, [enabled]);
  return enabled ? drop : null;
}

export const xmasCatch = (dropId: string, i: number) => call<{ dropId: string; i: number }, { ok: true; letters: string[]; repeats: number; player: XmasPlayer }>("xmasCatch")({ dropId, i });
/** Admin: the exact daily snow times, kept in christmas_admin/schedule (members never read it). */
export const adminXmasSaveSchedule = (times: DropTime[]) => call<{ times: DropTime[] }, { ok: true; times: DropTime[] }>("adminXmasSaveSchedule")({ times });
export const adminXmasDropNow = (audience: "admins" | "everyone", snowSeconds: number) => call<{ audience: string; snowSeconds: number }, { ok: true; id: string }>("adminXmasDropNow")({ audience, snowSeconds });

/* ───────────── Admin: players and drops ───────────── */
/** Admin: every member's board (read once; `reload` reads again). */
export function useXmasPlayers() {
  const [players, setPlayers] = useState<XmasPlayer[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    let off = false;
    getDocs(collection(db, "christmas_players")).then((s) => {
      if (off) return;
      setPlayers(s.docs.map((d) => ({ ...(d.data() as XmasPlayer), uid: d.id })));
      setLoaded(true);
    }).catch(() => { if (!off) setLoaded(true); });
    return () => { off = true; };
  }, [n]);
  return { players, loaded, reload: () => setN((x) => x + 1) };
}

/** Admin: one member's letter history, newest first. */
export async function loadLetterLog(uid: string): Promise<LetterLog[]> {
  const { db } = getFirebase();
  if (!db) return [];
  const s = await getDocs(query(collection(db, "christmas_players", uid, "log"), orderBy("at", "desc"), limit(100)));
  return s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LetterLog, "id">) }));
}

/** Admin: the latest drops with who caught what. */
export function useRecentDrops(max = 15) {
  const [drops, setDrops] = useState<(LiveDrop & { day?: string })[]>([]);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(query(collection(db, "christmas_drops"), orderBy("dropAt", "desc"), limit(max)), (s) => {
      setDrops(s.docs.map((d) => d.data() as LiveDrop & { day?: string }));
    }, () => {});
  }, [max]);
  return drops;
}

/** Server clock minus this phone's clock, so every phone agrees on when Santa arrives. */
export function useServerOffset(enabled: boolean) {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const { rtdb } = getFirebase();
    if (!rtdb || !enabled) return;
    return onValue(rtdbRef(rtdb, ".info/serverTimeOffset"), (s) => setOffset(Number(s.val()) || 0));
  }, [enabled]);
  return offset;
}
