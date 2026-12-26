/**
 * New Year "Pop 2027" (Community Room).
 *
 * At each admin-set time (Manila) a round starts: a fireworks show plays to one
 * of the admin's 4 songs, then balloons carrying 2, 0 or 7 float up, a short
 * countdown runs, and members fire at them (a few fireworks each; the first
 * pop ends their round). Each balloon goes to the first member the server sees.
 * Digits fill a 2-0-2-7 board; repeats are spares (3 spares buy a missing
 * digit). The first 10 members to finish 2027 each pick a spot 1-10; the admin
 * types a personalized gift for each, and everything is revealed at midnight
 * on New Year's Eve.
 *
 *   settings/platform.newYear        — public settings (mode, dates, timing, songs)
 *   newyear_admin/schedule           — round times + balloons per time (admins only)
 *   newyear_admin/plan               — today's rounds and what happened (admins only)
 *   newyear_admin/stats              — running totals (admins only)
 *   newyear_admin/gifts              — gift lock (admins only)
 *   newyear_live/round               — the round on screen (members read)
 *   newyear_live/spots               — which spots are taken, short names (members read)
 *   newyear_live/reveal              — the reveal, written at midnight (members read)
 *   newyear_rounds/{id}              — every round (admins only)
 *     /balloons/{i}                  — who popped balloon i (first come, first served)
 *     /people/{uid}                  — fireworks used by each member this round
 *   newyear_players/{uid}            — the member's board (member reads own; server writes)
 *   newyear_winners/{spot}           — winner details + gift (admins only)
 *   newyear_music/{slot}             — beat map of each song (members read; admins write)
 */
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue } from "firebase-admin/firestore";
import { randomInt } from "crypto";
import { db } from "./init";

const OFFSET = 8 * 3_600_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const manilaDate = (ms: number) => new Date(ms + OFFSET).toISOString().slice(0, 10);
const manilaAt = (day: string, hm: string) => Date.parse(`${day}T${hm}:00Z`) - OFFSET;
const clampInt = (x: unknown, lo: number, hi: number, d: number) => { const n = Math.floor(Number(x)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export const DIGITS = ["2", "0", "7"] as const;
type Digit = (typeof DIGITS)[number];
const NEED: Record<Digit, number> = { "2": 2, "0": 1, "7": 1 };
const SPARE_COST = 3; // default; admins can set 2-5 (newYear.spareCost)
export const SPOTS = 10;
/** Balloons float up for this long before the countdown starts. */
export const RISE_MS = 4000;
/** A show with no song uploaded runs this long (fireworks to a built-in beat). */
export const DEFAULT_SHOW_MS = 20_000;
/** How long the result stays on screen after a round. */
const AFTER_MS = 60_000;

type Mode = "off" | "admins" | "everyone";
type Song = { slot: number; url: string; path: string; size: number; duration: number; start: number; end: number; shift: number; bpm: number; beats: number; updatedAt: number };
type Cfg = {
  mode: Mode; startDate: string; endDate: string; revealAt: number; who: "plan" | "all";
  shots: number; countdown: number; play: number; mix: Record<Digit, number>;
  show: boolean; songs: Song[]; spareCost: number;
};
const DEFAULT_REVEAL = Date.parse("2027-01-01T00:00:00+08:00");

export function cleanSongs(v: unknown): Song[] {
  const seen = new Set<number>();
  return (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    .map((s) => {
      const duration = Math.max(0, Number(s?.duration) || 0);
      const start = Math.max(0, Math.min(duration, Number(s?.start) || 0));
      const endRaw = Number(s?.end) || duration;
      return {
        slot: clampInt(s?.slot, 1, 4, 0), url: String(s?.url ?? ""), path: String(s?.path ?? ""), size: Number(s?.size) || 0,
        duration, start, end: Math.max(start, Math.min(duration, endRaw)), shift: Math.max(-2, Math.min(2, Number(s?.shift) || 0)),
        bpm: Number(s?.bpm) || 0, beats: Number(s?.beats) || 0, updatedAt: Number(s?.updatedAt) || 0,
      };
    })
    .filter((s) => s.slot >= 1 && /^https:\/\//.test(s.url) && s.end - s.start >= 10 && !seen.has(s.slot) && (seen.add(s.slot), true))
    .sort((a, b) => a.slot - b.slot);
}

function cleanCfg(v: Record<string, unknown> | undefined): Cfg {
  const s = (x: unknown, d: string) => (typeof x === "string" && DATE_RE.test(x) ? x : d);
  const mix = (v?.mix ?? {}) as Record<string, unknown>;
  const m = { "2": clampInt(mix["2"], 0, 100, 50), "0": clampInt(mix["0"], 0, 100, 35), "7": clampInt(mix["7"], 0, 100, 15) };
  if (m["2"] + m["0"] + m["7"] <= 0) { m["2"] = 50; m["0"] = 35; m["7"] = 15; }
  const revealAt = Number(v?.revealAt);
  return {
    mode: v?.mode === "admins" || v?.mode === "everyone" ? v.mode : "off",
    startDate: s(v?.startDate, "2026-12-28"), endDate: s(v?.endDate, "2026-12-31"),
    revealAt: Number.isFinite(revealAt) && revealAt > 0 ? revealAt : DEFAULT_REVEAL,
    who: v?.who === "all" ? "all" : "plan",
    shots: clampInt(v?.shots, 1, 5, 3), countdown: clampInt(v?.countdown, 5, 60, 15), play: clampInt(v?.play, 10, 120, 30),
    mix: m, show: v?.show !== false, songs: cleanSongs(v?.songs), spareCost: clampInt(v?.spareCost, 2, 5, SPARE_COST),
  };
}
async function loadCfg(): Promise<Cfg> {
  const snap = await db.doc("settings/platform").get();
  return cleanCfg(snap.data()?.newYear as Record<string, unknown> | undefined);
}

type Audience = "admins" | "everyone";
/** Who rounds are for right now: admins (test mode, dates ignored), everyone (between the dates), or nobody. */
function audienceFor(cfg: Cfg, now: number): Audience | null {
  if (cfg.mode === "off") return null;
  if (cfg.mode === "admins") return "admins";
  const today = manilaDate(now);
  return today >= cfg.startDate && today <= cfg.endDate && now < cfg.revealAt ? "everyone" : null;
}

const userRef = (uid: string) => db.collection("users").doc(uid);
const playerRef = (uid: string) => db.collection("newyear_players").doc(uid);
const roundRef = (id: string) => db.collection("newyear_rounds").doc(id);
const liveRef = db.doc("newyear_live/round");
const spotsRef = db.doc("newyear_live/spots");
const revealRef = db.doc("newyear_live/reveal");
const scheduleRef = db.doc("newyear_admin/schedule");
const planRef = db.doc("newyear_admin/plan");
const statsRef = db.doc("newyear_admin/stats");
const giftsRef = db.doc("newyear_admin/gifts");
const winnerRef = (spot: number) => db.collection("newyear_winners").doc(String(spot));

const nameOf = (u: Record<string, unknown>, uid: string) => {
  const p = (u.profile ?? {}) as { name?: string; email?: string };
  return p.name || p.email?.split("@")[0] || uid.slice(0, 6);
};
/** "Rose Santos" → "Rose S." for everything members see. */
const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0] || "Member";
};
const hasActivePlan = (u: Record<string, unknown>) =>
  Array.isArray(u.placements) && (u.placements as { capital?: unknown }[]).some((x) => Number(x?.capital) > 0);
function requireUid(auth: { uid: string } | undefined): string {
  if (!auth) throw new HttpsError("unauthenticated", "Sign in required.");
  return auth.uid;
}
async function requireAdmin(auth: { uid: string } | undefined): Promise<{ uid: string; name: string }> {
  const uid = requireUid(auth);
  const s = await userRef(uid).get();
  if (!s.exists || s.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  return { uid, name: (s.data()?.profile?.name as string | undefined) || "Admin" };
}

/* ───────────── boards ───────────── */
type Player = {
  uid: string; name: string;
  have: Record<Digit, number>; spares: number; spareBy: Record<Digit, number>;
  completedAt: number | null; spot: number | null;
  pops: number; rounds: number; shots: number; trades: number;
  last: { d: Digit; spare: boolean; at: number; roundId: string } | null;
  updatedAt: number;
};
const zero = (): Record<Digit, number> => ({ "2": 0, "0": 0, "7": 0 });
function readPlayer(uid: string, d: Record<string, unknown> | undefined, name: string): Player {
  const h = (d?.have ?? {}) as Record<string, unknown>;
  const sb = (d?.spareBy ?? {}) as Record<string, unknown>;
  const have = zero(), spareBy = zero();
  for (const k of DIGITS) { have[k] = Math.max(0, Math.min(NEED[k], Math.floor(Number(h[k]) || 0))); spareBy[k] = Math.max(0, Math.floor(Number(sb[k]) || 0)); }
  const spares = Math.max(0, Math.floor(Number(d?.spares) || 0));
  return {
    uid, name, have, spares, spareBy,
    completedAt: Number(d?.completedAt) || null, spot: Number(d?.spot) || null,
    pops: Number(d?.pops) || 0, rounds: Number(d?.rounds) || 0, shots: Number(d?.shots) || 0, trades: Number(d?.trades) || 0,
    last: (d?.last as Player["last"]) ?? null, updatedAt: Number(d?.updatedAt) || 0,
  };
}
const isComplete = (p: Player) => DIGITS.every((k) => p.have[k] >= NEED[k]);

/* ───────────── rounds ───────────── */
type Pop = { i: number; uid: string; name: string; d: Digit; at: number };
type Live = {
  id: string; audience: Audience; showAt: number; song: number | null; showMs: number;
  riseAt: number; goAt: number; endsAt: number; balloons: string; shots: number; pops: Pop[];
  test?: boolean; by?: string; timeId?: string;
};
const roundOpen = (l: Live | undefined, now: number) => !!l && now < l.endsAt + AFTER_MS;

function drawDigits(n: number, mix: Record<Digit, number>): string {
  const total = mix["2"] + mix["0"] + mix["7"];
  let out = "";
  for (let i = 0; i < n; i++) {
    let r = randomInt(1_000_000) / 1_000_000 * total;
    let d: Digit = "7";
    for (const k of DIGITS) { if ((r -= mix[k]) < 0) { d = k; break; } }
    out += d;
  }
  // every round has at least one of each digit when there are 3+ balloons
  if (n >= 3) for (const k of DIGITS) if (!out.includes(k)) { const at = randomInt(n); out = out.slice(0, at) + k + out.slice(at + 1); }
  return out;
}

async function startRound(o: { id: string; audience: Audience; balloons: number; cfg: Cfg; withShow: boolean; test?: boolean; by?: string; timeId?: string; now: number }) {
  const { cfg, now } = o;
  // songs play in order, one per round (admin test rounds keep their own count)
  const counter = o.test ? "testShows" : "showsStarted";
  let song: Song | null = null;
  if (o.withShow && cfg.show && cfg.songs.length) {
    const st = await statsRef.get();
    const n = Number(st.data()?.[counter]) || 0;
    song = cfg.songs[n % cfg.songs.length];
  }
  const showMs = !o.withShow || !cfg.show ? 0 : song ? Math.round((song.end - song.start) * 1000) : DEFAULT_SHOW_MS;
  const showAt = now;
  const riseAt = showAt + showMs;
  const goAt = riseAt + RISE_MS + cfg.countdown * 1000;
  const live: Live = {
    id: o.id, audience: o.audience, showAt, song: song ? song.slot : null, showMs, riseAt, goAt, endsAt: goAt + cfg.play * 1000,
    balloons: drawDigits(o.balloons, cfg.mix), shots: cfg.shots, pops: [],
    ...(o.test ? { test: true } : {}), ...(o.by ? { by: o.by } : {}), ...(o.timeId ? { timeId: o.timeId } : {}),
  };
  await liveRef.set(live);
  // admin test rounds are not recorded in Rounds (nor counted); their shots still use newyear_rounds/{id}/people + balloons
  if (!o.test) await roundRef(o.id).set({ ...live, day: manilaDate(now), createdAt: now });
  await statsRef.set({ ...(o.test ? {} : { rounds: FieldValue.increment(1) }), ...(showMs > 0 && song ? { [counter]: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
}

type TimeRow = { id: string; at: string; balloons: number };
export function cleanTimes(v: unknown): TimeRow[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    .map((t, i) => ({ id: typeof t?.id === "string" && /^[A-Za-z0-9_-]{1,30}$/.test(t.id) ? t.id : `t${i}`, at: String(t?.at ?? ""), balloons: clampInt(t?.balloons, 3, 60, 20) }))
    .filter((t) => TIME_RE.test(t.at) && !seen.has(t.at) && (seen.add(t.at), true))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 12);
}
type Slot = { time: string; status: "planned" | "live" | "skipped"; startAt: number; roundId?: string; reason?: string };
const LATE_GRACE = 2 * 60_000;
const EARLY_GRACE = 20_000;

/** Every minute: start each round at its time, and write the reveal at midnight. */
export const nyTick = onSchedule({ schedule: "every 1 minutes", timeZone: "Asia/Manila" }, async () => {
  const cfg = await loadCfg();
  if (cfg.mode === "off") return;
  const now = Date.now();

  // the reveal (everyone mode only; admins preview it on the admin page)
  if (cfg.mode === "everyone" && now >= cfg.revealAt) {
    const r = await revealRef.get();
    if (r.data()?.audience !== "everyone") await writeReveal(Date.now() + 8000, "everyone"); // flips start a few seconds after phones get it
    return;
  }

  const audience = audienceFor(cfg, now);
  if (!audience) return;
  const spots = await spotsRef.get();
  if (Object.keys((spots.data()?.taken ?? {}) as object).length >= SPOTS) return; // all spots taken: no more rounds
  const sched = await scheduleRef.get();
  const times = cleanTimes(sched.data()?.times);
  if (!times.length) return;

  const today = manilaDate(now);
  const snap = await planRef.get();
  const plan = snap.data() as { day?: string; slots?: Record<string, Slot> } | undefined;
  const slots: Record<string, Slot> = plan?.day === today ? { ...(plan.slots ?? {}) } : {};
  let changed = plan?.day !== today;
  const live = (await liveRef.get()).data() as Live | undefined;
  const busy = roundOpen(live, now) && now < (live?.endsAt ?? 0);

  for (const t of times) {
    let sl = slots[t.id];
    if (!sl || (sl.status !== "live" && sl.time !== t.at)) {
      const startAt = manilaAt(today, t.at);
      sl = startAt < now - LATE_GRACE
        ? { time: t.at, status: "skipped", startAt, reason: "That time had already passed today" }
        : { time: t.at, status: "planned", startAt };
      slots[t.id] = sl;
      changed = true;
    }
    if (sl.status !== "planned" || now < sl.startAt - EARLY_GRACE) continue;
    if (busy) { slots[t.id] = { ...sl, status: "skipped", reason: "Another round was still on screen" }; changed = true; continue; }
    const id = `${today}-${t.id}`;
    await startRound({ id, audience, balloons: t.balloons, cfg, withShow: true, timeId: t.id, now });
    slots[t.id] = { ...sl, status: "live", roundId: id };
    changed = true;
    break;
  }
  if (changed) await planRef.set({ day: today, slots, updatedAt: now });
});

/* ───────────── firing ───────────── */
/** Member: one firework. `i` is the balloon it hit on their screen, or -1 for a miss. The server decides who was first. */
export const nyShot = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const a = (request.data ?? {}) as { roundId?: unknown; i?: unknown };
  const roundId = typeof a.roundId === "string" ? a.roundId : "";
  const i = Math.floor(Number(a.i));
  const now = Date.now();
  const live = (await liveRef.get()).data() as Live | undefined;
  if (!live || live.id !== roundId) throw new HttpsError("failed-precondition", "This round is over.");
  if (now < live.goAt - 1000) throw new HttpsError("failed-precondition", "Wait for GO!");
  if (now > live.endsAt + 3000) throw new HttpsError("deadline-exceeded", "Time is up for this round.");
  if (!Number.isInteger(i) || i < -1 || i >= live.balloons.length) throw new HttpsError("invalid-argument", "Balloon not found.");
  const cfg = await loadCfg();

  const res = await db.runTransaction(async (tx) => {
    const mRef = roundRef(roundId).collection("people").doc(uid);
    const bRef = i >= 0 ? roundRef(roundId).collection("balloons").doc(String(i)) : null;
    const [uSnap, pSnap, mSnap, bSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid)), tx.get(mRef), bRef ? tx.get(bRef) : Promise.resolve(null)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    const isAdmin = u.isAdmin === true;
    if (live.audience === "admins" && !isAdmin) throw new HttpsError("permission-denied", "This round is only for the team.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    if (cfg.who === "plan" && !hasActivePlan(u) && !(live.audience === "admins" && isAdmin)) throw new HttpsError("failed-precondition", "Pop 2027 is for members with an active plan.");
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    if (p.completedAt) throw new HttpsError("failed-precondition", "You already finished 2027. Let the others have a turn!");
    const m = (mSnap.data() ?? {}) as { shots?: number; done?: boolean; lastAt?: number };
    const used = Number(m.shots) || 0;
    if (m.done) throw new HttpsError("failed-precondition", "Your round is done. See you next round!");
    if (used >= live.shots) throw new HttpsError("failed-precondition", "No fireworks left this round.");
    if (m.lastAt && now - m.lastAt < 200) throw new HttpsError("resource-exhausted", "One firework at a time.");

    const first = !pSnap.exists;
    const firstShot = used === 0;
    const left = live.shots - used - 1;
    p.shots += 1;
    if (firstShot) p.rounds += 1;
    const base = { shots: used + 1, lastAt: now, name: shortName(p.name), at: m.lastAt ? undefined : now };

    if (i < 0 || !bSnap || bSnap.exists) {
      // a miss, or someone popped that balloon first
      tx.set(mRef, { ...Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)), done: left <= 0 }, { merge: true });
      p.updatedAt = now;
      tx.set(playerRef(uid), p);
      tx.set(statsRef, { shots: FieldValue.increment(1), ...(first ? { players: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
      tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: i < 0 ? "miss" : "taken", roundId, shot: used + 1, of: live.shots });
      return { result: (i < 0 ? "miss" : "taken") as "miss" | "taken", left, player: p, name: "" };
    }

    const d = live.balloons[i] as Digit;
    const spare = p.have[d] >= NEED[d];
    if (spare) { p.spares += 1; p.spareBy[d] += 1; } else p.have[d] += 1;
    p.pops += 1;
    p.last = { d, spare, at: now, roundId };
    const done = isComplete(p);
    if (done) p.completedAt = now;
    p.updatedAt = now;
    const name = shortName(p.name);
    tx.create(bRef!, { uid, name, d, at: now });
    tx.set(mRef, { ...Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)), done: true, popped: i, d }, { merge: true });
    tx.set(playerRef(uid), p);
    tx.set(statsRef, {
      shots: FieldValue.increment(1), pops: FieldValue.increment(1), digits: { [d]: FieldValue.increment(1) },
      ...(spare ? { spares: FieldValue.increment(1) } : {}), ...(done ? { completed: FieldValue.increment(1) } : {}),
      ...(first ? { players: FieldValue.increment(1) } : {}), updatedAt: now,
    }, { merge: true });
    tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "pop", roundId, shot: used + 1, of: live.shots, d, spare, completed: done });
    return { result: "pop" as const, d, spare, completed: done, left, player: p, name };
  });

  if (res.result === "pop") {
    const pop: Pop = { i, uid, name: res.name, d: (res as { d: Digit }).d, at: now };
    await Promise.all([
      // only onto the same round (a new round could have started a moment ago)
      db.runTransaction(async (tx) => {
        const l = await tx.get(liveRef);
        if (l.data()?.id === roundId) tx.update(liveRef, { pops: FieldValue.arrayUnion(pop) });
      }).catch(() => undefined),
      roundRef(roundId).update({ pops: FieldValue.arrayUnion(pop) }).catch(() => undefined),
    ]);
  }
  return { ok: true, ...res };
});

/* ───────────── spares → missing digit ───────────── */
export const nyTrade = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const d = String((request.data as { digit?: unknown } | undefined)?.digit ?? "") as Digit;
  if (!DIGITS.includes(d)) throw new HttpsError("invalid-argument", "Choose 2, 0 or 7.");
  const cfg = await loadCfg();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const [uSnap, pSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid))]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    if (cfg.mode === "off" || (cfg.mode === "admins" && u.isAdmin !== true) || (cfg.mode === "everyone" && now >= cfg.revealAt)) throw new HttpsError("failed-precondition", "Pop 2027 is closed.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    if (p.completedAt) throw new HttpsError("failed-precondition", "You already finished 2027.");
    const cost = cfg.spareCost;
    if (p.spares < cost) throw new HttpsError("failed-precondition", `You need ${cost} spares to trade.`);
    if (p.have[d] >= NEED[d]) throw new HttpsError("failed-precondition", `You already have ${NEED[d] > 1 ? "both" : "the"} ${d}.`);
    // spend unnamed spares first, then the digit with the most spares (never the one being traded for, if avoidable)
    let unnamed = Math.max(0, p.spares - DIGITS.reduce((s, k) => s + p.spareBy[k], 0));
    for (let k = 0; k < cost; k++) {
      if (unnamed > 0) { unnamed -= 1; continue; }
      const pile = [...DIGITS].filter((x) => p.spareBy[x] > 0).sort((x, y) => (x === d ? 1 : 0) - (y === d ? 1 : 0) || p.spareBy[y] - p.spareBy[x])[0];
      if (pile) p.spareBy[pile] -= 1;
    }
    p.spares -= cost;
    p.have[d] += 1;
    p.trades += 1;
    const done = isComplete(p);
    if (done) p.completedAt = now;
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    tx.set(statsRef, { trades: FieldValue.increment(1), ...(done ? { completed: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
    tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "trade", d, cost, completed: done });
    return { ok: true, completed: done, player: p };
  });
});

/* ───────────── the 10 spots ───────────── */
/** Member: pick a lucky spot (1-10) after finishing 2027. First come, first served. */
export const nyPickSpot = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const spot = Math.floor(Number((request.data as { spot?: unknown } | undefined)?.spot));
  if (!Number.isInteger(spot) || spot < 1 || spot > SPOTS) throw new HttpsError("invalid-argument", "Choose a spot from 1 to 10.");
  const cfg = await loadCfg();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const [uSnap, pSnap, sSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid)), tx.get(spotsRef)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    if (cfg.mode === "off" || (cfg.mode === "everyone" && now >= cfg.revealAt)) throw new HttpsError("failed-precondition", "Spot picking has closed.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    if (!p.completedAt) throw new HttpsError("failed-precondition", "Finish 2027 first.");
    if (p.spot) throw new HttpsError("already-exists", `Spot ${p.spot} is already yours.`);
    const taken = ((sSnap.data()?.taken ?? {}) as Record<string, { name: string; at: number }>);
    if (Object.keys(taken).length >= SPOTS) throw new HttpsError("resource-exhausted", "All 10 spots are taken. Thank you for playing!");
    if (taken[String(spot)]) throw new HttpsError("already-exists", "Someone picked that spot first! Choose another one.", { taken: true });
    const name = shortName(p.name);
    tx.set(spotsRef, { taken: { [String(spot)]: { name, at: now } }, updatedAt: now }, { merge: true });
    p.spot = spot;
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    const prof = (u.profile ?? {}) as { email?: string };
    tx.set(winnerRef(spot), { spot, uid, name: p.name, short: name, email: prof.email ?? "", completedAt: p.completedAt, pickedAt: now, gift: "", test: cfg.mode === "admins" });
    tx.set(statsRef, { spots: FieldValue.increment(1), updatedAt: now }, { merge: true });
    tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "spot", spot });
    tx.set(userRef(uid).collection("notifications").doc(), { type: "newyear", title: `Spot ${spot} is yours!`, body: "Your personalized mystery gift will be revealed on New Year's Eve at midnight.", at: now, read: false });
    return { ok: true, spot, player: p };
  });
});

/* ───────────── reveal ───────────── */
async function writeReveal(at: number, audience: Audience) {
  const snap = await db.collection("newyear_winners").get();
  const rows = snap.docs.map((d) => d.data() as { spot: number; uid: string; short?: string; name?: string; gift?: string })
    .filter((w) => w.spot >= 1 && w.spot <= SPOTS)
    .sort((a, b) => a.spot - b.spot);
  const spots = rows.map((w) => ({ spot: w.spot, name: w.short || shortName(w.name || ""), gift: (w.gift || "").trim() || "A special New Year gift" }));
  await revealRef.set({ at, audience, spots, createdAt: Date.now() });
  if (audience === "everyone") {
    const batch = db.batch();
    for (const w of rows) {
      const gift = (w.gift || "").trim() || "A special New Year gift";
      batch.set(userRef(w.uid).collection("notifications").doc(), { type: "newyear", title: `Your mystery gift: ${gift}`, body: `Spot ${w.spot} · Happy New Year from Investure Capital!`, at, read: false });
    }
    await batch.commit();
  }
}

/* ───────────── admin ───────────── */
export const adminNySaveSchedule = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const raw = (request.data as { times?: unknown } | undefined)?.times;
  if (!Array.isArray(raw)) throw new HttpsError("invalid-argument", "No round times sent.");
  if (raw.length > 12) throw new HttpsError("invalid-argument", "Up to 12 round times a day.");
  const bad = (raw as Record<string, unknown>[]).findIndex((t) => !TIME_RE.test(String(t?.at ?? "")));
  if (bad >= 0) throw new HttpsError("invalid-argument", `Round ${bad + 1}: pick a time.`);
  const times = cleanTimes(raw);
  if (times.length !== raw.length) throw new HttpsError("invalid-argument", "Two round times are the same. Make each one different.");
  const now = Date.now();
  const before = (await scheduleRef.get()).data()?.times ?? null;
  await scheduleRef.set({ times, updatedAt: now, updatedBy: admin.uid });
  await db.collection("admin_audit").add({
    type: "ny_schedule_saved", title: "Pop 2027 round times saved",
    subtitle: times.map((t) => `${t.at} · ${t.balloons} balloons`).join(", ") || "none", before, after: times, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true, times };
});

/** Admin: start a round right now (test it with the team, or a surprise round for everyone). */
export const adminNyStartNow = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { audience?: unknown; balloons?: unknown; withShow?: unknown };
  const audience: Audience = a.audience === "everyone" ? "everyone" : "admins";
  const balloons = clampInt(a.balloons, 3, 60, 18);
  const cfg = await loadCfg();
  if (cfg.mode === "off") throw new HttpsError("failed-precondition", "Turn Pop 2027 on first (Admins only or Everyone).");
  if (audience === "everyone" && cfg.mode !== "everyone") throw new HttpsError("failed-precondition", "Set the status to Everyone first, or start the round for admins only.");
  const now = Date.now();
  const live = (await liveRef.get()).data() as Live | undefined;
  if (live && now < live.endsAt) throw new HttpsError("failed-precondition", "A round is already on screen. End it first or wait until it finishes.");
  const id = `${manilaDate(now)}-now-${now.toString(36)}`;
  await startRound({ id, audience, balloons, cfg, withShow: a.withShow !== false, test: audience === "admins", by: admin.name, now });
  await db.collection("admin_audit").add({
    type: "ny_round_now", title: `Pop 2027 round started now (${audience === "admins" ? "admins only" : "everyone"})`,
    subtitle: `${balloons} balloons · ${a.withShow === false ? "no show" : "with the fireworks show"}`, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true, id };
});

/** Admin: end the round on screen now. */
export const adminNyEndRound = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const now = Date.now();
  const live = (await liveRef.get()).data() as Live | undefined;
  if (!live || now >= live.endsAt) return { ok: true };
  await liveRef.update({ endsAt: now, ...(now < live.goAt ? { goAt: now, riseAt: Math.min(live.riseAt, now) } : {}) });
  await roundRef(live.id).update({ endsAt: now, endedEarly: true }).catch(() => undefined);
  await db.collection("admin_audit").add({ type: "ny_round_ended", title: "Pop 2027 round ended early", subtitle: live.id, by: admin.uid, byName: admin.name, at: now });
  return { ok: true };
});

/** Admin: type a winner's personalized gift (until the gifts are locked). */
export const adminNySetGift = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { spot?: unknown; gift?: unknown };
  const spot = Math.floor(Number(a.spot));
  const gift = typeof a.gift === "string" ? a.gift.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  if (!Number.isInteger(spot) || spot < 1 || spot > SPOTS) throw new HttpsError("invalid-argument", "Spot not found.");
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const [g, w] = await Promise.all([tx.get(giftsRef), tx.get(winnerRef(spot))]);
    if (g.data()?.locked === true) throw new HttpsError("failed-precondition", "Gifts are locked. Unlock them first to change one.");
    if (!w.exists) throw new HttpsError("not-found", "Nobody has that spot yet.");
    const before = String(w.data()?.gift ?? "");
    tx.update(winnerRef(spot), { gift, giftAt: now, giftBy: admin.name });
    tx.set(db.collection("admin_audit").doc(), {
      type: "ny_gift_set", uid: w.data()?.uid, userName: w.data()?.name ?? "", title: `Pop 2027 gift for spot ${spot} (${w.data()?.name ?? "winner"})`,
      subtitle: gift || "cleared", before, after: gift, by: admin.uid, byName: admin.name, at: now,
    });
  });
  return { ok: true };
});

export const adminNyLockGifts = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const locked = (request.data as { locked?: unknown } | undefined)?.locked === true;
  const now = Date.now();
  await giftsRef.set({ locked, updatedAt: now, by: admin.name }, { merge: true });
  await db.collection("admin_audit").add({ type: locked ? "ny_gifts_locked" : "ny_gifts_unlocked", title: `Pop 2027 gifts ${locked ? "locked" : "unlocked"}`, subtitle: "", by: admin.uid, byName: admin.name, at: now });
  return { ok: true, locked };
});

/**
 * Admin: clear the test data before the event goes live — every board, spot,
 * winner, round and the reveal. Refused once the status is Everyone, so real
 * players' boards can never be wiped from here.
 */
export const adminNyClearTest = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const cfg = await loadCfg();
  if (cfg.mode === "everyone") throw new HttpsError("failed-precondition", "Pop 2027 is live for everyone, so the boards can't be cleared.");
  let n = 0;
  for (const col of ["newyear_players", "newyear_winners", "newyear_rounds"]) {
    const refs = await db.collection(col).listDocuments();
    for (const r of refs) { await db.recursiveDelete(r); n += 1; }
  }
  await Promise.all([spotsRef.delete(), revealRef.delete(), liveRef.delete(), statsRef.delete(), planRef.delete(), giftsRef.delete()]);
  await db.collection("admin_audit").add({ type: "ny_test_cleared", title: "Pop 2027 test data cleared", subtitle: `${n} records`, by: admin.uid, byName: admin.name, at: Date.now() });
  return { ok: true, cleared: n };
});

/** Admin: play the reveal for admins now (test), using the gifts typed so far. */
export const adminNyRevealTest = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const cfg = await loadCfg();
  if (cfg.mode === "everyone") throw new HttpsError("failed-precondition", "Pop 2027 is live for everyone; the real reveal plays at midnight.");
  const now = Date.now();
  await writeReveal(now + 3000, "admins");
  await db.collection("admin_audit").add({ type: "ny_reveal_test", title: "Pop 2027 reveal played for admins (test)", subtitle: "", by: admin.uid, byName: admin.name, at: now });
  return { ok: true };
});
