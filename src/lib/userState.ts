import { hasStaffWord } from "@/lib/authErrors";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  updateDoc,
  type Firestore,
  type Unsubscribe,
} from "firebase/firestore";
import { createReferralClaim, type ReferralPlanConfig } from "./referrals";
import type { Placement, CompletedPlacement } from "./compplan";

export type StoredActivePlan = {
  id: string;
  planId: string;
  capital: number;
  startedAt: number; // unix ms
  completedAt?: number;
  // Snapshot of the plan template's terms at activation time, so completion
  // never depends on the template still existing (it can be edited/deleted).
  dailyRate?: number; // percent
  durationDays?: number;
  planName?: string;
  source?: "reinvest";
  daysCredited?: number;
};

export type CompletedPlan = StoredActivePlan & {
  completedAt: number;
  vaultCredited: number;
  capitalReturned: number;
};

/** Investor's own account where approved withdrawals are sent. */
export type PayoutMethod = {
  type: "gotyme" | "gcash" | "bankTransfer";
  accountName: string;
  accountNumber: string;
  bankName?: string;
  updatedAt: number;
};

/** One-level affiliate referral wallet — buckets that a referrer's earnings
 *  flow through. Only `available` can be moved to the main wallet. Pending &
 *  locked are held until an admin approves / the clearing period passes. */
export type ReferralWallet = {
  available: number;
  pending: number;
  locked: number;
  totalEarned: number;
  totalWithdrawn: number;
};

export const EMPTY_REFERRAL_WALLET: ReferralWallet = {
  available: 0,
  pending: 0,
  locked: 0,
  totalEarned: 0,
  totalWithdrawn: 0,
};

export type UserState = {
  profile: {
    name: string;
    email: string;
    joinedAt: number;
    demoSeeded: boolean;
    /** Profile picture (Storage download URL); null/absent = initials. */
    photoURL?: string | null;
    photoUpdatedAt?: number;
  };
  balances: {
    wallet: number;
    vault: number;
    vaultLockStartedAt: number | null;
    /** When the vault was last compounded by the scheduled job. */
    vaultLastCompoundedAt?: number | null;
  };
  activePlans: StoredActivePlan[];
  completedPlans?: CompletedPlan[];
  /** Where approved withdrawals are paid out. Set by the investor on /withdrawals. */
  payoutMethod?: PayoutMethod;
  /** Set by the server when the welcome message was placed in their chat; cleared from view once seen. */
  welcomeSentAt?: number;
  welcomeSeenAt?: number;
  /** Admin role — set manually in Firestore console. Defaults false on seed. */
  isAdmin?: boolean;
  /** This user's unique affiliate code (also shared as ?ref=CODE). Backfilled
   *  on first visit to /referrals for accounts created before the feature. */
  referralCode?: string;
  /** uid of the user who referred this account, captured once at signup. */
  referredByUserId?: string;
  /** Referrer earnings buckets. Defaults to zeros for older accounts. */
  referralWallet?: ReferralWallet;
  /** Compensation plan: active placements (written by Cloud Functions). */
  placements?: Placement[];
  completedPlacements?: CompletedPlacement[];
  /** Fast-Start tiers already paid, keyed by tier minPlacement → paid-at ms. */
  fastStart?: { paidTiers?: Record<string, number> };
};

/** Kept for backwards compatibility; new sign-ups now start with zero balance. */
export const STARTER_BALANCE = 0;

export function createStarterState(name: string, email: string): UserState {
  const now = Date.now();
  return {
    profile: { name, email, joinedAt: now, demoSeeded: true },
    balances: { wallet: 0, vault: 0, vaultLockStartedAt: null },
    activePlans: [],
    completedPlans: [],
    isAdmin: false,
    referralWallet: { ...EMPTY_REFERRAL_WALLET },
  };
}

/**
 * Create the member's starter record if it doesn't exist yet. Atomic, because
 * at sign-up this runs twice at once (the auth listener and signUp() itself):
 * a plain get + set let both writes through, and the second one was refused
 * by the rules — the member saw "insufficient permissions" and the name they
 * typed was lost (the listener fires before the display name is set). The
 * loser now only fills in a missing or fallback name.
 */
export async function ensureUserDoc(
  db: Firestore,
  uid: string,
  name: string,
  email: string
): Promise<void> {
  const ref = doc(db, "users", uid);
  const fallbackName = hasStaffWord(email.split("@")[0]) ? "Investor" : email.split("@")[0];
  // Staff titles are refused by the rules; fall back so the record still gets made (renamable in Profile).
  const typed = hasStaffWord(name) ? "" : name.trim();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) {
      tx.set(ref, createStarterState(typed || fallbackName, email));
      return;
    }
    const current = String((snap.data() as UserState).profile?.name ?? "").trim();
    const isFallback = !current || current === fallbackName || current === "Investor";
    if (isFallback && typed && typed !== current && typed !== fallbackName) {
      tx.update(ref, { "profile.name": typed });
    }
  });
}

export function subscribeToUserState(
  db: Firestore,
  uid: string,
  cb: (state: UserState | null) => void
): Unsubscribe {
  const ref = doc(db, "users", uid);
  return onSnapshot(
    ref,
    (snap) => cb(snap.exists() ? (snap.data() as UserState) : null),
    (err) => {
      console.error("user state subscription error", err);
      cb(null);
    }
  );
}

// Day computed from plan start time (real wall-clock days elapsed).
export function getDayProgress(plan: StoredActivePlan, planDurationDays: number): number {
  const elapsed = Math.floor((Date.now() - plan.startedAt) / 86_400_000);
  return Math.min(planDurationDays, Math.max(1, elapsed + 1));
}

// Derived helpers (pure — take plans + templates, return numbers)
export type PlanTemplate = {
  id: string;
  durationDays: number;
  dailyRate: number; // percent
};

export function computeDeployed(activePlans: StoredActivePlan[]) {
  return activePlans.reduce((sum, p) => sum + p.capital, 0);
}

export function computeDailyIncome(
  activePlans: StoredActivePlan[],
  templates: PlanTemplate[]
) {
  return activePlans.reduce((sum, p) => {
    const rate = p.dailyRate ?? templates.find((t) => t.id === p.planId)?.dailyRate;
    if (rate == null) return sum;
    return sum + p.capital * (rate / 100);
  }, 0);
}

export function computePendingVaultCredits(
  activePlans: StoredActivePlan[],
  templates: PlanTemplate[]
) {
  return activePlans.reduce((sum, p) => {
    const tpl = templates.find((t) => t.id === p.planId);
    const rate = p.dailyRate ?? tpl?.dailyRate;
    const duration = p.durationDays ?? tpl?.durationDays;
    if (rate == null || duration == null) return sum;
    return sum + p.capital * (rate / 100) * duration;
  }, 0);
}

export function computeVaultLockDay(vaultLockStartedAt: number | null): number {
  if (!vaultLockStartedAt) return 0;
  const elapsed = Math.floor((Date.now() - vaultLockStartedAt) / 86_400_000);
  return Math.max(0, Math.min(365, elapsed));
}

export function userActivityRef(db: Firestore, uid: string) {
  return collection(db, "users", uid, "activity");
}

export { serverTimestamp };

// ===== Write helpers =====

async function logActivity(
  db: Firestore,
  uid: string,
  event: {
    type: string;
    title: string;
    subtitle: string;
    amount?: number;
    amountKind?: "in" | "out" | "neutral";
  }
) {
  await addDoc(userActivityRef(db, uid), {
    ...event,
    at: serverTimestamp(),
  });
}

/**
 * Add funds to wallet. Used by the Top-up panel on /wallet. Simulated —
 * in production this would route through a payment gateway and only credit
 * the wallet on payment confirmation.
 */
export async function topUpWallet(
  db: Firestore,
  uid: string,
  amount: number
): Promise<void> {
  if (amount <= 0) throw new Error("Amount must be greater than zero");
  const ref = doc(db, "users", uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("User document not found");
  const cur = snap.data() as UserState;
  await updateDoc(ref, {
    "balances.wallet": (cur.balances.wallet ?? 0) + amount,
  });
  await logActivity(db, uid, {
    type: "deposit",
    title: "Wallet topped up",
    subtitle: "Deposit",
    amount,
    amountKind: "in",
  });
}

export async function withdrawFromWallet(
  db: Firestore,
  uid: string,
  amount: number
): Promise<void> {
  const ref = doc(db, "users", uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("User document not found");
  const cur = snap.data() as UserState;
  if (cur.balances.wallet < amount) throw new Error("Insufficient wallet balance");

  await updateDoc(ref, {
    "balances.wallet": cur.balances.wallet - amount,
  });
  await logActivity(db, uid, {
    type: "withdrawal",
    title: "Withdrawal approved",
    subtitle: "To bank ····3421",
    amount,
    amountKind: "out",
  });
}

/**
 * Admin-only: fast-forward a user's active plan to completion. Credits any
 * remaining uncredited daily earnings to the wallet, returns the capital,
 * and moves the plan from activePlans → completedPlans.
 */
export async function completePlanForUser(
  db: Firestore,
  userId: string,
  planInstanceId: string,
  planRate: number,
  planDuration: number,
  planName: string
): Promise<void> {
  const ref = doc(db, "users", userId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("User not found");
    const cur = snap.data() as UserState;

    const plan = cur.activePlans?.find((p) => p.id === planInstanceId);
    if (!plan) throw new Error("Plan not found in active list");

    const daysCredited = plan.daysCredited ?? 0;
    const remainingDays = planDuration - daysCredited;
    const dailyEarning = plan.capital * (planRate / 100);
    const remainingEarnings = remainingDays > 0 ? dailyEarning * remainingDays : 0;
    const totalEarnings = dailyEarning * planDuration;

    const completed: CompletedPlan = {
      ...plan,
      completedAt: Date.now(),
      vaultCredited: totalEarnings,
      capitalReturned: plan.capital,
    };

    const walletAdd = plan.capital + remainingEarnings;
    const updates: Record<string, unknown> = {
      activePlans: cur.activePlans.filter((p) => p.id !== planInstanceId),
      completedPlans: [...(cur.completedPlans ?? []), completed],
      "balances.wallet": (cur.balances.wallet ?? 0) + walletAdd,
    };

    tx.update(ref, updates);
    tx.set(doc(userActivityRef(db, userId)), {
      type: "plan-complete",
      title: `Plan completed — ${planName}`,
      subtitle: `Capital ${plan.capital.toLocaleString()} + earnings ${totalEarnings.toLocaleString()} returned`,
      amount: walletAdd,
      amountKind: "in",
      at: serverTimestamp(),
    });
  });
}

/**
 * Admin-only testing tool: fast-forward a user's clock by `days`. Rewinds the
 * vault compounding anchor and every active plan's start date, so the next
 * maintenance run compounds the vault by `days` more days and completes any
 * plans whose term has now elapsed. Produces the normal maintenance activity
 * entries (no special "test" labelling).
 */
export async function advanceUserByDays(db: Firestore, userId: string, days: number): Promise<void> {
  if (days <= 0) return;
  const ref = doc(db, "users", userId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("User not found");
  const cur = snap.data() as UserState;
  const shift = days * 86_400_000;
  const updates: Record<string, unknown> = {};

  // Rewind the compounding clock so maintenance compounds N more days.
  const lc = cur.balances?.vaultLastCompoundedAt ?? null;
  if (lc) updates["balances.vaultLastCompoundedAt"] = lc - shift;
  else if ((cur.balances?.vault ?? 0) > 0) updates["balances.vaultLastCompoundedAt"] = Date.now() - shift;

  // Rewind the lock clock so the vault's "Day X of 365 / % complete / unlock
  // date" all advance too.
  const lockStart = cur.balances?.vaultLockStartedAt ?? null;
  if (lockStart) updates["balances.vaultLockStartedAt"] = lockStart - shift;

  if (cur.activePlans?.length) {
    updates["activePlans"] = cur.activePlans.map((p) => ({ ...p, startedAt: p.startedAt - shift }));
  }

  if (Object.keys(updates).length) await updateDoc(ref, updates);
}

export async function activatePlanFor(
  db: Firestore,
  uid: string,
  planId: string,
  planName: string,
  capital: number,
  planRate?: number,
  planDuration?: number,
  referral?: ReferralPlanConfig
): Promise<void> {
  const ref = doc(db, "users", uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("User document not found");
  const cur = snap.data() as UserState;

  const newPlan: StoredActivePlan = {
    id: `${Date.now()}-${planId}`,
    planId,
    capital,
    startedAt: Date.now(),
    planName,
    ...(planRate != null ? { dailyRate: planRate } : {}),
    ...(planDuration != null ? { durationDays: planDuration } : {}),
  };

  const updates: Record<string, unknown> = {
    activePlans: [...cur.activePlans, newPlan],
  };

  // Anchor the 365-day vault lock to the first ever activation.
  if (!cur.balances.vaultLockStartedAt) {
    updates["balances.vaultLockStartedAt"] = Date.now();
  }

  await updateDoc(ref, updates);
  await logActivity(db, uid, {
    type: "plan-activate",
    title: `Plan activated — ${planName}`,
    subtitle: `Capital ${capital.toLocaleString()} · ${planRate ?? 0}% daily for ${planDuration ?? 0} days`,
    amount: capital,
    amountKind: "out",
  });

  // One-level referral: if this user was referred and the plan pays a referral
  // bonus, file a claim. A Cloud Function (admin SDK) validates it and credits
  // the referrer — the referred user can't write the referrer's doc directly.
  if (cur.referredByUserId && referral?.referralEnabled) {
    try {
      await createReferralClaim(db, {
        referrerUserId: cur.referredByUserId,
        referredUserId: uid,
        referredUserName: cur.profile?.name ?? "",
        planId,
        planName,
        planActivationId: newPlan.id,
        planAmount: capital,
        config: referral,
      });
    } catch (err) {
      // Never fail the activation because of a referral bookkeeping hiccup.
      console.error("referral claim write failed", err);
    }
  }
}

export async function reinvestFromWallet(
  db: Firestore,
  uid: string,
  planId: string,
  planName: string,
  capital: number,
  planRate?: number,
  planDuration?: number
): Promise<void> {
  if (capital <= 0) throw new Error("Amount must be greater than zero");
  const ref = doc(db, "users", uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("User document not found");
  const cur = snap.data() as UserState;

  const wallet = cur.balances.wallet ?? 0;
  if (capital > wallet) throw new Error("Insufficient wallet balance");

  const newPlan: StoredActivePlan = {
    id: `${Date.now()}-${planId}`,
    planId,
    capital,
    startedAt: Date.now(),
    planName,
    source: "reinvest",
    ...(planRate != null ? { dailyRate: planRate } : {}),
    ...(planDuration != null ? { durationDays: planDuration } : {}),
  };

  const updates: Record<string, unknown> = {
    activePlans: [...cur.activePlans, newPlan],
    "balances.wallet": wallet - capital,
  };

  if (!cur.balances.vaultLockStartedAt) {
    updates["balances.vaultLockStartedAt"] = Date.now();
  }

  await updateDoc(ref, updates);
  await logActivity(db, uid, {
    type: "reinvest",
    title: `Reinvested — ${planName}`,
    subtitle: `₱${capital.toLocaleString()} from wallet · ${planRate ?? 0}% daily for ${planDuration ?? 0} days`,
    amount: capital,
    amountKind: "out",
  });
}
