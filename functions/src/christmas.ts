/**
 * Christmas letter game (Community Room).
 *
 * Every Manila day a member with an active plan who opens the Community Room
 * gets one random letter of CHRISTMAS (two on admin-scheduled double days).
 * A letter they already have becomes a spare; 3 spares buy any missing
 * letter, and spares carry over to the next set. A full word redeems one
 * random gift from the admin's pool (Game Points, wallet credit, or mobile
 * load the team sends by hand), then the board starts again.
 *
 * Everything that gives letters or gifts happens here, in transactions.
 *   christmas_players/{uid}  — the member's board (member reads own; server writes)
 *   christmas_gifts/{id}     — every gift won (member reads own; admins read all)
 *   christmas_admin/pool     — gift pool (admins read; written by adminXmasSavePool)
 *   christmas_admin/stock    — how many of each gift went out (server only)
 *   christmas_admin/stats    — running totals for the admin page
 * Settings (season, letters on/off, redeem-until, double days) live on
 * settings/platform.christmas, which the members' app already reads.
 */
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { randomInt } from "crypto";
import { db } from "./init";
import { peso } from "./compplan-config";
import { recordPoints } from "./points-ledger";

export const WORD = "CHRISTMAS";
const LETTERS = Array.from(new Set(WORD.split("")));
const NEED: Record<string, number> = Object.fromEntries(LETTERS.map((l) => [l, WORD.split("").filter((c) => c === l).length]));
const SPARE_COST = 3;
const OFFSET = 8 * 3_600_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const manilaDate = (ms: number) => new Date(ms + OFFSET).toISOString().slice(0, 10);

type Mode = "off" | "admins" | "everyone";
/** An exact snow time "HH:MM" (Manila). Santa arrives snowMin–snowMax minutes after the snow starts. */
type DropTime = { id: string; at: string };
type Drops = { on: boolean; times: DropTime[]; gifts: number; snowMin: number; snowMax: number; doubleChance: number; catchSeconds: number; untilTaken: boolean };
type Cfg = { mode: Mode; startDate: string; endDate: string; letters: boolean; redeemUntil: string; doubleDays: string[]; dailyLetter: boolean; drops: Drops };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const clampInt = (x: unknown, lo: number, hi: number, d: number) => { const n = Math.floor(Number(x)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
/** Up to 8 distinct "HH:MM" snow times, earliest first. */
export function cleanTimes(v: unknown): DropTime[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    .map((t, i) => ({ id: typeof t?.id === "string" && /^[A-Za-z0-9_-]{1,30}$/.test(t.id) ? t.id : `t${i}`, at: String(t?.at ?? "") }))
    .filter((t) => TIME_RE.test(t.at) && !seen.has(t.at) && (seen.add(t.at), true))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 8);
}
export function cleanDrops(v: Record<string, unknown> | undefined): Drops {
  // the snow times live in christmas_admin/schedule (admins only); older settings
  // still carry public windows {start, end}: each becomes a snow time at its start
  const times = cleanTimes(Array.isArray(v?.windows) ? (v!.windows as Record<string, unknown>[]).map((w) => ({ id: w?.id, at: w?.start })) : []);
  const snowMin = clampInt(v?.snowMin, 1, 15, 3);
  return {
    on: v?.on === true, times,
    gifts: clampInt(v?.gifts, 1, 30, 10),
    snowMin, snowMax: Math.max(snowMin, clampInt(v?.snowMax, 1, 15, 5)),
    doubleChance: clampInt(v?.doubleChance, 0, 100, 10),
    catchSeconds: clampInt(v?.catchSeconds, 20, 3600, 60),
    untilTaken: v?.untilTaken === true,
  };
}

function cleanCfg(v: Record<string, unknown> | undefined): Cfg {
  const s = (x: unknown, d: string) => (typeof x === "string" && DATE_RE.test(x) ? x : d);
  const mode: Mode = v?.mode === "admins" || v?.mode === "everyone" ? v.mode : "off";
  const startDate = s(v?.startDate, "2026-12-01");
  const endDate = s(v?.endDate, "2026-12-25");
  const redeemUntil = s(v?.redeemUntil, "2027-01-06");
  const doubleDays = Array.isArray(v?.doubleDays) ? (v!.doubleDays as unknown[]).filter((d): d is string => typeof d === "string" && DATE_RE.test(d)) : [];
  return {
    mode, startDate, endDate, letters: v?.letters === true, redeemUntil: redeemUntil < endDate ? endDate : redeemUntil, doubleDays,
    dailyLetter: v?.dailyLetter !== false,
    drops: cleanDrops(v?.drops as Record<string, unknown> | undefined),
  };
}
async function loadCfg(): Promise<Cfg> {
  const snap = await db.doc("settings/platform").get();
  return cleanCfg(snap.data()?.christmas as Record<string, unknown> | undefined);
}
/** Letters are handed out (admins-only test mode ignores the dates). */
const lettersOpen = (c: Cfg, isAdmin: boolean, today: string) =>
  c.letters && (c.mode === "admins" ? isAdmin : c.mode === "everyone" && today >= c.startDate && today <= c.endDate);
/** Trading spares and redeeming stay open until the redeem-until date. */
const redeemOpen = (c: Cfg, isAdmin: boolean, today: string) =>
  c.letters && (c.mode === "admins" ? isAdmin : c.mode === "everyone" && today >= c.startDate && today <= c.redeemUntil);

type Source = "daily" | "drop" | "trade" | "redeem";
type Player = {
  uid: string; name: string;
  have: Record<string, number>; spares: number;
  /** Which letters the spares are (shown as ×2 on the board). Spares from before this existed may be unnamed: spares − sum. */
  spareBy: Record<string, number>;
  lastDay: string | null; today: { day: string; letters: string[] } | null;
  lettersTotal: number; daysCollected: number; setsDone: number;
  dropsCaught: number; lastLetter: { letters: string[]; source: Source; at: number } | null;
  updatedAt: number;
};
const emptyHave = () => Object.fromEntries(LETTERS.map((l) => [l, 0])) as Record<string, number>;
const sumOf = (r: Record<string, number>) => LETTERS.reduce((s, l) => s + (r[l] ?? 0), 0);
function readPlayer(uid: string, d: Record<string, unknown> | undefined, name: string): Player {
  const have = emptyHave();
  const h = (d?.have ?? {}) as Record<string, unknown>;
  for (const l of LETTERS) have[l] = Math.max(0, Math.min(NEED[l], Math.floor(Number(h[l]) || 0)));
  const spares = Math.max(0, Math.floor(Number(d?.spares) || 0));
  const spareBy = emptyHave();
  const sb = (d?.spareBy ?? {}) as Record<string, unknown>;
  for (const l of LETTERS) spareBy[l] = Math.max(0, Math.floor(Number(sb[l]) || 0));
  trimSpareBy(spareBy, spares);
  return {
    uid, name,
    have,
    spares,
    spareBy,
    lastDay: typeof d?.lastDay === "string" ? d.lastDay : null,
    today: (d?.today as Player["today"]) ?? null,
    lettersTotal: Number(d?.lettersTotal) || 0,
    daysCollected: Number(d?.daysCollected) || 0,
    setsDone: Number(d?.setsDone) || 0,
    dropsCaught: Number(d?.dropsCaught) || 0,
    lastLetter: (d?.lastLetter as Player["lastLetter"]) ?? null,
    updatedAt: Number(d?.updatedAt) || 0,
  };
}
/** Give drawn letters to a board: missing ones fill tiles, the rest become spares. Returns how many were spares. */
function giveLetters(p: Player, letters: string[]): number {
  let repeats = 0;
  for (const l of letters) {
    if (p.have[l] < NEED[l]) p.have[l] += 1;
    else { p.spares += 1; p.spareBy[l] += 1; repeats += 1; }
  }
  return repeats;
}
/** The letter with the most named spares (ties: word order), skipping `avoid` unless it's the only one left. */
function biggestSpare(by: Record<string, number>, avoid?: string): string | null {
  let best: string | null = null;
  for (const l of LETTERS) if (l !== avoid && by[l] > 0 && (best === null || by[l] > by[best])) best = l;
  return best ?? (avoid && by[avoid] > 0 ? avoid : null);
}
/** Named spares can't add up to more than the spares held: drop the biggest piles first. */
function trimSpareBy(by: Record<string, number>, spares: number) {
  let over = sumOf(by) - spares;
  while (over > 0) { const l = biggestSpare(by); if (!l) break; by[l] -= 1; over -= 1; }
}
/** Spend n spares: unnamed (older) ones first, then the letter they have the most of — never the one being traded for if avoidable. */
function takeSpares(p: Player, n: number, forLetter?: string) {
  let unnamed = Math.max(0, p.spares - sumOf(p.spareBy));
  for (let k = 0; k < n; k++) {
    if (unnamed > 0) { unnamed -= 1; continue; }
    const l = biggestSpare(p.spareBy, forLetter);
    if (l) p.spareBy[l] -= 1;
  }
  p.spares -= n;
}
/**
 * Boards from before spares had names: replay the member's letter history once
 * to work out which letters the spares are (trades are assumed to have used the
 * biggest pile first). Reads only — call before any write in the transaction.
 */
async function nameOldSpares(tx: FirebaseFirestore.Transaction, uid: string, p: Player, raw: Record<string, unknown> | undefined) {
  if (!raw || raw.spareBy !== undefined || p.spares <= 0) return;
  const logs = await tx.get(playerRef(uid).collection("log").orderBy("at", "asc"));
  const have = emptyHave();
  const by = emptyHave();
  for (const doc of logs.docs) {
    const e = doc.data() as { source?: Source; letters?: unknown };
    const letters = Array.isArray(e.letters) ? (e.letters as unknown[]).map(String).filter((l) => LETTERS.includes(l)) : [];
    if (e.source === "daily" || e.source === "drop") {
      for (const l of letters) { if (have[l] < NEED[l]) have[l] += 1; else by[l] += 1; }
    } else if (e.source === "trade") {
      for (let k = 0; k < SPARE_COST; k++) { const l = biggestSpare(by, letters[0]); if (l) by[l] -= 1; }
      for (const l of letters) if (have[l] < NEED[l]) have[l] += 1;
    } else if (e.source === "redeem") {
      for (const l of LETTERS) have[l] = 0;
    }
  }
  trimSpareBy(by, p.spares);
  p.spareBy = by;
}
const drawLetter = () => WORD[randomInt(WORD.length)];
/** One line in the member's letter history (admins read it in Admin › Christmas › Players). */
function logLetters(tx: FirebaseFirestore.Transaction, uid: string, e: { at: number; source: Source; letters: string[]; spares?: number; note?: string }) {
  tx.set(db.collection("christmas_players").doc(uid).collection("log").doc(), e);
}
const isComplete = (p: Player) => LETTERS.every((l) => p.have[l] >= NEED[l]);

const userRef = (uid: string) => db.collection("users").doc(uid);
const playerRef = (uid: string) => db.collection("christmas_players").doc(uid);
const poolRef = db.doc("christmas_admin/pool");
const stockRef = db.doc("christmas_admin/stock");
const statsRef = db.doc("christmas_admin/stats");
const nameOf = (u: Record<string, unknown>, uid: string) => {
  const p = (u.profile ?? {}) as { name?: string; email?: string };
  return p.name || p.email?.split("@")[0] || uid.slice(0, 6);
};
const hasActivePlan = (u: Record<string, unknown>) =>
  Array.isArray(u.placements) && (u.placements as { capital?: unknown }[]).some((x) => Number(x?.capital) > 0);

function requireUid(auth: { uid: string } | undefined): string {
  if (!auth) throw new HttpsError("unauthenticated", "Sign in required.");
  return auth.uid;
}

/* ───────────── daily letter ───────────── */
export const xmasCollect = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const cfg = await loadCfg();
  const now = Date.now();
  const today = manilaDate(now);
  return db.runTransaction(async (tx) => {
    const [uSnap, pSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid))]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    await nameOldSpares(tx, uid, p, pSnap.data());
    // an older board just got its spares named: save that even when no letter is given today
    const named = pSnap.exists && pSnap.data()?.spareBy === undefined && p.spares > 0;
    const done = <T,>(r: T): T => { if (named) tx.update(playerRef(uid), { spareBy: p.spareBy }); return r; };
    const isAdmin = u.isAdmin === true;
    const base = { ok: true, word: WORD, spareCost: SPARE_COST, double: cfg.doubleDays.includes(today) };
    if (!lettersOpen(cfg, isAdmin, today) || !cfg.dailyLetter) return done({ ...base, status: "closed", player: p });
    if (u.banned) return done({ ...base, status: "suspended", player: p });
    if (p.lastDay === today) return done({ ...base, status: "already", drawn: p.today?.letters ?? [], player: p });
    if (!hasActivePlan(u)) return done({ ...base, status: "no-plan", player: p });

    const n = base.double ? 2 : 1;
    const drawn = Array.from({ length: n }, drawLetter);
    const repeats = giveLetters(p, drawn);
    const first = !pSnap.exists;
    p.lastDay = today;
    p.today = { day: today, letters: drawn };
    p.lastLetter = { letters: drawn, source: "daily", at: now };
    logLetters(tx, uid, { at: now, source: "daily", letters: drawn, spares: repeats, ...(base.double ? { note: "Double letter day" } : {}) });
    p.lettersTotal += n;
    p.daysCollected += 1;
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    tx.set(statsRef, { letters: FieldValue.increment(n), spares: FieldValue.increment(repeats), ...(first ? { players: FieldValue.increment(1) } : {}), days: { [today]: FieldValue.increment(1) }, updatedAt: now }, { merge: true });
    return { ...base, status: "new", drawn, repeats, player: p };
  });
});

/* ───────────── 3 spares → any missing letter ───────────── */
export const xmasTrade = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const letter = String((request.data as { letter?: unknown } | undefined)?.letter ?? "").toUpperCase();
  if (!LETTERS.includes(letter)) throw new HttpsError("invalid-argument", "Choose a letter of CHRISTMAS.");
  const cfg = await loadCfg();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const [uSnap, pSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid))]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    if (!redeemOpen(cfg, u.isAdmin === true, manilaDate(now))) throw new HttpsError("failed-precondition", "The Christmas letters have closed.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    await nameOldSpares(tx, uid, p, pSnap.data());
    if (p.spares < SPARE_COST) throw new HttpsError("failed-precondition", `You need ${SPARE_COST} spares to trade.`);
    if (p.have[letter] >= NEED[letter]) throw new HttpsError("failed-precondition", `You already have ${NEED[letter] > 1 ? "both" : "the"} ${letter}.`);
    takeSpares(p, SPARE_COST, letter);
    p.have[letter] += 1;
    p.lastLetter = { letters: [letter], source: "trade", at: now };
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    logLetters(tx, uid, { at: now, source: "trade", letters: [letter], note: `Traded ${SPARE_COST} spares` });
    tx.set(statsRef, { trades: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return { ok: true, player: p };
  });
});

/* ───────────── gift pool ───────────── */
type Kind = "points" | "wallet" | "load";
/** paused: kept in the list (and in the shuffle names) but never drawn. */
type PoolItem = { id: string; kind: Kind; amount: number; chance: number; limit: number | null; paused?: boolean };
const KINDS: Kind[] = ["points", "wallet", "load"];
export const giftLabel = (g: { kind: Kind; amount: number }) =>
  g.kind === "points" ? `${g.amount.toLocaleString("en-PH")} Game Points` : g.kind === "wallet" ? `${peso(g.amount)} wallet credit` : `${peso(g.amount)} load`;
function readPool(d: Record<string, unknown> | undefined): PoolItem[] {
  const items = Array.isArray(d?.items) ? (d!.items as Record<string, unknown>[]) : [];
  return items
    .map((x) => ({ id: String(x.id ?? ""), kind: x.kind as Kind, amount: Number(x.amount), chance: Number(x.chance), limit: x.limit == null ? null : Math.floor(Number(x.limit)), ...(x.paused === true ? { paused: true } : {}) }))
    .filter((x) => x.id && KINDS.includes(x.kind) && x.amount > 0 && x.chance > 0 && (x.limit === null || x.limit >= 0));
}

export const xmasRedeem = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const cfg = await loadCfg();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const gsRef = userRef(uid).collection("game").doc("state");
    const [uSnap, pSnap, poolSnap, stockSnap, gsSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid)), tx.get(poolRef), tx.get(stockRef), tx.get(gsRef)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    if (!redeemOpen(cfg, u.isAdmin === true, manilaDate(now))) throw new HttpsError("failed-precondition", "Christmas gifts have closed.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    const name = nameOf(u, uid);
    const p = readPlayer(uid, pSnap.data(), name);
    await nameOldSpares(tx, uid, p, pSnap.data());
    if (!isComplete(p)) throw new HttpsError("failed-precondition", "Complete the word CHRISTMAS first.");
    const given = ((stockSnap.data()?.given ?? {}) as Record<string, number>);
    const pool = readPool(poolSnap.data());
    const open = pool.filter((x) => !x.paused && (x.limit === null || (given[x.id] ?? 0) < x.limit));
    if (!open.length) throw new HttpsError("resource-exhausted", "Santa's gift bag is empty right now. Your letters are safe; try again later.");

    // weighted draw among gifts that are still in stock
    const total = open.reduce((s, x) => s + x.chance, 0);
    let r = (randomInt(1_000_000) / 1_000_000) * total;
    let pick = open[open.length - 1];
    for (const x of open) { if ((r -= x.chance) < 0) { pick = x; break; } }
    const label = giftLabel(pick);

    const giftRef = db.collection("christmas_gifts").doc();
    const gift = { uid, name, kind: pick.kind, amount: pick.amount, label, itemId: pick.id, set: p.setsDone + 1, at: now, status: pick.kind === "load" ? "needs_number" : "credited" };
    tx.set(giftRef, gift);
    tx.set(stockRef, { given: { [pick.id]: FieldValue.increment(1) }, updatedAt: now }, { merge: true });
    tx.set(statsRef, { sets: FieldValue.increment(1), gifts: { [pick.kind]: FieldValue.increment(1) }, giftAmounts: { [pick.kind]: FieldValue.increment(pick.amount) }, updatedAt: now }, { merge: true });

    // board starts again; spares carry over
    p.have = emptyHave();
    p.setsDone += 1;
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    logLetters(tx, uid, { at: now, source: "redeem", letters: [], note: `Completed CHRISTMAS · won ${label}` });

    if (pick.kind === "points") {
      const cur = gsSnap.exists ? (Number(gsSnap.data()?.points) || 0) : 0;
      tx.set(gsRef, { points: cur + pick.amount }, { merge: true });
      recordPoints(tx, { uid, name, at: now, type: "christmas_gift", delta: pick.amount, balanceAfter: cur + pick.amount, description: "Christmas gift (CHRISTMAS letters)", ref: { game: "christmas", giftId: giftRef.id }, stats: { "christmas.gifts": 1, "christmas.points": pick.amount }, daily: { christmasGift: pick.amount } });
      tx.set(userRef(uid).collection("activity").doc(), { type: "game-points", title: "Christmas gift", subtitle: `${pick.amount.toLocaleString("en-PH")} game points from Santa`, points: pick.amount, game: "christmas", at: FieldValue.serverTimestamp() });
      tx.set(userRef(uid).collection("notifications").doc(), { type: "christmas-gift", title: `Christmas gift: +${pick.amount.toLocaleString("en-PH")} Game Points`, body: "Added to your Game Points. Merry Christmas!", at: now, read: false });
    } else if (pick.kind === "wallet") {
      const before = Math.round((Number((u.balances as { wallet?: number } | undefined)?.wallet) || 0) * 100) / 100;
      tx.update(userRef(uid), { "balances.wallet": Math.round((before + pick.amount) * 100) / 100 });
      tx.set(userRef(uid).collection("activity").doc(), { type: "wallet-adjustment", title: "Christmas gift", subtitle: "Added to your wallet", amount: pick.amount, amountKind: "in", tag: "Christmas gift", at: FieldValue.serverTimestamp() });
      tx.set(userRef(uid).collection("notifications").doc(), { type: "christmas-gift", title: `Christmas gift: +${peso(pick.amount)}`, body: "Added to your wallet. Merry Christmas!", amount: pick.amount, at: now, read: false });
    }
    return { ok: true, gift: { id: giftRef.id, ...gift }, labels: Array.from(new Set(pool.map(giftLabel))), player: p };
  });
});

/** PH mobile number → 09XXXXXXXXX, or "" when it isn't one. */
function phMobile(v: unknown): string {
  const d = String(v ?? "").replace(/[^\d+]/g, "");
  const m = /^(?:\+?63|0)?(9\d{9})$/.exec(d);
  return m ? `0${m[1]}` : "";
}

/** Member: the mobile number for a load gift (can be corrected until it's sent). */
export const xmasSetLoadNumber = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const a = (request.data ?? {}) as { giftId?: unknown; mobile?: unknown };
  const giftId = typeof a.giftId === "string" ? a.giftId : "";
  const mobile = phMobile(a.mobile);
  if (!giftId) throw new HttpsError("invalid-argument", "Gift not found.");
  if (!mobile) throw new HttpsError("invalid-argument", "Enter a mobile number like 0917 123 4567.");
  const ref = db.collection("christmas_gifts").doc(giftId);
  await db.runTransaction(async (tx) => {
    const g = await tx.get(ref);
    if (!g.exists || g.data()?.uid !== uid || g.data()?.kind !== "load") throw new HttpsError("not-found", "Gift not found.");
    const status = g.data()?.status;
    if (status === "sent") throw new HttpsError("failed-precondition", "This load was already sent.");
    tx.update(ref, { mobile, status: "to_send", numberAt: Date.now() });
  });
  return { ok: true, mobile };
});

/* ───────────── admin ───────────── */
async function requireAdmin(auth: { uid: string } | undefined): Promise<{ uid: string; name: string }> {
  const uid = requireUid(auth);
  const s = await userRef(uid).get();
  if (!s.exists || s.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  return { uid, name: (s.data()?.profile?.name as string | undefined) || "Admin" };
}

/** Admin: save the gift pool (what Santa can give, how likely, how many). */
export const adminXmasSavePool = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const raw = (request.data as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(raw)) throw new HttpsError("invalid-argument", "No gifts sent.");
  if (raw.length > 12) throw new HttpsError("invalid-argument", "Up to 12 gifts.");
  const items: PoolItem[] = raw.map((x: Record<string, unknown>, i: number) => {
    const kind = x.kind as Kind;
    if (!KINDS.includes(kind)) throw new HttpsError("invalid-argument", `Gift ${i + 1}: choose a type.`);
    const amount = kind === "points" ? Math.floor(Number(x.amount)) : Math.round(Number(x.amount) * 100) / 100;
    const max = kind === "points" ? 1_000_000 : 100_000;
    if (!Number.isFinite(amount) || amount <= 0 || amount > max) throw new HttpsError("invalid-argument", `Gift ${i + 1}: enter an amount from 1 to ${max.toLocaleString("en-PH")}.`);
    const chance = Math.round(Number(x.chance) * 100) / 100;
    if (!Number.isFinite(chance) || chance <= 0 || chance > 100) throw new HttpsError("invalid-argument", `Gift ${i + 1}: chance must be above 0 and at most 100.`);
    const limit = x.limit === null || x.limit === undefined || x.limit === "" ? null : Math.floor(Number(x.limit));
    if (limit !== null && (!Number.isFinite(limit) || limit < 0 || limit > 1_000_000)) throw new HttpsError("invalid-argument", `Gift ${i + 1}: the limit must be a whole number, or empty for no limit.`);
    const id = typeof x.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(x.id) ? x.id : db.collection("_").doc().id;
    return { id, kind, amount, chance, limit, ...(x.paused === true ? { paused: true } : {}) };
  });
  if (items.length && !items.some((x) => !x.paused)) throw new HttpsError("invalid-argument", "Keep at least one gift in the draw.");
  const now = Date.now();
  const before = readPool((await poolRef.get()).data());
  await poolRef.set({ items, updatedAt: now, updatedBy: admin.uid });
  await db.collection("admin_audit").add({
    type: "xmas_pool_saved", title: "Christmas gift pool saved",
    subtitle: items.map((x) => `${giftLabel(x)} · ${x.chance}%${x.limit !== null ? ` · limit ${x.limit}` : ""}${x.paused ? " · paused" : ""}`).join("; ") || "empty",
    before: before.map((x) => ({ ...x })), after: items, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true, items };
});

/** Admin: the team sent a member's load; tell the member. */
export const adminXmasLoadSent = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { giftId?: unknown; ref?: unknown };
  const giftId = typeof a.giftId === "string" ? a.giftId : "";
  const refNo = typeof a.ref === "string" ? a.ref.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  if (!giftId) throw new HttpsError("invalid-argument", "Gift not found.");
  const ref: DocumentReference = db.collection("christmas_gifts").doc(giftId);
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const g = await tx.get(ref);
    const d = g.data();
    if (!g.exists || d?.kind !== "load") throw new HttpsError("not-found", "Gift not found.");
    if (d.status === "sent") throw new HttpsError("failed-precondition", "Already marked sent.");
    if (d.status !== "to_send" || !d.mobile) throw new HttpsError("failed-precondition", "The member hasn't given a mobile number yet.");
    tx.update(ref, { status: "sent", sentAt: now, sentBy: admin.uid, sentByName: admin.name, ...(refNo ? { sentRef: refNo } : {}) });
    tx.set(userRef(d.uid).collection("notifications").doc(), {
      type: "christmas-gift", title: `Your ${peso(d.amount)} load was sent`,
      body: `Sent to ${d.mobile}${refNo ? ` · Ref ${refNo}` : ""}. Merry Christmas!`, at: now, read: false,
    });
    tx.set(db.collection("admin_audit").doc(), {
      type: "xmas_load_sent", uid: d.uid, userName: d.name ?? "", giftId,
      title: `Christmas load ${peso(d.amount)} sent to ${d.name ?? "a member"}`, subtitle: `${d.mobile}${refNo ? ` · Ref ${refNo}` : ""}`,
      by: admin.uid, byName: admin.name, at: now,
    });
  });
  return { ok: true };
});

/* ───────────── Santa drops ─────────────
 * The admin sets exact daily snow times (e.g. 8:00 PM, Manila). At that minute
 * the tick below starts snow in the Community Room (christmas_live/drop, which
 * members read) and picks Santa's moment: a random snowMin–snowMax minutes later
 * (chosen only when the snow starts, so nobody knows it beforehand). Santa then
 * flies over and drops N gifts; the first N members to tap one get a random
 * letter (one gift per person per drop). Members never see the snow times.
 *   christmas_live/drop                  — the drop on screen (members read)
 *   christmas_admin/dropPlan             — today's snow times and what happened (admins read)
 *   christmas_drops/{id}                 — every drop and who caught what (admins read)
 *   christmas_drops/{id}/gifts/{i}       — who took gift i (first come, first served)
 *   christmas_drops/{id}/people/{uid}    — one gift per person per drop
 */
type Audience = "admins" | "everyone";
type Claim = { i: number; uid: string; name: string; letters: string[]; at: number };
type Live = { id: string; audience: Audience; snowAt: number; dropAt: number; endsAt: number; gifts: number; claims: Claim[]; windowId?: string; test?: boolean; by?: string; untilTaken?: boolean; moreToday?: boolean };
/** "Stay until all gifts are taken" still ends after this long, or when the next drop's snow starts. */
const UNTIL_TAKEN_MAX = 12 * 3_600_000;
/** The drop still has gifts on screen (or is still snowing). */
const dropOpen = (l: Live | undefined, now: number) => !!l && now < l.endsAt && (l.claims?.length ?? 0) < l.gifts;
/** Leftover gifts fly away: end the drop now (members' screens show "Santa flew away"). */
async function endDropNow(l: Live, now: number) {
  await liveRef.update({ endsAt: now });
  await dropRef(l.id).update({ endsAt: now, endedEarly: true }).catch(() => undefined);
}
/** One snow time today. `at` is when Santa came (set when the snow starts). */
type Slot = { time: string; status: "planned" | "live" | "skipped"; at: number; snowAt: number; dropId?: string; reason?: string };

const liveRef = db.doc("christmas_live/drop");
const planRef = db.doc("christmas_admin/dropPlan");
/** The exact snow times, admins only (settings/platform is read by every member, so they never go there). */
const scheduleRef = db.doc("christmas_admin/schedule");
async function loadTimes(cfg: Cfg): Promise<DropTime[]> {
  const snap = await scheduleRef.get();
  return snap.exists ? cleanTimes(snap.data()?.times) : cfg.drops.times; // older settings: their public windows
}
const dropRef = (id: string) => db.collection("christmas_drops").doc(id);
/** "YYYY-MM-DD" + "HH:MM" in Manila → timestamp. */
const manilaAt = (day: string, hm: string) => Date.parse(`${day}T${hm}:00Z`) - OFFSET;
/** "Rose Santos" → "Rose S." for the public list of who caught a gift. */
const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0] || "Member";
};

/** Who a drop is for today: admins (test mode, dates ignored), everyone (in season), or nobody. */
function dropAudience(cfg: Cfg, today: string): Audience | null {
  if (!cfg.letters || !cfg.drops.on || cfg.mode === "off") return null;
  if (cfg.mode === "admins") return "admins";
  return today >= cfg.startDate && today <= cfg.endDate ? "everyone" : null;
}

async function startDrop(d: { id: string; audience: Audience; snowAt: number; dropAt: number; gifts: number; catchSeconds: number; untilTaken: boolean; windowId?: string; test?: boolean; by?: string; moreToday?: boolean }) {
  const live: Live = {
    id: d.id, audience: d.audience, snowAt: d.snowAt, dropAt: d.dropAt, endsAt: d.dropAt + (d.untilTaken ? UNTIL_TAKEN_MAX : d.catchSeconds * 1000), gifts: d.gifts, claims: [],
    ...(d.windowId ? { windowId: d.windowId } : {}), ...(d.test ? { test: true } : {}), ...(d.by ? { by: d.by } : {}), ...(d.untilTaken ? { untilTaken: true } : {}),
    ...(d.moreToday ? { moreToday: true } : {}),
  };
  await liveRef.set(live);
  await dropRef(d.id).set({ ...live, day: manilaDate(d.dropAt), createdAt: Date.now() });
}

/** A snow time added after it had passed by more than this is skipped for today. */
const LATE_GRACE = 2 * 60_000;
/** The scheduler can fire a little before the minute; start the snow anyway. */
const EARLY_GRACE = 20_000;

/** Every minute: list today's snow times, start the snow at each one and pick Santa's moment. */
export const xmasDropTick = onSchedule({ schedule: "every 1 minutes", timeZone: "Asia/Manila" }, async () => {
  const cfg = await loadCfg();
  const now = Date.now();
  const today = manilaDate(now);
  const audience = dropAudience(cfg, today);
  if (!audience) return;
  const times = await loadTimes(cfg);
  if (times.length === 0) return;

  const snap = await planRef.get();
  const plan = snap.data() as { day?: string; slots?: Record<string, Slot> } | undefined;
  const slots: Record<string, Slot> = plan?.day === today ? { ...(plan.slots ?? {}) } : {};
  let changed = plan?.day !== today;
  const live = (await liveRef.get()).data() as Live | undefined;
  const busy = dropOpen(live, now);
  const { snowMin, snowMax, gifts, catchSeconds, untilTaken } = cfg.drops;

  for (const t of times) {
    let sl = slots[t.id];
    // list a snow time that is new today, or that the admin moved before it started
    if (!sl || (sl.status !== "live" && sl.time !== t.at)) {
      const snowAt = manilaAt(today, t.at);
      sl = snowAt < now - LATE_GRACE
        ? { time: t.at, status: "skipped", at: 0, snowAt, reason: "That time had already passed today" }
        : { time: t.at, status: "planned", at: 0, snowAt };
      slots[t.id] = sl;
      changed = true;
    }
    if (sl.status !== "planned" || now < sl.snowAt - EARLY_GRACE) continue;
    // a drop still waiting to be emptied ("until all taken") makes way: its leftover gifts fly away
    if (busy && live?.untilTaken && now >= live.dropAt) await endDropNow(live, now);
    if (!busy || (live?.untilTaken && now >= live.dropAt)) {
      const id = `${today}-${t.id}`;
      // Santa's moment is picked now, so nobody (admins included) knows it in advance
      const lead = (snowMin * 60 + randomInt((snowMax - snowMin) * 60 + 1)) * 1000;
      const dropAt = now + Math.max(60_000, lead);
      // members only learn whether Santa comes back today, never when
      const moreToday = times.some((x) => x.id !== t.id && manilaAt(today, x.at) > now && (slots[x.id]?.status ?? "planned") === "planned");
      await startDrop({ id, audience, snowAt: now, dropAt, gifts, catchSeconds, untilTaken, windowId: t.id, moreToday });
      slots[t.id] = { ...sl, status: "live", dropId: id, at: dropAt };
      changed = true;
      break; // one drop at a time
    }
  }
  if (changed) await planRef.set({ day: today, slots, updatedAt: now });
});

/** Member: tap gift `i` of the drop on screen. First come, first served; one per person per drop. */
export const xmasCatch = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const a = (request.data ?? {}) as { dropId?: unknown; i?: unknown };
  const dropId = typeof a.dropId === "string" ? a.dropId : "";
  const i = Math.floor(Number(a.i));
  const now = Date.now();
  const live = (await liveRef.get()).data() as Live | undefined;
  if (!live || live.id !== dropId) throw new HttpsError("failed-precondition", "This drop is over.");
  if (now < live.dropAt - 1500) throw new HttpsError("failed-precondition", "Santa isn't here yet.");
  if (now > live.endsAt + 3000) throw new HttpsError("deadline-exceeded", "Too late, Santa's gifts are gone.");
  if (!Number.isInteger(i) || i < 0 || i >= live.gifts) throw new HttpsError("invalid-argument", "Gift not found.");
  const cfg = await loadCfg();

  const res = await db.runTransaction(async (tx) => {
    const gRef = dropRef(dropId).collection("gifts").doc(String(i));
    const mRef = dropRef(dropId).collection("people").doc(uid);
    const [uSnap, pSnap, gSnap, mSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid)), tx.get(gRef), tx.get(mRef)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    if (live.audience === "admins" && u.isAdmin !== true) throw new HttpsError("permission-denied", "This drop is only for the team.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    // admins testing with an "admins only" drop don't need a plan of their own
    if (!hasActivePlan(u) && !(live.audience === "admins" && u.isAdmin === true)) throw new HttpsError("failed-precondition", "Santa's gifts are for members with an active plan.");
    if (mSnap.exists) throw new HttpsError("already-exists", "You already caught a gift from this drop. One per person.");
    if (gSnap.exists) throw new HttpsError("already-exists", "Someone grabbed that one first!", { taken: true });

    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    await nameOldSpares(tx, uid, p, pSnap.data());
    const n = randomInt(100) < cfg.drops.doubleChance ? 2 : 1;
    const letters = Array.from({ length: n }, drawLetter);
    const repeats = giveLetters(p, letters);
    const first = !pSnap.exists;
    p.lettersTotal += n;
    p.dropsCaught += 1;
    p.lastLetter = { letters, source: "drop", at: now };
    p.updatedAt = now;
    const name = shortName(p.name);
    tx.set(playerRef(uid), p);
    tx.create(gRef, { uid, name, at: now });
    tx.create(mRef, { i, at: now });
    logLetters(tx, uid, { at: now, source: "drop", letters, spares: repeats, note: live.test ? "Santa drop (test)" : "Santa drop" });
    tx.set(statsRef, { letters: FieldValue.increment(n), spares: FieldValue.increment(repeats), dropLetters: FieldValue.increment(n), dropCatches: FieldValue.increment(1), ...(first ? { players: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
    return { letters, repeats, name, player: p };
  });

  // shown to everyone in the room ("Rose S. · S"); the board itself is already saved above
  const claim: Claim = { i, uid, name: res.name, letters: res.letters, at: now };
  await Promise.all([
    liveRef.update({ claims: FieldValue.arrayUnion(claim) }).catch(() => undefined),
    dropRef(dropId).update({ claims: FieldValue.arrayUnion(claim) }).catch(() => undefined),
  ]);
  return { ok: true, letters: res.letters, repeats: res.repeats, player: res.player };
});

/** Admin: start a drop right now (test it with the team, or a surprise drop for everyone). */
/** Admin: save the exact daily snow times (admins only; members never read them). */
export const adminXmasSaveSchedule = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const raw = (request.data as { times?: unknown } | undefined)?.times;
  if (!Array.isArray(raw)) throw new HttpsError("invalid-argument", "No snow times sent.");
  if (raw.length > 8) throw new HttpsError("invalid-argument", "Up to 8 snow times a day.");
  const bad = (raw as Record<string, unknown>[]).findIndex((t) => !TIME_RE.test(String(t?.at ?? "")));
  if (bad >= 0) throw new HttpsError("invalid-argument", `Snow time ${bad + 1}: pick a time.`);
  const times = cleanTimes(raw);
  if (times.length !== raw.length) throw new HttpsError("invalid-argument", "Two snow times are the same. Make each one different.");
  const now = Date.now();
  const before = (await scheduleRef.get()).data()?.times ?? null;
  await scheduleRef.set({ times, updatedAt: now, updatedBy: admin.uid });
  await db.collection("admin_audit").add({
    type: "xmas_schedule_saved", title: "Santa drop snow times saved",
    subtitle: times.map((t) => t.at).join(", ") || "none", before, after: times, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true, times };
});

export const adminXmasDropNow = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { audience?: unknown; snowSeconds?: unknown };
  const audience: Audience = a.audience === "everyone" ? "everyone" : "admins";
  const snowSeconds = clampInt(a.snowSeconds, 5, 600, 20);
  const cfg = await loadCfg();
  if (!cfg.letters) throw new HttpsError("failed-precondition", "Turn the letter game on first (Letter game tab).");
  const now = Date.now();
  const live = (await liveRef.get()).data() as Live | undefined;
  if (dropOpen(live, now)) {
    // an "until all taken" drop whose gifts are already down makes way; anything else is still running
    if (live!.untilTaken && now >= live!.dropAt) await endDropNow(live!, now);
    else throw new HttpsError("failed-precondition", "A drop is already on screen. Wait until it ends.");
  }
  const id = `${manilaDate(now)}-now-${now.toString(36)}`;
  await startDrop({ id, audience, snowAt: now, dropAt: now + snowSeconds * 1000, gifts: cfg.drops.gifts, catchSeconds: cfg.drops.catchSeconds, untilTaken: cfg.drops.untilTaken, test: audience === "admins", by: admin.name });
  await db.collection("admin_audit").add({
    type: "xmas_drop_now", title: `Santa drop started now (${audience === "admins" ? "admins only" : "everyone"})`,
    subtitle: `${cfg.drops.gifts} gifts · snow ${snowSeconds}s before Santa`, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true, id };
});
