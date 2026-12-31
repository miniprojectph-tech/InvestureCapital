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
 *
 * Last-chance rush (see the "rush" section below): fixed 60-second rounds with
 * a steady stream of balloons and 20 fireworks each, repeated until every spot
 * is filled; finishing 2027 in the rush gives a random open spot at once.
 *   newyear_live/rush                — the real rush (members read)
 *   newyear_live/rush_test           — an admins-only practice run (members read; harmless)
 *   newyear_live/rush_test_spots     — practice spots (a copy of the real ones at the start)
 *   newyear_rush_test/{uid}          — practice boards (admins only)
 *   newyear_rush_pops/{roundId}      — pops of a rush round (members read)
 */
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue } from "firebase-admin/firestore";
import { randomInt } from "crypto";
import { db } from "./init";

const OFFSET = 8 * 3_600_000;
/** Mystery gifts given as wallet credit are added at 12:01 AM on Jan 1, 2027 (Manila). */
const GIFT_CREDIT_AT = Date.parse("2027-01-01T00:01:00+08:00");
const MAX_GIFT_CREDIT = 100_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const pesoText = (n: number) => `₱${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
/** "Dec 31 at 10 PM" (Manila) — for member notices about the reveal. */
function revealWhen(at: number) {
  const d = new Date(at + OFFSET);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${mon} ${d.getUTCDate()} at ${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
type WinnerDoc = { spot: number; uid: string; short?: string; name?: string; gift?: string; credit?: number; creditedAt?: number; test?: boolean };
const giftCredit = (w: WinnerDoc) => { const c = round2(Number(w.credit) || 0); return c > 0 ? c : 0; };
const giftLabel = (w: WinnerDoc) => giftCredit(w) ? `${pesoText(giftCredit(w))} wallet credit` : (w.gift || "").trim() || "A special New Year gift";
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
  /** A last-chance rush round: `slots` balloons on screen at once; balloon i shows after balloon i-slots is popped. */
  rush?: boolean; rid?: string; rk?: number; slots?: number;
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

/** Every minute: start each round at its time, write the reveal at midnight, and run the rush's rounds for the next minute. */
export const nyTick = onSchedule({ schedule: "every 1 minutes", timeZone: "Asia/Manila", timeoutSeconds: 120 }, async () => {
  const t0 = Date.now();
  await scheduledTick();
  // until the next tick starts (a little overlap is fine: each round is written once)
  await driveRush(t0 + 61_000);
});

async function scheduledTick() {
  const cfg = await loadCfg();
  if (cfg.mode === "off") return;
  const now = Date.now();

  // the wallet-credit gifts, once, from 12:01 AM on Jan 1 (only after the real reveal told the winners)
  if (cfg.mode === "everyone" && now >= GIFT_CREDIT_AT && now >= cfg.revealAt) await creditGifts();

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
  let busy = roundOpen(live, now) && now < (live?.endsAt ?? 0);
  // the real rush takes over from a few minutes before it starts (a show could still be on screen at its start)
  const rush = (await rushRef.get()).data() as Rush | undefined;
  const rushSoon = rush?.status === "on" && rush.audience === "everyone" && now >= rush.startAt - 6 * 60_000;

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
    if (rushSoon) { slots[t.id] = { ...sl, status: "skipped", reason: "The last-chance rush was on" }; changed = true; continue; }
    // a regular round comes first: an admins-only practice rush still running ends here
    if (await endPractice("round", now)) busy = false;
    if (busy) { slots[t.id] = { ...sl, status: "skipped", reason: "Another round was still on screen" }; changed = true; continue; }
    const id = `${today}-${t.id}`;
    await startRound({ id, audience, balloons: t.balloons, cfg, withShow: true, timeId: t.id, now });
    slots[t.id] = { ...sl, status: "live", roundId: id };
    changed = true;
    break;
  }
  if (changed) await planRef.set({ day: today, slots, updatedAt: now });
}

/* ───────────── firing ───────────── */
/**
 * Member: one firework. `i` is the balloon it hit on their screen, or -1 for a miss. The server decides who was first.
 * In a rush round a pop doesn't end the member's round (20 fireworks), and finishing 2027 gives a random open spot at once.
 * A practice rush (admins only) uses practice boards and practice spots, and writes no stats, logs or winners.
 */
export const nyShot = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const a = (request.data ?? {}) as { roundId?: unknown; i?: unknown };
  const roundId = typeof a.roundId === "string" ? a.roundId : "";
  const i = Math.floor(Number(a.i));
  const now = Date.now();
  // read together: every step here is a round trip to the database
  const [liveSnap, cfg] = await Promise.all([liveRef.get(), loadCfg()]);
  const live = liveSnap.data() as Live | undefined;
  if (!live || live.id !== roundId) throw new HttpsError("failed-precondition", "This round is over.");
  if (now < live.goAt - 1000) throw new HttpsError("failed-precondition", "Wait for GO!");
  if (now > live.endsAt + 3000) throw new HttpsError("deadline-exceeded", "Time is up for this round.");
  if (!Number.isInteger(i) || i < -1 || i >= live.balloons.length) throw new HttpsError("invalid-argument", "Balloon not found.");
  const rush = live.rush === true;
  const practice = rush && live.test === true;
  const slots = live.slots || RUSH_SLOTS;

  const res = await db.runTransaction(async (tx) => {
    const pRef = practice ? practiceRef(uid) : playerRef(uid);
    const sRef = practice ? practiceSpotsRef : spotsRef;
    const mRef = roundRef(roundId).collection("people").doc(uid);
    const bRef = i >= 0 ? roundRef(roundId).collection("balloons").doc(String(i)) : null;
    // a rush balloon is on screen only once the one before it in its place was popped
    const prevRef = rush && i >= slots ? roundRef(roundId).collection("balloons").doc(String(i - slots)) : null;
    const [uSnap, pSnap, mSnap, bSnap, prevSnap, sSnap] = await Promise.all([
      tx.get(userRef(uid)), tx.get(pRef), tx.get(mRef), bRef ? tx.get(bRef) : Promise.resolve(null),
      prevRef ? tx.get(prevRef) : Promise.resolve(null), rush ? tx.get(sRef) : Promise.resolve(null),
    ]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    const isAdmin = u.isAdmin === true;
    if (live.audience === "admins" && !isAdmin) throw new HttpsError("permission-denied", "This round is only for the team.");
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    if (cfg.who === "plan" && !hasActivePlan(u) && !(live.audience === "admins" && isAdmin)) throw new HttpsError("failed-precondition", "Pop 2027 is for members with an active plan.");
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    if (p.completedAt) throw new HttpsError("failed-precondition", rush ? (p.spot ? "You already have a spot, so you're watching this rush." : "You already finished 2027. Pick your lucky spot from your board.") : "You already finished 2027. Let the others have a turn!");
    const m = (mSnap.data() ?? {}) as { shots?: number; done?: boolean; lastAt?: number };
    const used = Number(m.shots) || 0;
    if (m.done) throw new HttpsError("failed-precondition", rush ? "No fireworks left this round." : "Your round is done. See you next round!");
    if (used >= live.shots) throw new HttpsError("failed-precondition", "No fireworks left this round.");
    if (m.lastAt && now - m.lastAt < 200) throw new HttpsError("resource-exhausted", "One firework at a time.");

    const first = !pSnap.exists;
    const firstShot = used === 0;
    const left = live.shots - used - 1;
    p.shots += 1;
    if (firstShot) p.rounds += 1;
    const base = { shots: used + 1, lastAt: now, name: shortName(p.name), at: m.lastAt ? undefined : now };
    const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

    if (i < 0 || !bSnap || bSnap.exists || (prevRef && !prevSnap?.exists)) {
      // a miss, or someone popped that balloon first
      tx.set(mRef, { ...clean(base), done: left <= 0 }, { merge: true });
      p.updatedAt = now;
      tx.set(pRef, p);
      if (!practice) {
        tx.set(statsRef, { shots: FieldValue.increment(1), ...(first ? { players: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
        tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: i < 0 ? "miss" : "taken", roundId, shot: used + 1, of: live.shots });
      }
      return { result: (i < 0 ? "miss" : "taken") as "miss" | "taken", left, player: p, name: "", spot: null as number | null, full: false };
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
    // the rush: a random open spot right away
    const got = done && rush ? giveRandomSpot(tx, { uid, u, p, spotsData: sSnap?.data(), sRef, practice, now, revealAt: cfg.revealAt }) : { spot: null, full: false };
    tx.create(bRef!, { uid, name, d, at: now });
    tx.set(mRef, { ...clean(base), done: rush ? left <= 0 : true, popped: i, d }, { merge: true });
    if (rush) {
      // many pops a second in a rush: added in the same commit as an array union on the round's pops doc (written, never read here, so nothing to fight over)
      const pop: Pop = { i, uid, name, d, at: now };
      tx.set(db.collection("newyear_rush_pops").doc(roundId), { pops: FieldValue.arrayUnion(pop) }, { merge: true });
      if (!practice) tx.set(roundRef(roundId), { pops: FieldValue.arrayUnion(pop) }, { merge: true });
    }
    tx.set(pRef, p);
    if (!practice) {
      tx.set(statsRef, {
        shots: FieldValue.increment(1), pops: FieldValue.increment(1), digits: { [d]: FieldValue.increment(1) },
        ...(spare ? { spares: FieldValue.increment(1) } : {}), ...(done ? { completed: FieldValue.increment(1) } : {}),
        ...(first ? { players: FieldValue.increment(1) } : {}), ...(got.spot ? { spots: FieldValue.increment(1) } : {}), updatedAt: now,
      }, { merge: true });
      tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "pop", roundId, shot: used + 1, of: live.shots, d, spare, completed: done });
    }
    return { result: "pop" as const, d, spare, completed: done, left, player: p, name, spot: got.spot, full: got.full };
  });

  if (res.result === "pop") {
    const pop: Pop = { i, uid, name: res.name, d: (res as { d: Digit }).d, at: now };
    if (rush) {
      if (res.full) await finishRush(practice ? rushTestRef : rushRef, roundId, now);
    } else {
      await Promise.all([
        // only onto the same round (a new round could have started a moment ago)
        db.runTransaction(async (tx) => {
          const l = await tx.get(liveRef);
          if (l.data()?.id === roundId) tx.update(liveRef, { pops: FieldValue.arrayUnion(pop) });
        }).catch(() => undefined),
        roundRef(roundId).update({ pops: FieldValue.arrayUnion(pop) }).catch(() => undefined),
      ]);
    }
  }
  const { full: _full, ...out } = res;
  void _full;
  return { ok: true, ...out };
});

/* ───────────── spares → missing digit ───────────── */
/** Member: trade spares for a missing digit. During a running rush, finishing this way also gives a random open spot. */
export const nyTrade = onCall(async (request) => {
  const uid = requireUid(request.auth);
  const a = (request.data ?? {}) as { digit?: unknown; practice?: unknown };
  const d = String(a.digit ?? "") as Digit;
  const practice = a.practice === true;
  if (!DIGITS.includes(d)) throw new HttpsError("invalid-argument", "Choose 2, 0 or 7.");
  const cfg = await loadCfg();
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const pRef = practice ? practiceRef(uid) : playerRef(uid);
    const sRef = practice ? practiceSpotsRef : spotsRef;
    const [uSnap, pSnap, rSnap, sSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(pRef), tx.get(practice ? rushTestRef : rushRef), tx.get(sRef)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    const rush = rSnap.data() as Rush | undefined;
    const rushOn = !!rush && rush.status === "on" && now >= rush.startAt;
    if (practice) {
      if (u.isAdmin !== true || !rushOn) throw new HttpsError("failed-precondition", "The practice rush isn't running.");
    } else if (cfg.mode === "off" || (cfg.mode === "admins" && u.isAdmin !== true) || (cfg.mode === "everyone" && now >= cfg.revealAt)) throw new HttpsError("failed-precondition", "Pop 2027 is closed.");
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
    const realRush = !practice && rushOn && rush!.audience === "everyone" && cfg.mode === "everyone";
    const got = done && (practice || realRush) ? giveRandomSpot(tx, { uid, u, p, spotsData: sSnap.data(), sRef, practice, now, revealAt: cfg.revealAt }) : { spot: null, full: false };
    tx.set(pRef, p);
    if (!practice) {
      tx.set(statsRef, { trades: FieldValue.increment(1), ...(done ? { completed: FieldValue.increment(1) } : {}), ...(got.spot ? { spots: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
      tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "trade", d, cost, completed: done });
    }
    return { ok: true, completed: done, player: p, spot: got.spot, full: got.full };
  }).then(async (r) => {
    if (r.full) await finishRush(practice ? rushTestRef : rushRef, null, Date.now());
    const { full: _full, ...out } = r;
    void _full;
    return out;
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
    tx.set(userRef(uid).collection("notifications").doc(), { type: "newyear", title: `Spot ${spot} is yours!`, body: `Your personalized mystery gift will be revealed on ${revealWhen(cfg.revealAt)}.`, at: now, read: false });
    return { ok: true, spot, player: p };
  });
});

/* ───────────── last-chance rush ───────────── */
/**
 * Fills the spots that are left. Each round: balloons rise (4 s), GO, a fixed
 * play time (default 60 s) with RUSH_SLOTS balloons on screen and a new one
 * floating up wherever one is popped, then a short break, and again — until
 * every spot is filled (or the reveal is near, or an admin ends it). Members
 * get `shots` fireworks per round, popping doesn't end their round, and
 * finishing 2027 gives them a random open spot at once. Members with a spot
 * only watch. Round k's times come from round 0's rise time, so the minute
 * tick (driveRush) can write each round at the start of the break before it.
 */
type RushStatus = "off" | "on" | "filled" | "ended";
type Rush = {
  rid: string; status: RushStatus; audience: Audience;
  startAt: number; roundMs: number; breakMs: number; shots: number; showFirst: boolean;
  /** Last round written (-1 = none yet) and round 0's rise time (null until it's written). */
  k: number; riseAt0: number | null;
  filledAt?: number | null; endedAt?: number | null; endReason?: string | null; by?: string; updatedAt: number;
};
const RUSH_SLOTS = 12; // places on screen, fanned around the cannon so each one has a clear line
const RUSH_BALLOONS = 600;
const TEST_MAX_MS = 15 * 60_000;
const rushRef = db.doc("newyear_live/rush");
const rushTestRef = db.doc("newyear_live/rush_test");
const practiceSpotsRef = db.doc("newyear_live/rush_test_spots");
const practiceRef = (uid: string) => db.collection("newyear_rush_test").doc(uid);
type DocRef = FirebaseFirestore.DocumentReference;
const cycleOf = (r: Rush) => RISE_MS + r.roundMs + r.breakMs;
const rushRoundId = (r: Rush, k: number) => `${r.audience === "admins" ? "rushtest" : "rush"}-${r.rid}-${k + 1}`;

/** In a transaction: a random open spot for a member who just finished 2027 in the rush. */
function giveRandomSpot(
  tx: FirebaseFirestore.Transaction,
  o: { uid: string; u: Record<string, unknown>; p: Player; spotsData: FirebaseFirestore.DocumentData | undefined; sRef: DocRef; practice: boolean; now: number; revealAt: number },
): { spot: number | null; full: boolean } {
  const taken = (o.spotsData?.taken ?? {}) as Record<string, unknown>;
  const open = Array.from({ length: SPOTS }, (_, k) => k + 1).filter((n) => !taken[String(n)]);
  if (!open.length) return { spot: null, full: true };
  const spot = open[randomInt(open.length)];
  const short = shortName(o.p.name);
  tx.set(o.sRef, { taken: { [String(spot)]: { name: short, at: o.now, rush: true } }, updatedAt: o.now }, { merge: true });
  o.p.spot = spot;
  if (!o.practice) {
    const prof = (o.u.profile ?? {}) as { email?: string };
    tx.set(winnerRef(spot), { spot, uid: o.uid, name: o.p.name, short, email: prof.email ?? "", completedAt: o.p.completedAt, pickedAt: o.now, gift: "", test: false, rush: true });
    tx.set(playerRef(o.uid).collection("log").doc(), { at: o.now, kind: "spot", spot, rush: true });
    tx.set(userRef(o.uid).collection("notifications").doc(), { type: "newyear", title: `Spot ${spot} is yours!`, body: `Picked for you at random in the last-chance rush. Your personalized mystery gift will be revealed on ${revealWhen(o.revealAt)}.`, at: o.now, read: false });
  }
  return { spot, full: open.length === 1 };
}

/** The last spot was just filled: the rush is over and the round on screen ends now. */
async function finishRush(ref: DocRef, roundId: string | null, now: number) {
  let rid = "";
  await db.runTransaction(async (tx) => {
    const [r, l] = await Promise.all([tx.get(ref), tx.get(liveRef)]);
    const rush = r.data() as Rush | undefined;
    if (!rush || rush.status !== "on") return;
    rid = rush.rid;
    tx.update(ref, { status: "filled", filledAt: now, updatedAt: now });
    const live = l.data() as Live | undefined;
    if (live?.rush && live.rid === rush.rid && now < live.endsAt) {
      tx.update(liveRef, { endsAt: now, ...(now < live.goAt ? { goAt: now, riseAt: Math.min(live.riseAt, now), showAt: Math.min(live.showAt, now) } : {}) });
    }
  });
  if (rid && ref === rushRef) {
    const id = roundId ?? ((await liveRef.get()).data() as Live | undefined)?.id ?? "";
    if (id.startsWith("rush-")) await roundRef(id).update({ endsAt: now }).catch(() => undefined);
  }
}

/** Writes rush round k (once). Ends the rush instead when the spots are full, the reveal is near, or a practice ran too long. */
async function writeRushRound(ref: DocRef, k: number, cfg: Cfg, now: number) {
  return db.runTransaction(async (tx) => {
    const rs = await tx.get(ref);
    const r = rs.data() as Rush | undefined;
    if (!r || r.status !== "on" || r.k >= k || (k > 0 && r.riseAt0 == null)) return null;
    const test = r.audience === "admins";
    const withShow = k === 0 && r.showFirst && cfg.show;
    const [sSnap, stSnap] = await Promise.all([tx.get(test ? practiceSpotsRef : spotsRef), withShow && cfg.songs.length ? tx.get(statsRef) : Promise.resolve(null)]);
    const end = (status: RushStatus, reason: string) => { tx.update(ref, { status, ...(status === "filled" ? { filledAt: now } : { endedAt: now, endReason: reason }), updatedAt: now }); return null; };
    if (Object.keys((sSnap.data()?.taken ?? {}) as object).length >= SPOTS) return end("filled", "");
    if (test && now > r.startAt + TEST_MAX_MS) return end("ended", "time");
    if (test) {
      const real = (await tx.get(rushRef)).data() as Rush | undefined;
      if (real?.status === "on" && real.audience === "everyone" && now >= real.startAt - 10 * 60_000) return end("ended", "real");
    }
    if (!test && k === 0) {
      // a regular round still on screen (the rush was turned on after it started): round 1 waits for it to finish
      const cur = (await tx.get(liveRef)).data() as Live | undefined;
      if (cur && !cur.rush && now < cur.endsAt + 3000) return null;
    }

    const counter = test ? "testShows" : "showsStarted";
    const song = withShow && cfg.songs.length ? cfg.songs[(Number(stSnap?.data()?.[counter]) || 0) % cfg.songs.length] : null;
    const showMs = !withShow ? 0 : song ? Math.round((song.end - song.start) * 1000) : DEFAULT_SHOW_MS;
    let showAt: number, riseAt: number;
    if (k === 0) { showAt = now >= r.startAt + 5000 ? now : r.startAt; riseAt = showAt + showMs; }
    else { riseAt = r.riseAt0! + k * cycleOf(r); showAt = riseAt; }
    const goAt = riseAt + RISE_MS;
    const endsAt = goAt + r.roundMs;
    if (!test && endsAt > cfg.revealAt - 60_000) return end("ended", "reveal");

    const id = rushRoundId(r, k);
    const live: Live = {
      id, audience: r.audience, showAt, song: song ? song.slot : null, showMs, riseAt, goAt, endsAt,
      balloons: drawDigits(RUSH_BALLOONS, cfg.mix), shots: r.shots, pops: [], rush: true, rid: r.rid, rk: k + 1, slots: RUSH_SLOTS,
      ...(test ? { test: true } : {}),
    };
    tx.set(liveRef, live);
    if (!test) tx.set(roundRef(id), { ...live, day: manilaDate(now), createdAt: now });
    if (!test || song) tx.set(statsRef, { ...(test ? {} : { rounds: FieldValue.increment(1) }), ...(song ? { [counter]: FieldValue.increment(1) } : {}), updatedAt: now }, { merge: true });
    tx.update(ref, { k, ...(k === 0 ? { riseAt0: riseAt } : {}), updatedAt: now });
    return live;
  });
}

/** Which rush round should be written next, and from when (round k is written when round k-1 ends, at the start of the break). */
function dueRound(r: Rush, now: number): { k: number; at: number } {
  if (r.k < 0 || r.riseAt0 == null) return { k: 0, at: r.startAt };
  const cyc = cycleOf(r);
  const writeAt = (k: number) => r.riseAt0! + k * cyc - r.breakMs;
  const kNow = Math.floor((now - r.riseAt0 + r.breakMs) / cyc);
  return kNow > r.k ? { k: kNow, at: writeAt(kNow) } : { k: r.k + 1, at: writeAt(r.k + 1) };
}

/** Runs the real and the practice rush until `deadline`: writes each round on time (the next minute's tick carries on). */
async function driveRush(deadline: number) {
  for (let n = 0; n < 60; n++) {
    const [a, b] = await Promise.all([rushRef.get(), rushTestRef.get()]);
    if (a.data()?.status !== "on" && b.data()?.status !== "on") return;
    const cfg = await loadCfg();
    let next = Infinity;
    for (const [ref, snap] of [[rushRef, a], [rushTestRef, b]] as const) {
      const r = snap.data() as Rush | undefined;
      if (!r || r.status !== "on") continue;
      if (r.audience === "everyone" && cfg.mode !== "everyone") continue;
      const due = dueRound(r, Date.now());
      if (due.at <= Date.now()) { await writeRushRound(ref, due.k, cfg, Date.now()); next = Math.min(next, Date.now() + 300); }
      else next = Math.min(next, due.at);
    }
    if (!Number.isFinite(next) || next > deadline) return;
    const wait = next - Date.now();
    if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
  }
}

function rushSettings(a: Record<string, unknown>, d?: Partial<Rush>) {
  return {
    roundMs: clampInt(a.roundSec ?? (d?.roundMs ?? 60_000) / 1000, 30, 180, 60) * 1000,
    breakMs: clampInt(a.breakSec ?? (d?.breakMs ?? 10_000) / 1000, 5, 60, 10) * 1000,
    shots: clampInt(a.shots ?? d?.shots, 5, 50, 20),
    showFirst: (a.showFirst ?? d?.showFirst) !== false,
  };
}

/** Admin: save the rush settings (start time, round length, break, fireworks, show first). */
export const adminNyRushSave = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as Record<string, unknown>;
  const startAt = Math.floor(Number(a.startAt));
  if (!Number.isFinite(startAt) || startAt <= 0) throw new HttpsError("invalid-argument", "Pick the start date and time.");
  const cfg = await loadCfg();
  if (startAt >= cfg.revealAt - 5 * 60_000) throw new HttpsError("invalid-argument", "The rush has to start at least 5 minutes before the reveal.");
  const now = Date.now();
  const cur = (await rushRef.get()).data() as Rush | undefined;
  if (cur?.status === "on" && now >= cur.startAt - 60_000) throw new HttpsError("failed-precondition", "The rush is running. End it first to change the settings.");
  const c = { startAt, ...rushSettings(a) };
  await rushRef.set({ ...(cur ? {} : { rid: "", status: "off", audience: "everyone", k: -1, riseAt0: null }), ...c, updatedAt: now, by: admin.name }, { merge: true });
  await db.collection("admin_audit").add({
    type: "ny_rush_saved", title: "Pop 2027 last-chance rush settings saved",
    subtitle: `Starts ${new Date(startAt + OFFSET).toISOString().slice(0, 16).replace("T", " ")} · ${c.roundMs / 1000} s rounds · ${c.breakMs / 1000} s break · ${c.shots} fireworks · ${c.showFirst ? "show first" : "no show"}`,
    before: cur ?? null, after: c, by: admin.uid, byName: admin.name, at: now,
  });
  return { ok: true };
});

/** Admin: turn the rush on for everyone (the countdown shows right away), or start an admins-only practice now. */
export const adminNyRushStart = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { test?: unknown; withShow?: unknown };
  const test = a.test === true;
  const cfg = await loadCfg();
  const now = Date.now();
  const rid = now.toString(36);
  const real = (await rushRef.get()).data() as Rush | undefined;
  if (!test) {
    if (cfg.mode !== "everyone") throw new HttpsError("failed-precondition", "Set Pop 2027 to Everyone first.");
    if (!real?.startAt) throw new HttpsError("failed-precondition", "Save the rush settings first.");
    if (real.status === "on") throw new HttpsError("failed-precondition", "The rush is already on.");
    if (now >= cfg.revealAt - 5 * 60_000) throw new HttpsError("failed-precondition", "It's too close to the reveal for a rush.");
    const taken = Object.keys(((await spotsRef.get()).data()?.taken ?? {}) as object).length;
    if (taken >= SPOTS) throw new HttpsError("failed-precondition", "All 10 spots are already taken.");
    const startAt = Math.max(real.startAt, now);
    // the real rush comes first: a practice still running ends now
    await endPractice("real", now);
    await rushRef.update({ rid, status: "on", audience: "everyone", startAt, k: -1, riseAt0: null, filledAt: null, endedAt: null, endReason: null, onAt: now, by: admin.name, updatedAt: now });
    await db.collection("admin_audit").add({ type: "ny_rush_on", title: "Pop 2027 last-chance rush turned on for everyone", subtitle: `Starts ${new Date(startAt + OFFSET).toISOString().slice(0, 16).replace("T", " ")} · ${SPOTS - taken} spots open`, by: admin.uid, byName: admin.name, at: now });
    if (startAt <= now + 1000) await writeRushRound(rushRef, 0, cfg, Date.now());
    return { ok: true, startAt };
  }
  if (cfg.mode === "off") throw new HttpsError("failed-precondition", "Turn Pop 2027 on first (Admins only or Everyone).");
  if (real?.status === "on" && now >= real.startAt - 10 * 60_000) throw new HttpsError("failed-precondition", "The real rush is about to start or running, so the practice can't run now.");
  const t = (await rushTestRef.get()).data() as Rush | undefined;
  if (t?.status === "on") throw new HttpsError("failed-precondition", "A practice rush is already running. End it first.");
  const live = (await liveRef.get()).data() as Live | undefined;
  if (live && now < live.endsAt) throw new HttpsError("failed-precondition", "A round is on screen. Wait until it finishes.");
  // a practice runs up to 15 minutes, and a regular round must not land in the middle of it
  const nextRound = await nextRegularRound(cfg, now);
  if (nextRound !== null && nextRound < now + TEST_MAX_MS + 60_000) {
    throw new HttpsError("failed-precondition", `A regular round starts at ${new Date(nextRound + OFFSET).toISOString().slice(11, 16)}. Try the practice after it.`);
  }
  // a fresh practice: empty practice boards, and the real spots as they are now
  await clearPracticeBoards();
  const taken = ((await spotsRef.get()).data()?.taken ?? {}) as Record<string, unknown>;
  await practiceSpotsRef.set({ taken, updatedAt: now });
  if (Object.keys(taken).length >= SPOTS) throw new HttpsError("failed-precondition", "All 10 spots are already taken, so there's nothing to practice.");
  const startAt = now + 15_000;
  await rushTestRef.set({ rid, status: "on", audience: "admins", startAt, ...rushSettings({ showFirst: a.withShow === true }, real), k: -1, riseAt0: null, filledAt: null, endedAt: null, endReason: null, by: admin.name, updatedAt: now });
  await db.collection("admin_audit").add({ type: "ny_rush_practice", title: "Pop 2027 practice rush started (admins only)", subtitle: a.withShow === true ? "with the fireworks show" : "no show", by: admin.uid, byName: admin.name, at: now });
  // the countdown shows for 15 s, then round 1 (or the show) starts
  await new Promise((ok) => setTimeout(ok, Math.max(0, startAt - Date.now())));
  await writeRushRound(rushTestRef, 0, cfg, Date.now());
  return { ok: true, startAt };
});

/** Admin: end the rush (or the practice) now. */
export const adminNyRushEnd = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const test = (request.data as { test?: unknown } | undefined)?.test === true;
  const ref = test ? rushTestRef : rushRef;
  const now = Date.now();
  let rid = "";
  await db.runTransaction(async (tx) => {
    const [r, l] = await Promise.all([tx.get(ref), tx.get(liveRef)]);
    const rush = r.data() as Rush | undefined;
    if (!rush || rush.status !== "on") return;
    rid = rush.rid;
    tx.update(ref, { status: "ended", endedAt: now, endReason: "admin", updatedAt: now });
    const live = l.data() as Live | undefined;
    if (live?.rush && live.rid === rush.rid && now < live.endsAt) {
      tx.update(liveRef, { endsAt: now, ...(now < live.goAt ? { goAt: now, riseAt: Math.min(live.riseAt, now), showAt: Math.min(live.showAt, now) } : {}) });
    }
  });
  if (!rid) return { ok: true };
  await db.collection("admin_audit").add({ type: test ? "ny_rush_practice_ended" : "ny_rush_ended", title: test ? "Pop 2027 practice rush ended" : "Pop 2027 last-chance rush ended early", subtitle: "", by: admin.uid, byName: admin.name, at: now });
  return { ok: true };
});

/** Ends a running practice rush (and its round on screen). Returns true if one was running. */
async function endPractice(reason: string, now: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const [r, l] = await Promise.all([tx.get(rushTestRef), tx.get(liveRef)]);
    const t = r.data() as Rush | undefined;
    if (!t || t.status !== "on") return false;
    tx.update(rushTestRef, { status: "ended", endedAt: now, endReason: reason, updatedAt: now });
    const live = l.data() as Live | undefined;
    if (live?.rush && live.test && live.rid === t.rid && now < live.endsAt) {
      tx.update(liveRef, { endsAt: now, ...(now < live.goAt ? { goAt: now, riseAt: Math.min(live.riseAt, now), showAt: Math.min(live.showAt, now) } : {}) });
    }
    return true;
  });
}

/** The next regular round time from now (today or tomorrow, Manila), if rounds run then. */
async function nextRegularRound(cfg: Cfg, now: number): Promise<number | null> {
  const times = cleanTimes((await scheduleRef.get()).data()?.times);
  const today = manilaDate(now), tomorrow = manilaDate(now + 24 * 3_600_000);
  const at = times.flatMap((t) => [manilaAt(today, t.at), manilaAt(tomorrow, t.at)]).filter((x) => x >= now - EARLY_GRACE && audienceFor(cfg, x)).sort((a, b) => a - b);
  return at[0] ?? null;
}

async function clearPracticeBoards() {
  const refs = await db.collection("newyear_rush_test").listDocuments();
  await Promise.all(refs.map((r) => r.delete()));
}

/** Admin: delete the practice boards, spots, rounds and pops. */
export const adminNyRushClearPractice = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const t = (await rushTestRef.get()).data() as Rush | undefined;
  if (t?.status === "on") throw new HttpsError("failed-precondition", "End the practice rush first.");
  await clearPracticeBoards();
  const [rounds, pops] = await Promise.all([db.collection("newyear_rounds").listDocuments(), db.collection("newyear_rush_pops").listDocuments()]);
  for (const r of rounds) if (r.id.startsWith("rushtest-")) await db.recursiveDelete(r);
  await Promise.all(pops.filter((r) => r.id.startsWith("rushtest-")).map((r) => r.delete()));
  await Promise.all([practiceSpotsRef.delete(), rushTestRef.delete()]);
  await db.collection("admin_audit").add({ type: "ny_rush_practice_cleared", title: "Pop 2027 practice rush data cleared", subtitle: "", by: admin.uid, byName: admin.name, at: Date.now() });
  return { ok: true };
});

/* ───────────── reveal ───────────── */
async function writeReveal(at: number, audience: Audience) {
  const snap = await db.collection("newyear_winners").get();
  const rows = snap.docs.map((d) => d.data() as WinnerDoc)
    .filter((w) => w.spot >= 1 && w.spot <= SPOTS)
    .sort((a, b) => a.spot - b.spot);
  const spots = rows.map((w) => ({ spot: w.spot, name: w.short || shortName(w.name || ""), gift: giftLabel(w), credit: giftCredit(w), creditAt: GIFT_CREDIT_AT }));
  await revealRef.set({ at, audience, spots, createdAt: Date.now() });
  if (audience === "everyone") {
    const batch = db.batch();
    for (const w of rows) {
      const credit = giftCredit(w);
      const body = credit && at < GIFT_CREDIT_AT
        ? `It will be added to your wallet on January 1 at 12:01 AM. Spot ${w.spot} · Happy New Year from Investure Capital!`
        : `Spot ${w.spot} · Happy New Year from Investure Capital!`;
      batch.set(userRef(w.uid).collection("notifications").doc(), { type: "newyear", title: `Your mystery gift: ${giftLabel(w)}`, body, at, read: false });
    }
    await batch.commit();
  }
}

/**
 * Adds each winner's wallet-credit gift (once): wallet, an Activity line and a notice
 * the member sees, and a wallet_adjusted row in admin_audit (Admin › Investors › Wallet › Adjustments).
 */
async function creditGifts() {
  const rev = (await revealRef.get()).data();
  if (rev?.audience !== "everyone") return;
  const snap = await db.collection("newyear_winners").where("credit", ">", 0).get();
  for (const d of snap.docs) {
    const w0 = d.data() as WinnerDoc;
    if (w0.creditedAt || w0.test) continue;
    try {
      await db.runTransaction(async (tx) => {
        const ws = await tx.get(d.ref);
        const w = ws.data() as WinnerDoc | undefined;
        const amount = w ? giftCredit(w) : 0;
        if (!w || w.creditedAt || w.test || !amount) return;
        const ref = userRef(w.uid);
        const us = await tx.get(ref);
        const now = Date.now();
        if (!us.exists) { tx.update(d.ref, { creditError: "Member not found", creditTriedAt: now }); return; }
        const u = us.data() ?? {};
        const before = round2(Number((u.balances as { wallet?: number } | undefined)?.wallet ?? 0) || 0);
        const after = round2(before + amount);
        const userName = w.name || (u.profile as { name?: string } | undefined)?.name || w.uid.slice(0, 6);
        tx.update(ref, { "balances.wallet": after });
        tx.set(ref.collection("activity").doc(), {
          type: "wallet-adjustment", title: "New Year mystery gift", subtitle: "Your Pop 2027 mystery gift. Happy New Year!",
          amount, amountKind: "in", tag: "New Year gift", at: FieldValue.serverTimestamp(),
        });
        tx.set(ref.collection("notifications").doc(), {
          type: "wallet-adjustment", title: `${pesoText(amount)} added to your wallet`, body: "Your Pop 2027 mystery gift. Happy New Year!", amount, at: now, read: false,
        });
        tx.set(db.collection("admin_audit").doc(), {
          type: "wallet_adjusted", uid: w.uid, userName, direction: "add", amount, tag: "New Year gift",
          message: "Your Pop 2027 mystery gift. Happy New Year!", note: `Pop 2027 spot ${w.spot}`,
          walletBefore: before, walletAfter: after, notified: true,
          title: `New Year gift +${pesoText(amount)} for ${userName}`, subtitle: `Wallet ${pesoText(before)} → ${pesoText(after)} · Pop 2027 spot ${w.spot}`,
          by: "system", byName: "Pop 2027 (automatic)", at: now,
        });
        tx.update(d.ref, { creditedAt: now, creditedAmount: amount, creditError: FieldValue.delete() });
      });
    } catch (e) {
      console.error("ny gift credit failed", d.id, e);
    }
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

/**
 * Admin: give a member a spot by hand (e.g. they couldn't play because of an admin mistake).
 * `preview: true` only looks the member up. The spot shows with their name like any winner;
 * their board counts as finished (so they watch the rush); no notice until the reveal.
 */
export const adminNyAddWinner = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { who?: unknown; spot?: unknown; reason?: unknown; preview?: unknown };
  const who = String(a.who ?? "").trim();
  const reason = String(a.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const want = Math.floor(Number(a.spot) || 0);
  if (!who) throw new HttpsError("invalid-argument", "Type the member's email.");
  if (want < 0 || want > SPOTS) throw new HttpsError("invalid-argument", "Spot not found.");
  const cfg = await loadCfg();
  const now = Date.now();
  if (cfg.mode !== "everyone") throw new HttpsError("failed-precondition", "Pop 2027 isn't live for everyone.");
  if (now >= cfg.revealAt) throw new HttpsError("failed-precondition", "The gifts were already revealed.");
  // find the member by email (or their member id)
  let uid = "";
  if (who.includes("@")) {
    const q = await db.collection("users").where("profile.email", "==", who.toLowerCase()).limit(2).get();
    const q2 = q.empty ? await db.collection("users").where("profile.email", "==", who).limit(2).get() : q;
    if (q2.size > 1) throw new HttpsError("failed-precondition", "More than one account has that email.");
    uid = q2.docs[0]?.id ?? "";
  } else if ((await userRef(who).get()).exists) uid = who;
  if (!uid) throw new HttpsError("not-found", "No member with that email.");

  if (a.preview === true) {
    const [u, p, sp] = await Promise.all([userRef(uid).get(), playerRef(uid).get(), spotsRef.get()]);
    const ud = u.data() ?? {};
    const pl = readPlayer(uid, p.data(), nameOf(ud, uid));
    const taken = (sp.data()?.taken ?? {}) as Record<string, unknown>;
    const open = Array.from({ length: SPOTS }, (_, k) => k + 1).filter((n) => !taken[String(n)]);
    return { ok: true, uid, name: nameOf(ud, uid), email: ((ud.profile ?? {}) as { email?: string }).email ?? "", banned: !!ud.banned, activePlan: hasActivePlan(ud), spot: pl.spot, have: pl.have, open };
  }

  const res = await db.runTransaction(async (tx) => {
    const [uSnap, pSnap, sSnap] = await Promise.all([tx.get(userRef(uid)), tx.get(playerRef(uid)), tx.get(spotsRef)]);
    const u = (uSnap.data() ?? {}) as Record<string, unknown>;
    const p = readPlayer(uid, pSnap.data(), nameOf(u, uid));
    if (p.spot) throw new HttpsError("already-exists", `This member already has spot ${p.spot}.`);
    const taken = (sSnap.data()?.taken ?? {}) as Record<string, unknown>;
    const open = Array.from({ length: SPOTS }, (_, k) => k + 1).filter((n) => !taken[String(n)]);
    if (!open.length) throw new HttpsError("resource-exhausted", "All 10 spots are taken.");
    if (want && !open.includes(want)) throw new HttpsError("already-exists", `Spot ${want} was just taken. Choose another one.`);
    const spot = want || open[randomInt(open.length)];
    const short = shortName(p.name);
    p.spot = spot;
    if (!p.completedAt) p.completedAt = now; // counts as finished: they watch the rush
    p.updatedAt = now;
    tx.set(playerRef(uid), p);
    tx.set(spotsRef, { taken: { [String(spot)]: { name: short, at: now, manual: true } }, updatedAt: now }, { merge: true });
    const prof = (u.profile ?? {}) as { email?: string };
    tx.set(winnerRef(spot), { spot, uid, name: p.name, short, email: prof.email ?? "", completedAt: p.completedAt, pickedAt: now, gift: "", test: false, manual: true, manualBy: admin.name, manualReason: reason });
    tx.set(statsRef, { spots: FieldValue.increment(1), updatedAt: now }, { merge: true });
    tx.set(playerRef(uid).collection("log").doc(), { at: now, kind: "spot", spot, manual: true });
    tx.set(db.collection("admin_audit").doc(), {
      type: "ny_winner_added", uid, userName: p.name, title: `Pop 2027 spot ${spot} given by hand to ${p.name}`,
      subtitle: reason || "", spot, reason, by: admin.uid, byName: admin.name, at: now,
    });
    return { spot, full: open.length === 1 };
  });
  if (res.full) await finishRush(rushRef, null, now);
  return { ok: true, spot: res.spot };
});

/** Admin: type a winner's personalized gift (until the gifts are locked). */
export const adminNySetGift = onCall(async (request) => {
  const admin = await requireAdmin(request.auth);
  const a = (request.data ?? {}) as { spot?: unknown; gift?: unknown; credit?: unknown };
  const spot = Math.floor(Number(a.spot));
  const gift = typeof a.gift === "string" ? a.gift.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  const credit = a.credit === undefined || a.credit === null || a.credit === "" ? 0 : round2(Number(a.credit));
  if (!Number.isFinite(credit) || credit < 0 || credit > MAX_GIFT_CREDIT) throw new HttpsError("invalid-argument", `Wallet credit must be from ₱0 to ${pesoText(MAX_GIFT_CREDIT)}.`);
  if (!Number.isInteger(spot) || spot < 1 || spot > SPOTS) throw new HttpsError("invalid-argument", "Spot not found.");
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const [g, w] = await Promise.all([tx.get(giftsRef), tx.get(winnerRef(spot))]);
    if (g.data()?.locked === true) throw new HttpsError("failed-precondition", "Gifts are locked. Unlock them first to change one.");
    if (!w.exists) throw new HttpsError("not-found", "Nobody has that spot yet.");
    if (w.data()?.creditedAt) throw new HttpsError("failed-precondition", "This gift was already added to the member's wallet.");
    const before = { gift: String(w.data()?.gift ?? ""), credit: Number(w.data()?.credit) || 0 };
    tx.update(winnerRef(spot), { gift, credit, giftAt: now, giftBy: admin.name });
    tx.set(db.collection("admin_audit").doc(), {
      type: "ny_gift_set", uid: w.data()?.uid, userName: w.data()?.name ?? "", title: `Pop 2027 gift for spot ${spot} (${w.data()?.name ?? "winner"})`,
      subtitle: [credit ? `${pesoText(credit)} wallet credit` : "", gift].filter(Boolean).join(" · ") || "cleared", before, after: { gift, credit }, by: admin.uid, byName: admin.name, at: now,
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
