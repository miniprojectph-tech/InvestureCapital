import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue, Timestamp, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { db } from "./init";
import { queuePlacementMessage } from "./placementMessage";
import { sweepColorRounds } from "./colorgame";
import { eventIsLive, slotsFree, referralMultipliers, type InvestureEvent, type EventClaim } from "./events-config";
import { grantBonusSpins } from "./events";
import {
  mergeCompPlan,
  cyclesForTerm,
  unitsFor,
  validatePlacementAmount,
  peso,
  type CompPlanConfig,
} from "./compplan-config";

// ============================================================================
// Compensation plan engine.
//
//  * activatePlacement (admin callable) — turns an approved request (or a
//    direct admin grant) into a Placement, pays six-level referral commissions
//    and checks the sponsor's Fast-Start tiers. One Firestore transaction.
//  * processPlacementsForUser (hourly, and every minute for test-clock
//    accounts) — credits every completed 5-day cycle as a numbered payout, adds
//    capital + the Locked-In Bonus to the final payout, pays the sponsor's
//    Leadership Bonus, and posts the daily accrual notification.
//
// TIMEKEEPING. A placement keeps two separate things:
//    startedAt        the TRUE start date — admin-editable
//    clockAdvanceMs   virtual time added by the test clock / fast-forward
//  Payout k is due when  now + clockAdvanceMs >= startedAt + k·cycle, and its
//  history date is ALWAYS its scheduled date  startedAt + k·cycle. Every
//  record stores `planId` + `schedOffsetMs` (its offset from startedAt) and the
//  real `creditedAt`, so when an admin changes the start date every history
//  date of that placement follows (adminSetPlacementStart), while the real
//  credited time is never touched.
//
// All money moves happen here (admin SDK); the client never credits itself.
// ============================================================================

const DAY_MS = 86_400_000;

export type Placement = {
  id: string; // "IC-XXXXX" — the member-facing Plan ID
  capital: number;
  units: number;
  termMonths: number;
  cycles: number;
  cycleDays: number;
  cycleRate: number; // percent per cycle (snapshot)
  lockedBonus: number; // total, already multiplied by units
  startedAt: number; // true start date (admin-editable)
  originalStartedAt?: number; // kept the first time startedAt is edited
  originalTermMonths?: number; // kept the first time an admin upgrades the term
  clockAdvanceMs?: number; // virtual time from test clock / fast-forward
  cyclesPaid: number;
  totalPaid: number; // cycle income paid so far (excludes capital/bonus)
  lastAccrualDay?: string; // "YYYY-MM-DD" (Asia/Manila, virtual) of the last accrual notice
  requestId?: string;
  source?: "wallet"; // reinvested from the member's wallet (no payment proof)
  /** Bought as event slots: the cycle income is multiplied. Written by the server only. */
  event?: { id: string; name: string; payoutMultiplier: number; slots: number };
};

/** A placement's income per cycle, including any event multiplier. */
export const perCycleOf = (p: Placement) => Math.round((p.capital * p.cycleRate) / 100 * (p.event?.payoutMultiplier ?? 1) * 100) / 100;

export type CompletedPlacement = Placement & {
  completedAt: number; // scheduled completion date (follows startedAt)
  completedRealAt?: number; // when it actually completed
  capitalReturned: number;
  lockedBonusPaid: number;
};

export type UserDoc = {
  profile?: { name?: string; email?: string; joinedAt?: number };
  balances?: { wallet?: number };
  placements?: Placement[];
  completedPlacements?: CompletedPlacement[];
  referredByUserId?: string;
  fastStart?: { paidTiers?: Record<string, number> };
  isAdmin?: boolean;
};

type Write = { ref: DocumentReference; data: Record<string, unknown> };

/** Ties a record to a placement's schedule so its date can follow the start date. */
type Sched = { planId: string; startedAt: number; offsetMs: number };

export async function loadCompPlan(): Promise<CompPlanConfig> {
  const snap = await db.doc("settings/platform").get();
  return mergeCompPlan(snap.exists ? (snap.data()?.compPlan as Partial<CompPlanConfig> | undefined) : undefined);
}

const ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function genPlacementId(): string {
  let s = "IC-";
  for (let i = 0; i < 5; i++) s += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  return s;
}

export function activeCapital(u: UserDoc | undefined): number {
  return (u?.placements ?? []).reduce((s, p) => s + (p.capital ?? 0), 0);
}

export function isActiveUpline(u: UserDoc | undefined, cfg: CompPlanConfig): boolean {
  if (cfg.uplineMinActive <= 0) return true;
  return activeCapital(u) >= cfg.uplineMinActive;
}

export function displayName(u: UserDoc | undefined, uid: string): string {
  return u?.profile?.name || u?.profile?.email?.split("@")[0] || uid.slice(0, 6);
}

/** Calendar day in Asia/Manila (UTC+8) — members are Filipino. */
function manilaDayKey(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
}

const cycleMsOf = (p: Placement) => p.cycleDays * DAY_MS;

const userRef = (uid: string) => db.collection("users").doc(uid);
const activityRef = (uid: string) => userRef(uid).collection("activity").doc();
const notificationRef = (uid: string) => userRef(uid).collection("notifications").doc();
const commissionRef = () => db.collection("commissions").doc();

/** History entry. With `sched` its date is the scheduled date and follows the placement's start. */
function activity(
  writes: Write[],
  uid: string,
  data: { type: string; title: string; subtitle?: string; amount?: number; amountKind: "in" | "out" | "neutral" },
  sched?: Sched,
) {
  writes.push({
    ref: activityRef(uid),
    data: sched
      ? {
          ...data,
          planId: sched.planId,
          schedOffsetMs: sched.offsetMs,
          at: Timestamp.fromMillis(sched.startedAt + sched.offsetMs),
          creditedAt: FieldValue.serverTimestamp(),
        }
      : { ...data, at: FieldValue.serverTimestamp() },
  });
}

/** Bell notifications are reminders, not history — they always carry the real time. */
function notify(
  writes: Write[],
  uid: string,
  now: number,
  data: { type: string; title: string; body?: string; amount?: number; planId?: string },
) {
  writes.push({ ref: notificationRef(uid), data: { ...data, at: now, read: false } });
}

/** Accumulates wallet deltas + field patches per user so each doc gets ONE update. */
class UserPatches {
  private map = new Map<string, { wallet: number; fields: Record<string, unknown> }>();
  credit(uid: string, amount: number) {
    const e = this.get(uid);
    e.wallet += amount;
  }
  set(uid: string, fields: Record<string, unknown>) {
    Object.assign(this.get(uid).fields, fields);
  }
  private get(uid: string) {
    let e = this.map.get(uid);
    if (!e) {
      e = { wallet: 0, fields: {} };
      this.map.set(uid, e);
    }
    return e;
  }
  flush(tx: Transaction) {
    for (const [uid, e] of this.map) {
      const patch: Record<string, unknown> = { ...e.fields };
      if (e.wallet !== 0) patch["balances.wallet"] = FieldValue.increment(e.wallet);
      if (Object.keys(patch).length > 0) tx.update(userRef(uid), patch);
    }
  }
}

async function assertAdmin(uid: string) {
  const snap = await userRef(uid).get();
  if (!snap.exists || snap.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
}

// ============================================================================
// Activation
// ============================================================================

type ActivateArgs = {
  requestId?: string;
  userId?: string;
  amount?: number;
  termMonths?: number;
  note?: string;
  /** Admin only: the placement's true start (e.g. the payment date). Defaults to now. */
  startedAt?: number;
  /** Member self-service: pay for the placement from their own wallet. */
  fromWallet?: boolean;
  /** Server-only (claimEventSlots): stamp the placement as event slots. Never accepted from a client. */
  event?: { id: string; name: string; payoutMultiplier: number; slots: number; claimId: string };
  /** Admin manual activation: optional proof of payment (pictures in Storage manual-proofs/{userId}/, admin-only). */
  proof?: ManualProof;
};
type ManualProof = { paths: string[]; method: string; ref: string; note: string };
const PROOF_METHODS = ["gcash", "bank", "cash", "other"];

/** Checks the optional proof sent with a manual activation; null when nothing was given. */
function cleanProof(raw: unknown, userId: string | undefined): ManualProof | null {
  if (raw == null) return null;
  const p = raw as { paths?: unknown; method?: unknown; ref?: unknown; note?: unknown };
  const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === "string") : [];
  if (paths.length > 3) throw new HttpsError("invalid-argument", "Up to 3 proof pictures.");
  const prefix = `manual-proofs/${userId}/`;
  if (paths.some((x) => !x.startsWith(prefix) || !/^[A-Za-z0-9._-]+$/.test(x.slice(prefix.length)))) throw new HttpsError("invalid-argument", "Proof picture not found. Upload it again.");
  const method = typeof p.method === "string" && PROOF_METHODS.includes(p.method) ? p.method : "";
  const ref = typeof p.ref === "string" ? p.ref.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  const note = typeof p.note === "string" ? p.note.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return paths.length || method || ref || note ? { paths, method, ref, note } : null;
}

const MIN_START = Date.UTC(2020, 0, 1);

function validStart(ms: unknown, now: number): ms is number {
  return typeof ms === "number" && Number.isFinite(ms) && ms >= MIN_START && ms <= now + 366 * DAY_MS;
}

export const activatePlacement = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const args = (request.data ?? {}) as ActivateArgs;
  delete args.event; // only claimEventSlots may stamp a placement with an event
  const callerUid = request.auth.uid;
  if (!args.fromWallet) await assertAdmin(callerUid);
  // proof belongs to a manual activation only (not a request approval or a wallet reinvest)
  const proof = !args.fromWallet && !args.requestId ? cleanProof(args.proof, args.userId) : null;
  if (proof) args.proof = proof; else delete args.proof;
  const cfg = await loadCompPlan();
  const now = Date.now();
  if (args.startedAt !== undefined) {
    if (args.fromWallet) throw new HttpsError("invalid-argument", "A wallet reinvest always starts now.");
    if (!validStart(args.startedAt, now)) throw new HttpsError("invalid-argument", "Invalid start date.");
  }
  const result = await db.runTransaction((tx) => activateInTx(tx, cfg, args, callerUid, now));
  // A live spin event may reward a placement with a bonus spin.
  grantBonusSpins(result.userId, "placement").catch((err) => logger.error("bonus spin (placement) failed", err));
  // A backdated start may already have payouts due — credit them right away.
  if (args.startedAt !== undefined && args.startedAt < now) {
    try {
      await processPlacementsForUser(result.userId, cfg, Date.now());
    } catch (err) {
      logger.error("post-activation payout run failed", err);
    }
  }
  return result;
});

export async function activateInTx(tx: Transaction, cfg: CompPlanConfig, args: ActivateArgs, callerUid: string, now: number) {
  // ---------- reads (all before any write) ----------
  let reqRef: DocumentReference | null = null;
  let userId = args.userId;
  let amount = args.amount;
  let termMonths = args.termMonths;
  let eventStamp = args.event ? { id: args.event.id, name: args.event.name, payoutMultiplier: args.event.payoutMultiplier, slots: args.event.slots } : undefined;
  // Event slots reserved by a payment request: resolved on approval (below).
  let claimRef: DocumentReference | null = null;
  let claimOutcome: "activate" | "retake" | "lost" | null = null;
  let claimSlots = 0;
  let evRef: DocumentReference | null = null;

  if (args.fromWallet) {
    // Reinvest: the caller places for themselves and pays from their wallet.
    userId = callerUid;
    if (args.requestId) throw new HttpsError("invalid-argument", "Wallet reinvest can't reference a request.");
  }

  if (args.requestId) {
    reqRef = db.collection("plan_requests").doc(args.requestId);
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) throw new HttpsError("not-found", "Request not found.");
    const req = reqSnap.data() as {
      userId: string; amount: number; termMonths?: number; status: string;
      event?: { id: string; name: string; slots: number; claimId: string; payoutMultiplier: number };
    };
    if (req.status !== "pending") throw new HttpsError("failed-precondition", `Request is already ${req.status}.`);
    userId = req.userId;
    amount = req.amount;
    termMonths = req.termMonths ?? termMonths;

    if (req.event?.claimId) {
      // Is the reservation still good? Reserved → activate as event slots. Expired or
      // released → take fresh slots if the event is live and has room, else the
      // placement goes in as a normal (non-event) placement and the admin is told.
      evRef = db.collection("events").doc(req.event.id);
      claimRef = evRef.collection("claims").doc(req.event.claimId);
      const [evSnap, claimSnap] = await Promise.all([tx.get(evRef), tx.get(claimRef)]);
      const ev = evSnap.exists ? (evSnap.data() as InvestureEvent) : null;
      const claim = claimSnap.exists ? (claimSnap.data() as EventClaim) : null;
      claimSlots = claim?.slots ?? req.event.slots;
      if (ev?.slot && claim?.status === "reserved") {
        claimOutcome = "activate";
        eventStamp = { id: ev.id, name: ev.name, payoutMultiplier: ev.slot.payoutMultiplier, slots: claimSlots };
      } else if (ev?.slot && claim && (claim.status === "expired" || claim.status === "released") && eventIsLive(ev, now) && slotsFree(ev) >= claimSlots) {
        claimOutcome = "retake";
        eventStamp = { id: ev.id, name: ev.name, payoutMultiplier: ev.slot.payoutMultiplier, slots: claimSlots };
      } else if (claim && claim.status !== "active") {
        claimOutcome = "lost";
      }
    }
  }

  // Live referral events multiply the level rates for placements activated now.
  const refEventsSnap = await tx.get(db.collection("events").where("kind", "==", "referral").where("status", "==", "live"));
  const liveRefEvents = refEventsSnap.docs.map((d) => d.data() as InvestureEvent);

  if (!userId) throw new HttpsError("invalid-argument", "userId is required.");
  if (typeof amount !== "number") throw new HttpsError("invalid-argument", "amount is required.");
  const amountError = validatePlacementAmount(cfg, amount);
  if (amountError) throw new HttpsError("invalid-argument", amountError);
  const term = cfg.terms.find((t) => t.months === termMonths);
  if (!term) throw new HttpsError("invalid-argument", "Choose a valid term (months).");

  const memberSnap = await tx.get(userRef(userId));
  if (!memberSnap.exists) throw new HttpsError("not-found", "Member not found.");
  const member = memberSnap.data() as UserDoc;
  if (args.fromWallet && (member.balances?.wallet ?? 0) < amount) {
    throw new HttpsError("failed-precondition", `Wallet balance is below ${peso(amount)}.`);
  }

  // Walk the sponsor chain up to N levels (cycle-safe).
  const uplines: { uid: string; data: UserDoc }[] = [];
  const seen = new Set<string>([userId]);
  let cursor = member.referredByUserId;
  while (cursor && !seen.has(cursor) && uplines.length < cfg.referralLevels.length) {
    seen.add(cursor);
    const snap = await tx.get(userRef(cursor));
    if (!snap.exists) break;
    const data = snap.data() as UserDoc;
    uplines.push({ uid: cursor, data });
    cursor = data.referredByUserId;
  }

  // Sponsor's direct referrals (for Fast-Start), only when it can matter.
  const sponsor = uplines[0];
  let directs: { id: string; data: UserDoc }[] = [];
  if (sponsor && cfg.fastStartDirects > 0 && cfg.fastStartTiers.length > 0) {
    const ds = await tx.get(db.collection("users").where("referredByUserId", "==", sponsor.uid));
    directs = ds.docs.map((d) => ({ id: d.id, data: d.data() as UserDoc }));
  }

  // ---------- compute ----------
  const startedAt = args.startedAt ?? now;
  const units = unitsFor(cfg, amount);
  const cycles = cyclesForTerm(cfg, term.months);
  const placement: Placement = {
    id: genPlacementId(),
    capital: amount,
    units,
    termMonths: term.months,
    cycles,
    cycleDays: cfg.cycleDays,
    cycleRate: cfg.cycleRate,
    lockedBonus: units * term.lockedBonusPerUnit,
    startedAt,
    cyclesPaid: 0,
    totalPaid: 0,
  };
  if (args.requestId) placement.requestId = args.requestId;
  if (args.fromWallet) placement.source = "wallet";
  if (eventStamp) placement.event = eventStamp;
  const perCycle = perCycleOf(placement);
  const memberName = displayName(member, userId);
  const { mult: refMult, event: refEvent } = referralMultipliers(liveRefEvents, term.months, cfg.referralLevels.length, now);
  // Everything created at activation is dated to the placement's start.
  const atStart: Sched = { planId: placement.id, startedAt, offsetMs: 0 };

  const writes: Write[] = [];
  const patches = new UserPatches();

  // ---------- member ----------
  patches.set(userId, { placements: [...(member.placements ?? []), placement] });
  if (args.fromWallet) patches.credit(userId, -amount);
  const eventTag = eventStamp ? ` · ${eventStamp.name} ×${eventStamp.payoutMultiplier}` : "";
  activity(
    writes,
    userId,
    {
      type: args.fromWallet ? "reinvest" : "placement-activate",
      title: `${args.fromWallet ? "Reinvested into" : "Placement activated —"} ${placement.id}`,
      subtitle: `${peso(amount)} · ${term.months}-month term · ${cycles} payouts of ${peso(perCycle)}${eventTag}`,
      amount,
      amountKind: "out",
    },
    atStart,
  );
  notify(writes, userId, now, {
    type: "placement",
    title: `${placement.id} is active${eventStamp ? ` — ${eventStamp.slots} event slot${eventStamp.slots === 1 ? "" : "s"}` : ""}`,
    body: `${peso(perCycle)} every ${cfg.cycleDays} days for ${cycles} payouts${eventStamp ? ` (×${eventStamp.payoutMultiplier}, ${eventStamp.name})` : ""}${placement.lockedBonus > 0 ? ` · Locked-In Bonus ${peso(placement.lockedBonus)} on the final payout` : ""}.`,
    amount,
    planId: placement.id,
  });
  // Congratulations message in the member's Admin chat (sent by onPlacementQueued).
  queuePlacementMessage(tx, userId, {
    id: placement.id,
    amount,
    termMonths: term.months,
    cycles,
    source: eventStamp ? "event" : args.fromWallet ? "wallet" : reqRef ? "request" : "manual",
    at: now,
  });
  if (reqRef) {
    tx.update(reqRef, {
      status: "approved",
      processedAt: now,
      processedBy: callerUid,
      placementId: placement.id,
      ...(args.note ? { note: args.note } : {}),
      ...(claimOutcome ? { "event.outcome": claimOutcome } : {}),
    });
  }
  // Settle the event's slot counters for a payment-request purchase.
  if (claimRef && evRef && claimOutcome) {
    if (claimOutcome === "activate") {
      tx.update(claimRef, { status: "active", placementId: placement.id, resolvedAt: now });
      tx.update(evRef, { "slot.reserved": FieldValue.increment(-claimSlots), "slot.taken": FieldValue.increment(claimSlots) });
    } else if (claimOutcome === "retake") {
      tx.update(claimRef, { status: "active", placementId: placement.id, resolvedAt: now });
      tx.update(evRef, { "slot.taken": FieldValue.increment(claimSlots) });
    } else {
      notify(writes, userId, now, {
        type: "event",
        title: `${placement.id} activated without event slots`,
        body: "Your slot reservation had expired and the event is full or over, so this placement earns the normal rate.",
        planId: placement.id,
      });
    }
  }

  // ---------- six-level referral commission ----------
  let commissionsPaid = 0;
  uplines.forEach((up, i) => {
    const basePct = cfg.referralLevels[i] ?? 0;
    const mult = refMult[i] ?? 1;
    const pct = basePct * mult;
    const commission = Math.round(((amount * pct) / 100) * 100) / 100;
    const boost = mult > 1 && refEvent ? { basePct, multiplier: mult, eventId: refEvent.id, eventName: refEvent.name } : {};
    const boostTag = mult > 1 && refEvent ? ` ×${mult} — ${refEvent.name}` : "";
    // Referral commission is paid to every upline; the "must be active" rule is
    // opt-in per earning type (by default it applies to the Leadership Bonus only).
    const active = !cfg.requireActiveReferral || isActiveUpline(up.data, cfg);
    const paid = active && commission > 0;
    writes.push({
      ref: commissionRef(),
      data: {
        type: "level",
        level: i + 1,
        toUserId: up.uid,
        toUserName: displayName(up.data, up.uid),
        fromUserId: userId,
        fromUserName: memberName,
        placementId: placement.id,
        placementAmount: amount,
        pct,
        ...boost,
        amount: commission,
        status: paid ? "paid" : "skipped",
        reason: paid ? null : active ? "zero commission" : `upline has no active placement of ${peso(cfg.uplineMinActive)}`,
        schedOffsetMs: 0,
        createdAt: startedAt,
        creditedAt: now,
      },
    });
    if (!paid) return;
    commissionsPaid++;
    patches.credit(up.uid, commission);
    activity(
      writes,
      up.uid,
      {
        type: "referral-commission",
        title: `Level ${i + 1} commission — ${memberName}${boostTag}`,
        subtitle: `${pct}% of ${peso(amount)} placement ${placement.id}${mult > 1 ? ` (${basePct}% × ${mult})` : ""}`,
        amount: commission,
        amountKind: "in",
      },
      atStart,
    );
    notify(writes, up.uid, now, {
      type: "commission",
      title: `Level ${i + 1} commission +${peso(commission)}${boostTag}`,
      body: `${memberName} placed ${peso(amount)} (${placement.id}).`,
      amount: commission,
      planId: placement.id,
    });
  });

  // ---------- Fast-Start (sponsor, one-time per tier) ----------
  const fastStartPaid: string[] = [];
  if (sponsor) {
    // The new placement counts for the member even though it isn't stored yet.
    const totals = directs.map((d) => activeCapital(d.data) + (d.id === userId ? amount : 0));
    if (!directs.some((d) => d.id === userId)) totals.push(activeCapital(member) + amount);
    const paidTiers = sponsor.data.fastStart?.paidTiers ?? {};
    const sponsorActive = !cfg.requireActiveFastStart || isActiveUpline(sponsor.data, cfg);
    const sponsorName = displayName(sponsor.data, sponsor.uid);

    for (const tier of cfg.fastStartTiers) {
      const key = String(tier.minPlacement);
      if (paidTiers[key]) continue;
      const qualifying = totals.filter((t) => t >= tier.minPlacement).length;
      if (qualifying < cfg.fastStartDirects) continue;

      writes.push({
        ref: commissionRef(),
        data: {
          type: "fastStart",
          toUserId: sponsor.uid,
          toUserName: sponsorName,
          fromUserId: userId,
          fromUserName: memberName,
          placementId: placement.id,
          tier: tier.minPlacement,
          amount: tier.bonus,
          status: sponsorActive ? "paid" : "skipped",
          reason: sponsorActive ? null : `sponsor has no active placement of ${peso(cfg.uplineMinActive)}`,
          schedOffsetMs: 0,
          createdAt: startedAt,
          creditedAt: now,
        },
      });
      if (!sponsorActive) continue; // stays unpaid → re-evaluated on the next qualifying placement
      fastStartPaid.push(key);
      patches.credit(sponsor.uid, tier.bonus);
      patches.set(sponsor.uid, { [`fastStart.paidTiers.${key}`]: now });
      activity(
        writes,
        sponsor.uid,
        {
          type: "fast-start",
          title: `Fast-Start Bonus — ${peso(tier.minPlacement)} tier`,
          subtitle: `${cfg.fastStartDirects} direct referrals with ${peso(tier.minPlacement)}+ placed`,
          amount: tier.bonus,
          amountKind: "in",
        },
        atStart,
      );
      notify(writes, sponsor.uid, now, {
        type: "fastStart",
        title: `Fast-Start Bonus +${peso(tier.bonus)}`,
        body: `You now have ${cfg.fastStartDirects} direct referrals with ${peso(tier.minPlacement)} or more placed.`,
        amount: tier.bonus,
      });
    }
  }

  // ---------- writes ----------
  patches.flush(tx);
  for (const w of writes) tx.set(w.ref, w.data);
  // A manual activation by an admin: who did it, and the optional proof of payment (admin-only record).
  if (!args.requestId && !args.fromWallet && !args.event) {
    tx.set(db.collection("manual_activations").doc(placement.id), {
      placementId: placement.id, userId, amount, termMonths, by: callerUid, at: now,
      paths: args.proof?.paths ?? [], method: args.proof?.method ?? "", ref: args.proof?.ref ?? "", note: args.proof?.note ?? "",
    });
  }
  // The Masterlist shows this placement: flag it for a rebuild (picked up within minutes).
  tx.set(db.doc("masterlist_meta/state"), { dirty: true, dirtyAt: now }, { merge: true });

  return {
    ok: true,
    userId,
    placementId: placement.id,
    cycles,
    perCycle,
    lockedBonus: placement.lockedBonus,
    commissionsPaid,
    uplinesFound: uplines.length,
    fastStartPaid,
  };
}

// ============================================================================
// Payout engine
// ============================================================================

/**
 * Test-clock tick, per placement: how much real time passed since that
 * placement's clock last ticked, and how long one payout cycle takes in real
 * time for it. Placements not in the map run on the real calendar.
 */
type ClockTick = Record<string, { realDeltaMs: number; cycleRealMs: number }>;

export async function processPlacementsForUser(
  uid: string,
  cfg: CompPlanConfig,
  now: number,
  tick?: ClockTick,
): Promise<{ payouts: number; completed: number; notified: boolean; active: number; activeIds: string[] }> {
  return db.runTransaction(async (tx) => {
    const none = { payouts: 0, completed: 0, notified: false, active: 0, activeIds: [] as string[] };
    const snap = await tx.get(userRef(uid));
    if (!snap.exists) return none;
    const user = snap.data() as UserDoc;
    const placements = user.placements ?? [];
    if (placements.length === 0) return none;
    // Banned with "freeze": payouts wait. The schedule is time-based, so anything due is
    // credited on the first run after an admin unbans them.
    if ((user as { banned?: { money?: string } }).banned?.money === "freeze") {
      return { ...none, active: placements.length, activeIds: placements.map((p) => p.id) };
    }

    const writes: Write[] = [];
    const patches = new UserPatches();
    const remaining: Placement[] = [];
    const completed: CompletedPlacement[] = [...(user.completedPlacements ?? [])];
    const finished: Placement[] = [];
    let payouts = 0;
    let notified = false;
    let changed = false;

    for (const p of placements) {
      const cur: Placement = { ...p };
      const cycleMs = cycleMsOf(p);

      // Test clock (this placement only): one real `cycleRealMs` should feel like one full cycle.
      const t = tick?.[p.id];
      if (t && t.realDeltaMs > 0 && t.cycleRealMs > 0) {
        const factor = cycleMs / t.cycleRealMs;
        cur.clockAdvanceMs = (cur.clockAdvanceMs ?? 0) + Math.round(t.realDeltaMs * Math.max(0, factor - 1));
        changed = true;
      }

      const virtualNow = now + (cur.clockAdvanceMs ?? 0);
      const eligible = Math.min(Math.floor((virtualNow - p.startedAt) / cycleMs), p.cycles);
      const perCycle = perCycleOf(p); // includes any event multiplier
      const eventTag = p.event ? ` · ×${p.event.payoutMultiplier} ${p.event.name}` : "";

      for (let k = (p.cyclesPaid ?? 0) + 1; k <= eligible; k++) {
        const final = k === p.cycles;
        const title = `${p.id}, ${k} out of ${p.cycles} payouts has been credited`;
        const onSchedule: Sched = { planId: p.id, startedAt: p.startedAt, offsetMs: k * cycleMs };
        patches.credit(uid, perCycle);
        cur.cyclesPaid = k;
        cur.totalPaid = (cur.totalPaid ?? 0) + perCycle;
        payouts++;
        changed = true;

        activity(
          writes,
          uid,
          {
            type: "payout",
            title,
            subtitle: `${p.cycleRate}% of ${peso(p.capital)}${eventTag}${final ? " · final payout" : ""}`,
            amount: perCycle,
            amountKind: "in",
          },
          onSchedule,
        );

        let body = `${peso(perCycle)} added to your wallet.`;
        if (final) {
          patches.credit(uid, p.capital + p.lockedBonus);
          activity(
            writes,
            uid,
            {
              type: "capital-return",
              title: `${p.id} capital returned`,
              subtitle: `${p.termMonths}-month term completed`,
              amount: p.capital,
              amountKind: "in",
            },
            onSchedule,
          );
          if (p.lockedBonus > 0) {
            activity(
              writes,
              uid,
              {
                type: "locked-bonus",
                title: `${p.id} Locked-In Bonus`,
                subtitle: `${p.units} unit${p.units > 1 ? "s" : ""} × ${p.termMonths}-month term`,
                amount: p.lockedBonus,
                amountKind: "in",
              },
              onSchedule,
            );
          }
          body = `Final payout: ${peso(perCycle)} + capital ${peso(p.capital)}${p.lockedBonus > 0 ? ` + Locked-In Bonus ${peso(p.lockedBonus)}` : ""} = ${peso(perCycle + p.capital + p.lockedBonus)} added to your wallet.`;
        }
        notify(writes, uid, now, {
          type: "payout",
          title,
          body,
          amount: final ? perCycle + p.capital + p.lockedBonus : perCycle,
          planId: p.id,
        });
      }

      if (cur.cyclesPaid >= p.cycles) {
        completed.push({
          ...cur,
          completedAt: p.startedAt + p.cycles * cycleMs,
          completedRealAt: now,
          capitalReturned: p.capital,
          lockedBonusPaid: p.lockedBonus,
        });
        finished.push(cur);
        continue;
      }

      // Daily accrual notice between payouts — once per (virtual) Manila day, so an
      // accelerated account gets at most one per tick instead of five a minute.
      const dayKey = manilaDayKey(virtualNow);
      if (cfg.dailyAccrualNotifications && virtualNow > p.startedAt && cur.lastAccrualDay !== dayKey) {
        cur.lastAccrualDay = dayKey;
        notified = true;
        changed = true;
        notify(writes, uid, now, {
          type: "accrual",
          title: `Earning +${peso(perCycle / p.cycleDays)} today, ${p.id}`,
          body: `Credited with payout ${cur.cyclesPaid + 1} of ${p.cycles}.`,
          amount: perCycle / p.cycleDays,
          planId: p.id,
        });
      }
      remaining.push(cur);
    }

    if (!changed) return { ...none, active: placements.length };

    // Leadership Bonus for the sponsor of any placement that just finished with a bonus.
    const leadershipDue = finished.filter((p) => p.lockedBonus > 0);
    let sponsorUid: string | undefined;
    let sponsorData: UserDoc | undefined;
    if (leadershipDue.length > 0 && user.referredByUserId && cfg.leadershipPct > 0) {
      const sSnap = await tx.get(userRef(user.referredByUserId)); // still before writes
      if (sSnap.exists) {
        sponsorUid = user.referredByUserId;
        sponsorData = sSnap.data() as UserDoc;
      }
    }

    patches.set(uid, { placements: remaining, completedPlacements: completed });

    if (sponsorUid && sponsorData) {
      const memberName = displayName(user, uid);
      // The owner's rule: the sponsor must hold an active placement at the moment
      // the Leadership Bonus is received.
      const sponsorActive = !cfg.requireActiveLeadership || isActiveUpline(sponsorData, cfg);
      for (const p of leadershipDue) {
        const bonus = Math.round(((p.lockedBonus * cfg.leadershipPct) / 100) * 100) / 100;
        const atCompletion: Sched = { planId: p.id, startedAt: p.startedAt, offsetMs: p.cycles * cycleMsOf(p) };
        writes.push({
          ref: commissionRef(),
          data: {
            type: "leadership",
            toUserId: sponsorUid,
            toUserName: displayName(sponsorData, sponsorUid),
            fromUserId: uid,
            fromUserName: memberName,
            placementId: p.id,
            placementAmount: p.capital,
            pct: cfg.leadershipPct,
            amount: bonus,
            status: sponsorActive ? "paid" : "skipped",
            reason: sponsorActive ? null : `sponsor has no active placement of ${peso(cfg.uplineMinActive)}`,
            schedOffsetMs: atCompletion.offsetMs,
            createdAt: atCompletion.startedAt + atCompletion.offsetMs,
            creditedAt: now,
          },
        });
        if (!sponsorActive) continue;
        patches.credit(sponsorUid, bonus);
        activity(
          writes,
          sponsorUid,
          {
            type: "leadership",
            title: `Leadership Bonus — ${memberName}`,
            subtitle: `${cfg.leadershipPct}% of ${peso(p.lockedBonus)} Locked-In Bonus (${p.id})`,
            amount: bonus,
            amountKind: "in",
          },
          atCompletion,
        );
        notify(writes, sponsorUid, now, {
          type: "leadership",
          title: `Leadership Bonus +${peso(bonus)}`,
          body: `${memberName} completed their ${p.termMonths}-month placement ${p.id}.`,
          amount: bonus,
          planId: p.id,
        });
      }
    }

    patches.flush(tx);
    for (const w of writes) tx.set(w.ref, w.data);
    return { payouts, completed: finished.length, notified, active: remaining.length, activeIds: remaining.map((p) => p.id) };
  });
}

// ============================================================================
// Admin: fast-forward, start date, per-member reset
// ============================================================================

/**
 * Push a placement's clock forward and run its payouts — for testing without
 * waiting. Never touches the start date, so history dates stay on schedule.
 *   days: N          advance N days
 *   mode: "next"     advance just enough for the next payout
 *   mode: "complete" advance to the final payout
 */
export const adminAdvancePlacement = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  await assertAdmin(request.auth.uid);
  const { userId, placementId, days, mode } = (request.data ?? {}) as {
    userId?: string;
    placementId?: string;
    days?: number;
    mode?: "next" | "complete";
  };
  if (!userId || !placementId) throw new HttpsError("invalid-argument", "userId and placementId are required.");
  if (!mode && (typeof days !== "number" || !Number.isFinite(days) || days <= 0 || days > 400)) {
    throw new HttpsError("invalid-argument", "days must be between 1 and 400.");
  }
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef(userId));
    if (!snap.exists) throw new HttpsError("not-found", "Member not found.");
    const placements = (snap.data() as UserDoc).placements ?? [];
    if (!placements.some((p) => p.id === placementId)) throw new HttpsError("not-found", "Placement is not active.");
    tx.update(userRef(userId), {
      placements: placements.map((p) => {
        if (p.id !== placementId) return p;
        const adv = p.clockAdvanceMs ?? 0;
        let add = (days ?? 0) * DAY_MS;
        if (mode) {
          const targetCycle = mode === "complete" ? p.cycles : Math.min(p.cycles, (p.cyclesPaid ?? 0) + 1);
          add = Math.max(0, p.startedAt + targetCycle * cycleMsOf(p) - (now + adv));
        }
        return { ...p, clockAdvanceMs: adv + add };
      }),
    });
  });
  const cfg = await loadCompPlan();
  const r = await processPlacementsForUser(userId, cfg, Date.now());
  return { ok: true, ...r };
});

async function commitInChunks(ops: Array<(b: FirebaseFirestore.WriteBatch) => void>) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + 400)) op(batch);
    await batch.commit();
  }
}

/**
 * Change a placement's true start date (active or completed). The remaining
 * schedule shifts with it and EVERY history date tied to the placement follows
 * — the member's entries, the uplines' commissions and the sponsor's Leadership
 * entry. Credited payouts are never reversed; the real credited time is kept.
 */
export const adminSetPlacementStart = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const { userId, placementId, startedAt } = (request.data ?? {}) as { userId?: string; placementId?: string; startedAt?: number };
  if (!userId || !placementId) throw new HttpsError("invalid-argument", "userId and placementId are required.");
  const now = Date.now();
  if (!validStart(startedAt, now)) throw new HttpsError("invalid-argument", "Invalid start date.");

  const info = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef(userId));
    if (!snap.exists) throw new HttpsError("not-found", "Member not found.");
    const u = snap.data() as UserDoc;
    const active = u.placements ?? [];
    const done = u.completedPlacements ?? [];
    const target = active.find((p) => p.id === placementId) ?? done.find((p) => p.id === placementId);
    if (!target) throw new HttpsError("not-found", "Placement not found.");
    const oldStart = target.startedAt;

    const move = <T extends Placement>(p: T): T => {
      if (p.id !== placementId) return p;
      const next: T = { ...p, startedAt, originalStartedAt: p.originalStartedAt ?? p.startedAt };
      delete next.lastAccrualDay;
      return next;
    };
    tx.update(userRef(userId), {
      placements: active.map(move),
      completedPlacements: done.map((p) => {
        const m = move(p);
        return m.id === placementId ? { ...m, completedAt: startedAt + m.cycles * cycleMsOf(m) } : m;
      }),
    });
    // Internal record only. A start-date change is an admin action, so it goes to
    // the admin audit trail and NEVER into the member's transaction history.
    const fmt = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
    // the placement may now belong to a different month of the Masterlist
    tx.set(db.doc("masterlist_meta/state"), { dirty: true, dirtyAt: now }, { merge: true });
    tx.set(db.collection("admin_audit").doc(), {
      type: "placement_start_changed",
      uid: userId,
      userName: u.profile?.name ?? "",
      placementId,
      oldStart,
      newStart: startedAt,
      title: `${placementId} start date changed`,
      subtitle: `${fmt(oldStart)} → ${fmt(startedAt)} by admin`,
      by: adminUid,
      at: now,
    });
    return { oldStart, cycles: target.cycles, cycleMs: cycleMsOf(target) };
  });

  // Re-date every record tied to this placement.
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
  const owners = new Set<string>([userId]);
  const comms = await db.collection("commissions").where("placementId", "==", placementId).get();
  for (const c of comms.docs) {
    const data = c.data() as { toUserId?: string; type?: string; schedOffsetMs?: number };
    if (data.toUserId) owners.add(data.toUserId);
    // Older records have no offset — infer it from the type.
    const offset = data.schedOffsetMs ?? (data.type === "leadership" ? info.cycles * info.cycleMs : 0);
    ops.push((b) => b.update(c.ref, { createdAt: startedAt + offset, schedOffsetMs: offset }));
  }
  for (const owner of owners) {
    const acts = await userRef(owner).collection("activity").where("planId", "==", placementId).get();
    for (const a of acts.docs) {
      const offset = (a.data().schedOffsetMs as number | undefined) ?? 0;
      ops.push((b) => b.update(a.ref, { at: Timestamp.fromMillis(startedAt + offset) }));
    }
  }
  await commitInChunks(ops);

  // An earlier start may make payouts due right now.
  const cfg = await loadCompPlan();
  const r = await processPlacementsForUser(userId, cfg, Date.now());
  return { ok: true, redated: ops.length, oldStart: info.oldStart, ...r };
});

/**
 * Upgrade an ACTIVE placement to a longer term (e.g. 3 → 6 months). Same amount,
 * same start date, same payout size: only the number of payouts, the end date and
 * the Locked-In Bonus change (the sponsor's Leadership Bonus follows, since it is
 * worked out from the Locked-In Bonus when the plan ends). Referral and Fast-Start
 * commissions depend on the amount only and stay exactly as paid.
 * Everything that names the term is rewritten — the member's history and notices,
 * the payment request — and the member gets a bell notice when `notify` is set.
 */
export const adminChangePlacementTerm = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const { userId, placementId, termMonths, note, notify: tell } = (request.data ?? {}) as {
    userId?: string; placementId?: string; termMonths?: number; note?: string; notify?: boolean;
  };
  if (!userId || !placementId) throw new HttpsError("invalid-argument", "userId and placementId are required.");
  const cfg = await loadCompPlan();
  const term = cfg.terms.find((t) => t.months === termMonths);
  if (!term) throw new HttpsError("invalid-argument", "Choose a valid term.");
  const now = Date.now();
  const cleanNote = typeof note === "string" ? note.trim().slice(0, 300) : "";

  const info = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef(userId));
    if (!snap.exists) throw new HttpsError("not-found", "Member not found.");
    const u = snap.data() as UserDoc;
    const active = u.placements ?? [];
    const p = active.find((x) => x.id === placementId);
    if (!p) {
      const done = (u.completedPlacements ?? []).some((x) => x.id === placementId);
      throw new HttpsError("failed-precondition", done ? "This plan has finished, so its term can't change." : "Placement not found.");
    }
    if (term.months <= p.termMonths) throw new HttpsError("failed-precondition", `A plan can only move to a longer term. ${p.id} is already ${p.termMonths} months.`);
    const reqRef = p.requestId ? db.collection("plan_requests").doc(p.requestId) : null;
    const reqSnap = reqRef ? await tx.get(reqRef) : null;

    const cycles = Math.max(1, Math.round((term.months * cfg.monthDays) / p.cycleDays));
    if (cycles <= (p.cyclesPaid ?? 0)) throw new HttpsError("failed-precondition", "That term is not longer than what has already been paid.");
    const lockedBonus = p.units * term.lockedBonusPerUnit;
    const next: Placement = { ...p, termMonths: term.months, cycles, lockedBonus, originalTermMonths: p.originalTermMonths ?? p.termMonths };
    tx.update(userRef(userId), { placements: active.map((x) => (x.id === placementId ? next : x)) });

    if (reqRef && reqSnap?.exists) {
      const planName = reqSnap.data()?.planName;
      tx.update(reqRef, {
        termMonths: term.months,
        ...(typeof planName === "string" ? { planName: planName.replace(/^\d+-month/, `${term.months}-month`) } : {}),
      });
    }

    const endsAt = p.startedAt + cycles * cycleMsOf(p);
    const fmt = (ms: number) => new Date(ms).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" });
    const perCycle = perCycleOf(p);
    if (tell) {
      tx.set(notificationRef(userId), {
        type: "placement",
        title: `${p.id} is now a ${term.months}-month plan`,
        body: `${peso(perCycle)} every ${p.cycleDays} days for ${cycles} payouts, until ${fmt(endsAt)}.${lockedBonus > 0 ? ` Locked-In Bonus ${peso(lockedBonus)} on the final payout.` : ""}`,
        planId: p.id,
        at: now,
        read: false,
      });
    }
    // The term shows on the Masterlist.
    tx.set(db.doc("masterlist_meta/state"), { dirty: true, dirtyAt: now }, { merge: true });
    // Internal record only — never the member's history.
    tx.set(db.collection("admin_audit").doc(), {
      type: "placement_term_changed",
      uid: userId,
      userName: u.profile?.name ?? "",
      placementId,
      oldTermMonths: p.termMonths,
      newTermMonths: term.months,
      oldCycles: p.cycles,
      newCycles: cycles,
      oldLockedBonus: p.lockedBonus,
      newLockedBonus: lockedBonus,
      notified: !!tell,
      ...(cleanNote ? { note: cleanNote } : {}),
      title: `${placementId} term changed`,
      subtitle: `${p.termMonths} → ${term.months} months · Locked-In Bonus ${peso(p.lockedBonus)} → ${peso(lockedBonus)} by admin`,
      by: adminUid,
      at: now,
    });
    return { oldMonths: p.termMonths, oldCycles: p.cycles, oldLocked: p.lockedBonus, cycles, lockedBonus, endsAt };
  });

  // Rewrite every member-facing line that names the old term, payout count or bonus.
  const retitle = (s: unknown): string | undefined => {
    if (typeof s !== "string") return undefined;
    let t = s
      .replace(` out of ${info.oldCycles} payouts`, ` out of ${info.cycles} payouts`)
      .replace(new RegExp(`\\b${info.oldMonths}-month term`), `${term.months}-month term`)
      .replace(new RegExp(`\\b${info.oldMonths}-month placement`), `${term.months}-month placement`)
      .replace(` ${info.oldCycles} payouts of `, ` ${info.cycles} payouts of `)
      .replace(`for ${info.oldCycles} payouts`, `for ${info.cycles} payouts`)
      .replace(new RegExp(`(payout \\d+) of ${info.oldCycles}\\.$`), `$1 of ${info.cycles}.`);
    if (info.oldLocked > 0) t = t.replace(`Locked-In Bonus ${peso(info.oldLocked)}`, `Locked-In Bonus ${peso(info.lockedBonus)}`);
    else if (info.lockedBonus > 0 && /^₱[\d,.]+ every \d+ days for \d+ payouts.*\.$/.test(t) && !t.includes("Locked-In")) {
      t = `${t.slice(0, -1)} · Locked-In Bonus ${peso(info.lockedBonus)} on the final payout.`;
    }
    return t === s ? undefined : t;
  };
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
  for (const coll of ["activity", "notifications"] as const) {
    const docs = await userRef(userId).collection(coll).where("planId", "==", placementId).get();
    for (const d of docs.docs) {
      const data = d.data();
      const patch: Record<string, string> = {};
      for (const f of ["title", "subtitle", "body"]) {
        const t = retitle(data[f]);
        if (t !== undefined) patch[f] = t;
      }
      if (Object.keys(patch).length) ops.push((b) => b.update(d.ref, patch));
    }
  }
  await commitInChunks(ops);

  return { ok: true, termMonths: term.months, cycles: info.cycles, lockedBonus: info.lockedBonus, endsAt: info.endsAt, rewritten: ops.length };
});

/**
 * Wipe ONE member's economy so a test can be rerun cleanly: wallet, placements,
 * history, notifications, requests — and reverse what their placements paid to
 * uplines (commissions, Fast-Start, Leadership). Keeps the account, referral
 * link and game data.
 */
export const adminResetMember = onCall({ timeoutSeconds: 300 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  await assertAdmin(request.auth.uid);
  const { userId } = (request.data ?? {}) as { userId?: string };
  if (!userId) throw new HttpsError("invalid-argument", "userId is required.");
  const member = await userRef(userId).get();
  if (!member.exists) throw new HttpsError("not-found", "Member not found.");

  // 1) Reverse everything this member's placements paid upward.
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
  const upward = await db.collection("commissions").where("fromUserId", "==", userId).get();
  const uplinePlans = new Map<string, Set<string>>();
  for (const c of upward.docs) {
    const d = c.data() as { toUserId: string; status: string; amount: number; type: string; tier?: number; placementId: string };
    if (d.status === "paid" && d.amount > 0) {
      const patch: Record<string, unknown> = { "balances.wallet": FieldValue.increment(-d.amount) };
      if (d.type === "fastStart" && d.tier !== undefined) patch[`fastStart.paidTiers.${d.tier}`] = FieldValue.delete();
      ops.push((b) => b.update(userRef(d.toUserId), patch));
      if (!uplinePlans.has(d.toUserId)) uplinePlans.set(d.toUserId, new Set());
      uplinePlans.get(d.toUserId)!.add(d.placementId);
    }
    ops.push((b) => b.delete(c.ref));
  }
  for (const [upUid, plans] of uplinePlans) {
    for (const planId of plans) {
      const acts = await userRef(upUid).collection("activity").where("planId", "==", planId).get();
      for (const a of acts.docs) ops.push((b) => b.delete(a.ref));
    }
  }
  // 2) What they earned from others, and their own requests.
  for (const [coll, field] of [["commissions", "toUserId"], ["plan_requests", "userId"], ["withdrawals", "userId"], ["topups", "userId"]] as const) {
    const s = await db.collection(coll).where(field, "==", userId).get();
    for (const d of s.docs) ops.push((b) => b.delete(d.ref));
  }
  await commitInChunks(ops);

  // 3) Their own records and balances.
  await db.recursiveDelete(userRef(userId).collection("activity"));
  await db.recursiveDelete(userRef(userId).collection("notifications"));
  await userRef(userId).update({
    "balances.wallet": 0,
    "balances.vault": 0,
    "balances.vaultLockStartedAt": null,
    "balances.vaultLastCompoundedAt": FieldValue.delete(),
    activePlans: [],
    completedPlans: [],
    placements: [],
    completedPlacements: [],
    fastStart: FieldValue.delete(),
    referralWallet: { available: 0, pending: 0, locked: 0, totalEarned: 0, totalWithdrawn: 0 },
  });
  await db.collection("test_clocks").doc(userId).delete();
  return { ok: true, reversedCommissions: upward.size };
});

/**
 * Pay a commission / bonus the engine skipped (e.g. the recipient wasn't active
 * at the time). Credits the wallet, writes the history entry dated like the
 * ledger row, and marks the row paid with a note that an admin released it.
 */
export const adminPaySkippedCommission = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const { commissionId } = (request.data ?? {}) as { commissionId?: string };
  if (!commissionId) throw new HttpsError("invalid-argument", "commissionId is required.");
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const cRef = db.collection("commissions").doc(commissionId);
    const cSnap = await tx.get(cRef);
    if (!cSnap.exists) throw new HttpsError("not-found", "Commission record not found.");
    const c = cSnap.data() as {
      type: "level" | "fastStart" | "leadership";
      level?: number;
      tier?: number;
      toUserId: string;
      fromUserName: string;
      placementId: string;
      placementAmount?: number;
      pct?: number;
      amount: number;
      status: string;
      createdAt: number;
      schedOffsetMs?: number;
    };
    if (c.status !== "skipped") throw new HttpsError("failed-precondition", `This record is already ${c.status}.`);
    if (!(c.amount > 0)) throw new HttpsError("failed-precondition", "Nothing to pay on this record.");
    const toSnap = await tx.get(userRef(c.toUserId));
    if (!toSnap.exists) throw new HttpsError("not-found", "Recipient not found.");

    const offsetMs = c.schedOffsetMs ?? 0;
    const sched: Sched = { planId: c.placementId, startedAt: c.createdAt - offsetMs, offsetMs };
    const writes: Write[] = [];
    const patches = new UserPatches();
    patches.credit(c.toUserId, c.amount);

    if (c.type === "level") {
      activity(writes, c.toUserId, {
        type: "referral-commission",
        title: `Level ${c.level} commission — ${c.fromUserName}`,
        subtitle: `${c.pct}% of ${peso(c.placementAmount ?? 0)} placement ${c.placementId} · released by admin`,
        amount: c.amount,
        amountKind: "in",
      }, sched);
    } else if (c.type === "fastStart") {
      if (c.tier !== undefined) patches.set(c.toUserId, { [`fastStart.paidTiers.${c.tier}`]: now });
      activity(writes, c.toUserId, {
        type: "fast-start",
        title: `Fast-Start Bonus — ${peso(c.tier ?? 0)} tier`,
        subtitle: "Released by admin",
        amount: c.amount,
        amountKind: "in",
      }, sched);
    } else {
      activity(writes, c.toUserId, {
        type: "leadership",
        title: `Leadership Bonus — ${c.fromUserName}`,
        subtitle: `${c.pct}% of ${peso(c.pct ? (c.amount * 100) / c.pct : 0)} Locked-In Bonus (${c.placementId}) · released by admin`,
        amount: c.amount,
        amountKind: "in",
      }, sched);
    }
    notify(writes, c.toUserId, now, {
      type: c.type === "level" ? "commission" : c.type,
      title: `${c.type === "level" ? `Level ${c.level} commission` : c.type === "fastStart" ? "Fast-Start Bonus" : "Leadership Bonus"} +${peso(c.amount)}`,
      body: `From ${c.fromUserName} (${c.placementId}).`,
      amount: c.amount,
      planId: c.placementId,
    });

    patches.flush(tx);
    for (const w of writes) tx.set(w.ref, w.data);
    tx.update(cRef, { status: "paid", reason: null, releasedBy: adminUid, releasedAt: now, creditedAt: now });
    return { ok: true, paid: c.amount, toUserId: c.toUserId };
  });
});

const RESET_COLLECTIONS = ["plan_requests", "commissions", "referral_transactions", "withdrawals", "topups", "test_clocks"];

/**
 * Wipe the test economy: every member's wallet, placements, old plans/vault,
 * activity and notifications, plus the request/commission ledgers. Keeps
 * accounts, referral links and game data. Requires confirm === "RESET".
 */
export const adminResetEconomy = onCall({ timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  await assertAdmin(request.auth.uid);
  if ((request.data as { confirm?: string } | undefined)?.confirm !== "RESET") {
    throw new HttpsError("invalid-argument", "Type RESET to confirm.");
  }
  const users = await db.collection("users").get();
  let count = 0;
  for (const u of users.docs) {
    await db.recursiveDelete(u.ref.collection("activity"));
    await db.recursiveDelete(u.ref.collection("notifications"));
    await u.ref.update({
      "balances.wallet": 0,
      "balances.vault": 0,
      "balances.vaultLockStartedAt": null,
      "balances.vaultLastCompoundedAt": FieldValue.delete(),
      activePlans: [],
      completedPlans: [],
      placements: [],
      completedPlacements: [],
      fastStart: FieldValue.delete(),
      referralWallet: { available: 0, pending: 0, locked: 0, totalEarned: 0, totalWithdrawn: 0 },
    });
    count++;
  }
  for (const name of RESET_COLLECTIONS) await db.recursiveDelete(db.collection(name));
  return { ok: true, users: count, collections: RESET_COLLECTIONS };
});

// ============================================================================
// Test clock — accelerated time for accounts an admin marks as test
// ============================================================================
//
// `test_clocks/{uid}` is admin-only (NOT on the user doc, which members can
// edit — otherwise anyone could speed up their own payouts). One doc per
// member holds a clock PER PLACEMENT (`clocks[placementId]`), so an admin can
// fast-run one plan while the member's other plans stay on the real calendar.
// A per-minute job advances only the flagged placements. Each clock removes
// itself once its placement has paid the final payout, and after 24 h as a
// backstop; the doc goes when its last clock does.

const TEST_CLOCK_SPEEDS = { fast: 60_000, medium: 300_000 } as const; // real ms per payout cycle
const TEST_CLOCK_MAX_MS = 24 * 3_600_000;
const MAX_TICK_MS = 10 * 60_000; // never jump more than 10 real minutes in one tick

type PlacementClock = {
  speed: keyof typeof TEST_CLOCK_SPEEDS;
  cycleRealMs: number;
  enabledAt: number;
  lastTickAt: number;
  enabledBy: string;
};
type TestClock = {
  name: string;
  clocks: Record<string, PlacementClock>;
  // Legacy member-level shape (before per-placement clocks). Migrated on the
  // next tick: it applied to every placement, so each one gets its own entry.
  speed?: keyof typeof TEST_CLOCK_SPEEDS;
  cycleRealMs?: number;
  enabledAt?: number;
  lastTickAt?: number;
  enabledBy?: string;
};

export const adminSetTestClock = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  await assertAdmin(request.auth.uid);
  const { userId, placementId, speed } = (request.data ?? {}) as {
    userId?: string;
    placementId?: string;
    speed?: keyof typeof TEST_CLOCK_SPEEDS | null;
  };
  if (!userId) throw new HttpsError("invalid-argument", "userId is required.");
  if (speed && !(speed in TEST_CLOCK_SPEEDS)) throw new HttpsError("invalid-argument", "speed must be fast or medium.");
  const member = await userRef(userId).get();
  if (!member.exists) throw new HttpsError("not-found", "Member not found.");
  const user = member.data() as UserDoc;
  const activeIds = (user.placements ?? []).map((p) => p.id);
  // No placementId = every active placement (the old member-level behaviour).
  const targets = placementId ? [placementId] : activeIds;
  if (placementId && !activeIds.includes(placementId)) {
    throw new HttpsError("failed-precondition", `${placementId} is not an active placement of this member.`);
  }

  const ref = db.collection("test_clocks").doc(userId);
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const clocks = migrateClocks(snap.exists ? (snap.data() as TestClock) : null, activeIds, now);
    for (const id of targets) {
      if (speed) {
        clocks[id] = { speed, cycleRealMs: TEST_CLOCK_SPEEDS[speed], enabledAt: now, lastTickAt: now, enabledBy: request.auth!.uid };
      } else {
        delete clocks[id];
      }
    }
    if (Object.keys(clocks).length === 0) tx.delete(ref);
    else tx.set(ref, { name: displayName(user, userId), clocks });
  });
  return { ok: true, enabled: !!speed, speed: speed ?? null, placements: targets };
});

/** Per-placement clocks from a doc, converting the legacy member-level shape (one clock for all placements). */
function migrateClocks(doc: TestClock | null, activeIds: string[], now: number): Record<string, PlacementClock> {
  if (!doc) return {};
  if (doc.clocks) return { ...doc.clocks };
  if (!doc.speed) return {};
  const legacy: PlacementClock = {
    speed: doc.speed,
    cycleRealMs: doc.cycleRealMs ?? TEST_CLOCK_SPEEDS[doc.speed],
    enabledAt: doc.enabledAt ?? now,
    lastTickAt: doc.lastTickAt ?? now,
    enabledBy: doc.enabledBy ?? "",
  };
  return Object.fromEntries(activeIds.map((id) => [id, { ...legacy }]));
}

// The one per-minute scheduler job. It carries two independent chores so we pay for
// a single Cloud Scheduler job: the Color Game safety-net sweep, then test clocks.
export const tickTestClocks = onSchedule("every 1 minutes", async () => {
  try {
    const r = await sweepColorRounds();
    if (r.swept || r.failed) logger.info("color sweep", r);
  } catch (err) {
    logger.error("color sweep failed", err);
  }

  const snap = await db.collection("test_clocks").get();
  if (snap.empty) return;
  const cfg = await loadCompPlan();
  for (const d of snap.docs) {
    const now = Date.now();
    try {
      const doc = d.data() as TestClock;
      const member = await userRef(d.id).get();
      const activeIds = member.exists ? ((member.data() as UserDoc).placements ?? []).map((p) => p.id) : [];
      const clocks = migrateClocks(doc, activeIds, now);

      // Expired (24 h backstop) or pointing at a placement that no longer runs
      // (completed by an earlier tick, "Complete now", or a reset): drop it.
      for (const [id, c] of Object.entries(clocks)) {
        if (now - c.enabledAt > TEST_CLOCK_MAX_MS || !activeIds.includes(id)) delete clocks[id];
      }

      const tick: ClockTick = {};
      for (const [id, c] of Object.entries(clocks)) {
        tick[id] = { realDeltaMs: Math.min(Math.max(0, now - c.lastTickAt), MAX_TICK_MS), cycleRealMs: c.cycleRealMs };
      }
      const r = Object.keys(tick).length ? await processPlacementsForUser(d.id, cfg, now, tick) : { activeIds };

      // A clock is done the moment its placement's final payout (capital back) is credited.
      for (const id of Object.keys(clocks)) {
        if (!r.activeIds.includes(id)) delete clocks[id];
        else clocks[id].lastTickAt = now;
      }
      if (Object.keys(clocks).length === 0) await d.ref.delete();
      else await d.ref.set({ name: doc.name ?? (member.exists ? displayName(member.data() as UserDoc, d.id) : d.id), clocks });
    } catch (err) {
      logger.error(`test clock tick failed for ${d.id}`, err);
    }
  }
});

// ============================================================================
// Admin: set or change a member's upline (sponsor)
// ============================================================================

type UplineLine = {
  placementId: string;
  capital: number;
  /** whose placement it is (the member, or someone in their downline) */
  fromUserId?: string;
  fromName?: string;
  /** 0 = the member's own placement, 1 = their direct's, … */
  depth?: number;
  level?: number;
  toUserId?: string;
  toUserName?: string;
  pct?: number;
  amount?: number;
  paid?: boolean;
  reason?: string | null;
  /** the whole placement was left alone (it already paid commissions) */
  skipped?: string;
};
type Person = { uid: string; data: UserDoc };

/** Writes in one transaction stay well under Firestore's 500 (3 per paid line + one update per person). */
const MAX_BACKPAY_LINES = 120;

/** The sponsor chain starting at `start` (inclusive), loop-safe. `cursorEnd` is where it stopped. */
async function chainFrom(tx: Transaction, start: string, exclude: string): Promise<{ chain: Person[]; cursorEnd: string | undefined }> {
  const chain: Person[] = [];
  const seen = new Set<string>([exclude]);
  let cursor: string | undefined = start;
  while (cursor && !seen.has(cursor) && chain.length < 30) {
    seen.add(cursor);
    const snap = await tx.get(userRef(cursor));
    if (!snap.exists) break;
    const data = snap.data() as UserDoc;
    chain.push({ uid: cursor, data });
    cursor = data.referredByUserId;
  }
  return { chain, cursorEnd: cursor };
}

/**
 * The commission levels that are MISSING now that `member` sits under `above`
 * (above[0] = the member's upline). Looks at the member's own placements and
 * every placement in their downline that can reach above them (6 levels). A
 * level is paid only if that placement has no level commission at that level
 * yet, paid or skipped, so nothing is ever paid twice and running it again
 * pays nothing. Reads only (inside the transaction).
 */
async function missingLevelLines(tx: Transaction, memberUid: string, member: UserDoc, above: Person[], cfg: CompPlanConfig): Promise<UplineLine[]> {
  const L = cfg.referralLevels.length;
  const owners: (Person & { depth: number })[] = [{ uid: memberUid, data: member, depth: 0 }];
  const seen = new Set<string>([memberUid, ...above.map((a) => a.uid)]);
  let frontier = [memberUid];
  for (let depth = 1; depth < L && frontier.length; depth++) {
    const next: string[] = [];
    for (const parent of frontier) {
      const kids = await tx.get(db.collection("users").where("referredByUserId", "==", parent));
      for (const k of kids.docs) {
        if (seen.has(k.id)) continue;
        seen.add(k.id);
        owners.push({ uid: k.id, data: k.data() as UserDoc, depth });
        next.push(k.id);
      }
    }
    frontier = next;
  }

  const lines: UplineLine[] = [];
  for (const o of owners) {
    const name = displayName(o.data, o.uid);
    for (const p of [...(o.data.placements ?? []), ...(o.data.completedPlacements ?? [])]) {
      const existing = await tx.get(db.collection("commissions").where("placementId", "==", p.id));
      const have = new Set(existing.docs.map((d) => d.data() as { type?: string; level?: number }).filter((c) => c.type === "level").map((c) => Number(c.level)));
      let missing = 0;
      above.forEach((up, i) => {
        const level = o.depth + 1 + i;
        if (level > L || have.has(level)) return;
        missing++;
        const pct = cfg.referralLevels[level - 1] ?? 0;
        const amount = Math.round(((p.capital * pct) / 100) * 100) / 100;
        const active = !cfg.requireActiveReferral || isActiveUpline(up.data, cfg);
        const paid = active && amount > 0;
        lines.push({ placementId: p.id, capital: p.capital, fromUserId: o.uid, fromName: name, depth: o.depth, level, toUserId: up.uid, toUserName: displayName(up.data, up.uid), pct, amount, paid, reason: paid ? null : active ? "zero commission" : `no active placement of ${peso(cfg.uplineMinActive)}` });
      });
      if (!missing && o.depth === 0 && above.length) lines.push({ placementId: p.id, capital: p.capital, fromUserId: o.uid, fromName: name, depth: 0, skipped: "already paid commissions" });
    }
  }
  const toPay = lines.filter((l) => l.level !== undefined).length;
  if (toPay > MAX_BACKPAY_LINES) throw new HttpsError("failed-precondition", `That is ${toPay} commission lines, too many to do in one go. Ask for help to split it.`);
  return lines;
}

/** Commission records + wallet credits + history + bell for back-paid lines. Returns the total credited. */
function writeBackpay(lines: UplineLine[], writes: Write[], patches: UserPatches, now: number, reason: string): number {
  let total = 0;
  for (const l of lines) {
    if (l.level === undefined || !l.toUserId || !l.fromUserId) continue;
    writes.push({
      ref: commissionRef(),
      data: {
        type: "level", level: l.level, toUserId: l.toUserId, toUserName: l.toUserName, fromUserId: l.fromUserId, fromUserName: l.fromName,
        placementId: l.placementId, placementAmount: l.capital, pct: l.pct, amount: l.amount,
        status: l.paid ? "paid" : "skipped", reason: l.paid ? reason : l.reason,
        backpay: true, schedOffsetMs: 0, createdAt: now, creditedAt: now,
      },
    });
    if (!l.paid || !l.amount) continue;
    total += l.amount;
    patches.credit(l.toUserId, l.amount);
    activity(writes, l.toUserId, {
      type: "referral-commission",
      title: `Level ${l.level} commission — ${l.fromName}`,
      subtitle: `${l.pct}% of ${peso(l.capital)} placement ${l.placementId}`,
      amount: l.amount, amountKind: "in",
    });
    notify(writes, l.toUserId, now, { type: "commission", title: `Level ${l.level} commission +${peso(l.amount)}`, body: `${l.fromName} placed ${peso(l.capital)} (${l.placementId}).`, amount: l.amount, planId: l.placementId });
  }
  return Math.round(total * 100) / 100;
}
const paidTotal = (lines: UplineLine[]) => Math.round(lines.reduce((s, l) => s + (l.paid && l.amount ? l.amount : 0), 0) * 100) / 100;

type FastStartLine = { toUserId: string; toUserName: string; tier: number; bonus: number; qualifying: number; paid: boolean; reason: string | null; fromUserId: string; fromName: string; placementId: string | null };
const fastStartTotal = (fs: FastStartLine[]) => fs.reduce((s, f) => s + (f.paid ? f.bonus : 0), 0);

/**
 * Fast-Start tiers `sponsor` has completed but was never paid. Normally the check
 * runs when a direct starts a plan; an admin moving people (Set upline) can
 * complete a tier without that, so these tools check here too. `extra` = a member
 * being attached to the sponsor who isn't stored under them yet. Reads only.
 */
async function fastStartDue(tx: Transaction, sponsor: Person, cfg: CompPlanConfig, from: Person, extra?: Person): Promise<FastStartLine[]> {
  if (!(cfg.fastStartDirects > 0 && cfg.fastStartTiers.length > 0)) return [];
  const ds = await tx.get(db.collection("users").where("referredByUserId", "==", sponsor.uid));
  const totals = ds.docs.filter((d) => d.id !== extra?.uid).map((d) => activeCapital(d.data() as UserDoc));
  if (extra) totals.push(activeCapital(extra.data));
  const paidTiers = sponsor.data.fastStart?.paidTiers ?? {};
  const active = !cfg.requireActiveFastStart || isActiveUpline(sponsor.data, cfg);
  const latest = [...(from.data.placements ?? [])].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
  const out: FastStartLine[] = [];
  for (const tier of cfg.fastStartTiers) {
    if (paidTiers[String(tier.minPlacement)]) continue;
    const qualifying = totals.filter((t) => t >= tier.minPlacement).length;
    if (qualifying < cfg.fastStartDirects) continue;
    out.push({
      toUserId: sponsor.uid, toUserName: displayName(sponsor.data, sponsor.uid), tier: tier.minPlacement, bonus: tier.bonus, qualifying,
      paid: active && tier.bonus > 0, reason: active ? null : `no active placement of ${peso(cfg.uplineMinActive)}`,
      fromUserId: from.uid, fromName: displayName(from.data, from.uid), placementId: latest?.id ?? null,
    });
  }
  return out;
}

/** Same records as a Fast-Start paid at activation: commission, wallet, paid-tier stamp, history, bell. */
function writeFastStart(fs: FastStartLine[], writes: Write[], patches: UserPatches, now: number, cfg: CompPlanConfig, reason: string): void {
  for (const f of fs) {
    if (!f.paid) continue;
    writes.push({
      ref: commissionRef(),
      data: {
        type: "fastStart", toUserId: f.toUserId, toUserName: f.toUserName, fromUserId: f.fromUserId, fromUserName: f.fromName,
        placementId: f.placementId, tier: f.tier, amount: f.bonus, status: "paid", reason, backpay: true,
        schedOffsetMs: 0, createdAt: now, creditedAt: now,
      },
    });
    patches.credit(f.toUserId, f.bonus);
    patches.set(f.toUserId, { [`fastStart.paidTiers.${f.tier}`]: now });
    activity(writes, f.toUserId, {
      type: "fast-start",
      title: `Fast-Start Bonus — ${peso(f.tier)} tier`,
      subtitle: `${cfg.fastStartDirects} direct referrals with ${peso(f.tier)}+ placed`,
      amount: f.bonus, amountKind: "in",
    });
    notify(writes, f.toUserId, now, {
      type: "fastStart",
      title: `Fast-Start Bonus +${peso(f.bonus)}`,
      body: `You now have ${cfg.fastStartDirects} direct referrals with ${peso(f.tier)} or more placed.`,
      amount: f.bonus,
    });
  }
}

/**
 * A member who forgot the referral link can be attached to their upline after
 * the fact. Optionally back-pays the six-level commissions that are now missing:
 * on the member's own placements AND on placements their downline already made
 * (those stopped at the member while they had no upline). Today's rates, no
 * event multipliers; the new upline's Fast-Start tiers are checked too (a tier
 * this move completes is paid, once). Only levels never recorded for
 * that placement, so nobody is paid twice. `dryRun` returns the lines without writing.
 */
export const adminSetUpline = onCall({ timeoutSeconds: 120 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const d = (request.data ?? {}) as { uid?: unknown; uplineUid?: unknown; backpay?: unknown; dryRun?: unknown; reason?: unknown };
  const uid = typeof d.uid === "string" ? d.uid : "";
  const uplineUid = typeof d.uplineUid === "string" ? d.uplineUid : "";
  const backpay = d.backpay === true;
  const dryRun = d.dryRun === true;
  const reason = typeof d.reason === "string" ? d.reason.trim().slice(0, 200) : "";
  if (!uid || !uplineUid) throw new HttpsError("invalid-argument", "Pick the member and the upline.");
  if (uid === uplineUid) throw new HttpsError("invalid-argument", "A member can't be their own upline.");
  const cfg = await loadCompPlan();
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const memberSnap = await tx.get(userRef(uid));
    if (!memberSnap.exists) throw new HttpsError("not-found", "Member not found.");
    const member = memberSnap.data() as UserDoc;
    const previous = member.referredByUserId ?? null;
    if (previous === uplineUid) throw new HttpsError("failed-precondition", "That member is already the upline. Use \"Check missing commissions\" instead.");

    // The new upline's own chain, which must not lead back to the member.
    const first = await tx.get(userRef(uplineUid));
    if (!first.exists) throw new HttpsError("not-found", "Upline not found.");
    const { chain, cursorEnd } = await chainFrom(tx, uplineUid, uid);
    if (cursorEnd === uid) throw new HttpsError("failed-precondition", `That would make a loop: ${displayName(chain[0]?.data, uplineUid)} is already in this member's downline.`);
    const uplines = chain.slice(0, cfg.referralLevels.length);
    const memberName = displayName(member, uid);
    const uplineName = displayName(chain[0]?.data, uplineUid);

    const lines = backpay ? await missingLevelLines(tx, uid, member, uplines, cfg) : [];
    // Joining the new upline may complete one of their Fast-Start tiers.
    const fastStart = backpay && chain[0] ? await fastStartDue(tx, chain[0], cfg, { uid, data: member }, { uid, data: member }) : [];
    const due = Math.round((paidTotal(lines) + fastStartTotal(fastStart)) * 100) / 100;
    if (dryRun) return { ok: true, dryRun: true, previous, uplineName, lines, fastStart, total: due, chain: uplines.map((u) => ({ uid: u.uid, name: displayName(u.data, u.uid) })) };

    const writes: Write[] = [];
    const patches = new UserPatches();
    patches.set(uid, { referredByUserId: uplineUid, uplineHistory: FieldValue.arrayUnion({ from: previous, to: uplineUid, at: now, by: adminUid, reason }) });
    writeFastStart(fastStart, writes, patches, now, cfg, "upline set by admin");
    const total = Math.round((writeBackpay(lines, writes, patches, now, "upline set by admin") + fastStartTotal(fastStart)) * 100) / 100;
    notify(writes, uid, now, { type: "upline", title: `Your upline is now ${uplineName}`, body: "Set by the admin. Message the admin if this is not right." });
    notify(writes, uplineUid, now, { type: "team", title: `${memberName} is now in your team`, body: total > 0 ? `Added by the admin · ${peso(total)} in commissions credited to your team.` : "Added by the admin." });
    writes.push({
      ref: db.collection("admin_audit").doc(),
      data: {
        type: "upline_set", uid, userName: memberName, title: `Upline set for ${memberName}: ${uplineName}`,
        subtitle: `${previous ? `was ${displayName(chain.find((c) => c.uid === previous)?.data, previous)}` : "had none"}${total > 0 ? ` · back-paid ${peso(total)}` : ""}${reason ? ` · ${reason}` : ""}`,
        before: previous, after: uplineUid, backpaid: total, by: adminUid, at: now,
        ...(fastStart.length ? { fastStart: fastStart.map((f) => ({ to: f.toUserName, tier: f.tier, bonus: f.bonus, paid: f.paid })) } : {}),
      },
    });
    patches.flush(tx);
    for (const w of writes) tx.set(w.ref, w.data);
    return { ok: true, previous, uplineName, lines, fastStart, total };
  });
});

/**
 * For a member whose upline is already set: pay the commission levels that are
 * still missing (same rules as the back-pay above), e.g. their downline placed
 * before the upline was set. `dryRun` previews; running it twice pays nothing.
 */
export const adminPayMissingCommissions = onCall({ timeoutSeconds: 120 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const d = (request.data ?? {}) as { uid?: unknown; dryRun?: unknown; reason?: unknown };
  const uid = typeof d.uid === "string" ? d.uid : "";
  const dryRun = d.dryRun === true;
  const reason = typeof d.reason === "string" ? d.reason.trim().slice(0, 200) : "";
  if (!uid) throw new HttpsError("invalid-argument", "Pick the member.");
  const cfg = await loadCompPlan();
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const memberSnap = await tx.get(userRef(uid));
    if (!memberSnap.exists) throw new HttpsError("not-found", "Member not found.");
    const member = memberSnap.data() as UserDoc;
    if (!member.referredByUserId) throw new HttpsError("failed-precondition", "This member has no upline yet. Set one first.");
    const { chain } = await chainFrom(tx, member.referredByUserId, uid);
    const uplines = chain.slice(0, cfg.referralLevels.length);
    const lines = (await missingLevelLines(tx, uid, member, uplines, cfg)).filter((l) => !l.skipped);
    const uplineName = displayName(chain[0]?.data, member.referredByUserId);
    // Fast-Start tiers never paid: the upline's (this member counts for them) and the member's own.
    const self: Person = { uid, data: member };
    const fastStart = [
      ...(chain[0] ? await fastStartDue(tx, chain[0], cfg, self) : []),
      ...(await fastStartDue(tx, self, cfg, self)),
    ];
    const due = Math.round((paidTotal(lines) + fastStartTotal(fastStart)) * 100) / 100;
    if (dryRun) return { ok: true, dryRun: true, previous: member.referredByUserId, uplineName, lines, fastStart, total: due, chain: uplines.map((u) => ({ uid: u.uid, name: displayName(u.data, u.uid) })) };
    if (!lines.some((l) => l.level !== undefined) && !fastStart.some((f) => f.paid)) return { ok: true, previous: member.referredByUserId, uplineName, lines, fastStart, total: 0 };

    const writes: Write[] = [];
    const patches = new UserPatches();
    writeFastStart(fastStart, writes, patches, now, cfg, "Fast-Start paid by admin (missed)");
    const total = Math.round((writeBackpay(lines, writes, patches, now, "missing commission paid by admin") + fastStartTotal(fastStart)) * 100) / 100;
    const memberName = displayName(member, uid);
    writes.push({
      ref: db.collection("admin_audit").doc(),
      data: {
        type: "missing_commissions_paid", uid, userName: memberName, title: `Missing commissions paid: ${memberName}'s team`,
        subtitle: `${peso(total)} to ${new Set([...lines.filter((l) => l.paid).map((l) => l.toUserId), ...fastStart.filter((f) => f.paid).map((f) => f.toUserId)]).size} people${fastStart.some((f) => f.paid) ? " (incl. Fast-Start)" : ""}${reason ? ` · ${reason}` : ""}`,
        lines: lines.map((l) => ({ placementId: l.placementId, from: l.fromName, level: l.level, to: l.toUserName, amount: l.amount, paid: l.paid })),
        ...(fastStart.length ? { fastStart: fastStart.map((f) => ({ to: f.toUserName, tier: f.tier, bonus: f.bonus, paid: f.paid })) } : {}),
        backpaid: total, by: adminUid, at: now,
      },
    });
    patches.flush(tx);
    for (const w of writes) tx.set(w.ref, w.data);
    return { ok: true, previous: member.referredByUserId, uplineName, lines, fastStart, total };
  });
});

// ============================================================================
// Admin: cancel ONE active placement (e.g. the same payment approved twice)
// ============================================================================

type CancelArgs = {
  userId?: string;
  placementId?: string;
  /** false/absent = preview only: work out every amount, change nothing. */
  confirm?: boolean;
  /** Must equal placementId when confirming. */
  confirmId?: string;
  /** "remove" = as if it never happened · "reverse" = keep history, add one "Placement reversed" line each. */
  history?: "remove" | "reverse";
  /** "full" = take everything, a wallet may go below zero · "available" = take only what is in the wallet. */
  shortfall?: "full" | "available";
  notifyMember?: boolean;
  notifyUplines?: boolean;
  reason?: string;
};

type CancelLine = {
  uid: string;
  name: string;
  /** "member" for the plan's owner, else what this person was paid ("Level 2", "Fast-Start"). */
  role: string;
  /** Net wallet change if taken in full: negative = taken back, positive = returned (wallet reinvest). */
  due: number;
  wallet: number;
  /** What actually moves with the chosen shortfall rule. */
  change: number;
  writtenOff: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Undoes everything one ACTIVE placement caused, in one transaction:
 *   member   the plan goes (no more payouts, no capital or Locked-In Bonus at the
 *            end, so no Leadership Bonus either); payouts already credited are
 *            taken back; a wallet reinvest gets its capital back.
 *   uplines  six-level commissions and any Fast-Start Bonus it paid are taken back
 *            (the Fast-Start tier is re-opened, as adminResetMember does).
 *   records  commissions deleted or marked "reversed"; the request is marked
 *            "cancelled"; event slots released; test clock dropped; Masterlist
 *            rebuilt; admin_audit gets the reason. History is either removed or
 *            kept with one "Placement reversed" adjustment line per person.
 * The same code runs as a preview (confirm false) so the admin sees the exact
 * amounts first. A finished plan can't be cancelled: it already returned capital.
 */
export const adminCancelPlacement = onCall({ timeoutSeconds: 120 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const adminUid = request.auth.uid;
  await assertAdmin(adminUid);
  const a = (request.data ?? {}) as CancelArgs;
  const userId = typeof a.userId === "string" ? a.userId : "";
  const placementId = typeof a.placementId === "string" ? a.placementId : "";
  if (!userId || !placementId) throw new HttpsError("invalid-argument", "userId and placementId are required.");
  const confirm = a.confirm === true;
  const history = a.history === "reverse" ? "reverse" : "remove";
  const shortfall = a.shortfall === "available" ? "available" : "full";
  const reason = typeof a.reason === "string" ? a.reason.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  if (confirm) {
    if (a.confirmId?.trim().toUpperCase() !== placementId) throw new HttpsError("invalid-argument", `Type ${placementId} to confirm.`);
    if (reason.length < 3) throw new HttpsError("invalid-argument", "Write a reason.");
  }
  const now = Date.now();

  const out = await db.runTransaction(async (tx) => {
    // ---------- reads ----------
    const memberSnap = await tx.get(userRef(userId));
    if (!memberSnap.exists) throw new HttpsError("not-found", "Member not found.");
    const member = memberSnap.data() as UserDoc;
    const p = (member.placements ?? []).find((x) => x.id === placementId);
    if (!p) {
      const done = (member.completedPlacements ?? []).some((x) => x.id === placementId);
      throw new HttpsError(
        "failed-precondition",
        done ? `${placementId} has finished and returned its capital, so it can't be cancelled here.` : `${placementId} is not an active plan of this member. It may already be cancelled.`,
      );
    }
    const memberName = displayName(member, userId);

    const commSnap = await tx.get(db.collection("commissions").where("placementId", "==", placementId));
    const comms = commSnap.docs
      .map((d) => ({ ref: d.ref, ...(d.data() as { type: string; level?: number; tier?: number; toUserId: string; fromUserId?: string; amount: number; status: string }) }))
      .filter((c) => c.fromUserId === userId && c.type !== "leadership");

    const others = [...new Set(comms.map((c) => c.toUserId))].filter((u) => u !== userId);
    const otherSnaps = await Promise.all(others.map((u) => tx.get(userRef(u))));
    const docs = new Map<string, UserDoc | null>([[userId, member]]);
    others.forEach((u, i) => docs.set(u, otherSnaps[i].exists ? (otherSnaps[i].data() as UserDoc) : null));

    const reqRef = p.requestId ? db.collection("plan_requests").doc(p.requestId) : null;
    const reqSnap = reqRef ? await tx.get(reqRef) : null;

    let claim: { ref: DocumentReference; slots: number; status: string } | null = null;
    if (p.event?.id) {
      const cs = await tx.get(db.collection("events").doc(p.event.id).collection("claims").where("placementId", "==", placementId).limit(1));
      if (!cs.empty) {
        const c = cs.docs[0].data() as EventClaim;
        claim = { ref: cs.docs[0].ref, slots: c.slots ?? p.event.slots, status: c.status };
      }
    }
    const clockRef = db.collection("test_clocks").doc(userId);
    const clockSnap = await tx.get(clockRef);

    // What each person's history holds for this plan (removed only with history "remove").
    const owners = [userId, ...others.filter((u) => docs.get(u))];
    const actSnaps = await Promise.all(owners.map((u) => tx.get(userRef(u).collection("activity").where("planId", "==", placementId))));

    // ---------- compute ----------
    const lines = new Map<string, CancelLine>();
    const line = (uid: string, role: string) => {
      let l = lines.get(uid);
      if (!l) {
        const d = docs.get(uid);
        l = { uid, name: displayName(d ?? undefined, uid), role, due: 0, wallet: round2(Number(d?.balances?.wallet ?? 0) || 0), change: 0, writtenOff: 0 };
        lines.set(uid, l);
      } else if (!l.role.includes(role)) l.role += ` + ${role}`;
      return l;
    };
    const m = line(userId, "member");
    m.due -= p.totalPaid ?? 0;
    if (p.source === "wallet") m.due += p.capital; // it was paid from the wallet: give it back
    const fastStartTiers = new Map<string, string[]>();
    for (const c of comms) {
      if (c.status !== "paid" || !(c.amount > 0) || !docs.get(c.toUserId)) continue;
      line(c.toUserId, c.type === "level" ? `Level ${c.level}` : "Fast-Start").due -= c.amount;
      if (c.type === "fastStart" && c.tier !== undefined) fastStartTiers.set(c.toUserId, [...(fastStartTiers.get(c.toUserId) ?? []), String(c.tier)]);
    }
    for (const l of lines.values()) {
      l.due = round2(l.due);
      l.change = round2(l.due >= 0 || shortfall === "full" ? l.due : -Math.min(-l.due, Math.max(0, l.wallet)));
      l.writtenOff = round2(l.change - l.due);
    }
    const all = [...lines.values()];
    const preview = {
      placement: {
        id: p.id, capital: p.capital, termMonths: p.termMonths, startedAt: p.startedAt, cyclesPaid: p.cyclesPaid, cycles: p.cycles,
        totalPaid: p.totalPaid ?? 0, source: p.source ?? null, event: p.event?.name ?? null,
      },
      memberName,
      request: reqSnap?.exists
        ? { id: reqSnap.id, method: String(reqSnap.data()?.methodLabel ?? ""), reference: String(reqSnap.data()?.referenceNumber ?? ""), createdAt: Number(reqSnap.data()?.createdAt) || 0 }
        : null,
      lines: all,
      takenBack: round2(all.reduce((s, l) => s + Math.min(0, l.change), 0)),
      returned: round2(all.reduce((s, l) => s + Math.max(0, l.change), 0)),
      writtenOff: round2(all.reduce((s, l) => s + l.writtenOff, 0)),
      historyRows: actSnaps.reduce((s, x) => s + x.size, 0),
      skippedRecords: comms.filter((c) => c.status !== "paid").length,
    };
    if (!confirm) return { ...preview, owners };

    // ---------- writes ----------
    const writes: Write[] = [];
    const patches = new UserPatches();
    patches.set(userId, { placements: (member.placements ?? []).filter((x) => x.id !== placementId) });
    for (const l of all) if (l.change !== 0) patches.credit(l.uid, l.change);
    for (const [uid, tiers] of fastStartTiers) for (const t of tiers) patches.set(uid, { [`fastStart.paidTiers.${t}`]: FieldValue.delete() });

    for (const c of comms) {
      if (history === "remove") tx.delete(c.ref);
      else tx.update(c.ref, { status: "reversed", reason: "Placement cancelled", reversedAt: now, reversedBy: adminUid, previousStatus: c.status });
    }
    if (history === "remove") {
      for (const s of actSnaps) for (const d of s.docs) tx.delete(d.ref);
    } else {
      for (const l of all) {
        if (l.change === 0) continue;
        writes.push({
          ref: activityRef(l.uid),
          data: {
            type: "wallet-adjustment",
            title: "Placement reversed",
            subtitle: l.uid === userId ? `${placementId} was cancelled` : `${placementId} from ${memberName} was cancelled`,
            amount: Math.abs(l.change),
            amountKind: l.change < 0 ? "out" : "in",
            tag: "Placement reversed",
            at: FieldValue.serverTimestamp(),
          },
        });
      }
    }

    const moneyText = (l: CancelLine) =>
      l.change < 0 ? `${peso(-l.change)} was taken back from your wallet.` : l.change > 0 ? `${peso(l.change)} was returned to your wallet.` : "";
    if (a.notifyMember) {
      notify(writes, userId, now, {
        type: "placement",
        title: `${placementId} was cancelled`,
        body: `This plan has stopped and will not pay out. ${moneyText(m)}`.trim(),
        ...(m.change ? { amount: Math.abs(m.change) } : {}),
      });
    }
    if (a.notifyUplines) {
      for (const l of all) {
        if (l.uid === userId || l.change === 0) continue;
        notify(writes, l.uid, now, {
          type: "commission",
          title: `${placementId} from ${memberName} was cancelled`,
          body: `The commission from this plan was reversed. ${moneyText(l)}`.trim(),
          amount: Math.abs(l.change),
        });
      }
    }

    if (reqRef && reqSnap?.exists) tx.update(reqRef, { status: "cancelled", cancelledAt: now, cancelledBy: adminUid, cancelReason: reason });
    if (claim && claim.status === "active" && p.event?.id) {
      tx.update(claim.ref, { status: "released", releasedAt: now, cancelledPlacement: true });
      tx.update(db.collection("events").doc(p.event.id), { "slot.taken": FieldValue.increment(-claim.slots) });
    }
    if (clockSnap.exists) {
      const clocks = { ...((clockSnap.data() as TestClock).clocks ?? {}) };
      if (clocks[placementId]) {
        delete clocks[placementId];
        if (Object.keys(clocks).length === 0) tx.delete(clockRef);
        else tx.update(clockRef, { clocks });
      }
    }
    tx.set(db.doc("masterlist_meta/state"), { dirty: true, dirtyAt: now }, { merge: true });
    const people = all.filter((l) => l.change < 0).length;
    tx.set(db.collection("admin_audit").doc(), {
      type: "placement_cancelled",
      uid: userId,
      userName: memberName,
      placementId,
      capital: p.capital,
      termMonths: p.termMonths,
      requestId: p.requestId ?? null,
      history,
      shortfall,
      lines: all,
      takenBack: preview.takenBack,
      returned: preview.returned,
      writtenOff: preview.writtenOff,
      notifiedMember: !!a.notifyMember,
      notifiedUplines: !!a.notifyUplines,
      reason,
      title: `${placementId} cancelled for ${memberName}`,
      subtitle: `${peso(-preview.takenBack)} taken back from ${people} ${people === 1 ? "person" : "people"}${preview.writtenOff ? ` · ${peso(preview.writtenOff)} written off` : ""} · ${reason}`,
      by: adminUid,
      at: now,
    });

    patches.flush(tx);
    for (const w of writes) tx.set(w.ref, w.data);
    return { ...preview, owners };
  });

  const { owners, ...result } = out;
  if (!confirm) return { ok: true, preview: true, ...result };

  // Bell notices tied to the plan go too when its history is removed (outside the
  // transaction: there can be one per day of the plan). The cancel notices carry no planId.
  let notificationsRemoved = 0;
  if (history === "remove") {
    const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
    for (const uid of owners) {
      const s = await userRef(uid).collection("notifications").where("planId", "==", placementId).get();
      for (const d of s.docs) ops.push((b) => b.delete(d.ref));
    }
    notificationsRemoved = ops.length;
    try {
      await commitInChunks(ops);
    } catch (err) {
      logger.error("cancel placement: notification cleanup failed", err);
    }
  }
  return { ok: true, preview: false, ...result, notificationsRemoved };
});
