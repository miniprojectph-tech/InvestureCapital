"use client";

import {
  collection,
  collectionGroup,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
  type Query,
  type QuerySnapshot,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { getFirebase } from "./firebase";
import type { UserState } from "./userState";
import type { Placement, CompletedPlacement } from "./compplan";

export type InvestorRow = {
  uid: string;
  name: string;
  email: string;
  wallet: number;
  /** Locked-In Bonuses still to be paid on active placements. */
  bonusesDue: number;
  /** Capital currently placed. */
  deployed: number;
  activePlansCount: number;
  completedPlansCount: number;
  totalEarned: number;
  joinedAt: number;
  isAdmin: boolean;
  /** The upline (sponsor) uid, if any. */
  referredByUserId?: string;
  /** Payout account number (the GCash number for GCash). */
  payoutNumber?: string;
  payoutType?: string;
  /** Capital ever placed (active + finished plans). */
  totalPlaced?: number;
  /** Scheduled end of the most recently finished plan. */
  lastFinishedAt?: number;
  /** Plans from the old system (before the Sep 15, 2026 switch) still on the record. */
  legacyPlans?: number;
  /** Money still in the retired Future Growth Vault. */
  legacyVault?: number;
};

export type AdminAggregate = {
  totalInvestors: number;
  totalWallet: number;
  totalBonusesDue: number;
  totalDeployed: number;
  totalActivePlans: number;
};

/**
 * Every investor, newest first, read in pages of 500 so no member is ever left
 * out (a fixed cap once hid the oldest 203 of 703 accounts from admin search).
 * Accounts with no join date are added at the end. Requires admin role.
 */
export async function listInvestors(db: Firestore): Promise<InvestorRow[]> {
  const PAGE = 500;
  const docs: QueryDocumentSnapshot[] = [];
  let after: QueryDocumentSnapshot | null = null;
  for (;;) {
    const q: Query = after
      ? query(collection(db, "users"), orderBy("profile.joinedAt", "desc"), startAfter(after), limit(PAGE))
      : query(collection(db, "users"), orderBy("profile.joinedAt", "desc"), limit(PAGE));
    const snap: QuerySnapshot = await getDocs(q);
    docs.push(...snap.docs);
    if (snap.docs.length < PAGE) break;
    after = snap.docs[snap.docs.length - 1];
  }
  // orderBy skips records without profile.joinedAt — fetch the full set only if some are missing.
  const seen = new Set(docs.map((d) => d.id));
  const total = await getCountFromServer(collection(db, "users")).then((c) => c.data().count).catch(() => docs.length);
  if (total > docs.length) {
    const all = await getDocs(collection(db, "users"));
    for (const d of all.docs) if (!seen.has(d.id)) docs.push(d);
  }
  return docs.map((d) => {
    const data = d.data() as UserState;
    const placements = data.placements ?? [];
    const completed = data.completedPlacements ?? [];
    return {
      uid: d.id,
      name: data.profile?.name ?? "—",
      email: data.profile?.email ?? "",
      wallet: data.balances?.wallet ?? 0,
      bonusesDue: placements.reduce((s, p) => s + p.lockedBonus, 0),
      deployed: placements.reduce((s, p) => s + p.capital, 0),
      activePlansCount: placements.length,
      completedPlansCount: completed.length,
      totalEarned:
        placements.reduce((s, p) => s + (p.totalPaid ?? 0), 0) +
        completed.reduce((s, p) => s + (p.totalPaid ?? 0) + (p.lockedBonusPaid ?? 0), 0),
      joinedAt: data.profile?.joinedAt ?? 0,
      isAdmin: data.isAdmin === true,
      referredByUserId: typeof data.referredByUserId === "string" ? data.referredByUserId : undefined,
      payoutNumber: data.payoutMethod?.accountNumber || undefined,
      payoutType: data.payoutMethod?.type || undefined,
      totalPlaced: placements.reduce((s, p) => s + (p.capital ?? 0), 0) + completed.reduce((s, p) => s + (p.capital ?? 0), 0),
      lastFinishedAt: completed.length ? Math.max(...completed.map((p) => (p as CompletedPlacement).completedAt ?? 0)) || undefined : undefined,
      legacyPlans: (data.activePlans?.length ?? 0) + (data.completedPlans?.length ?? 0) || undefined,
      legacyVault: (data.balances?.vault ?? 0) > 0 ? data.balances.vault : undefined,
    };
  });
}

export function computeAggregate(rows: InvestorRow[]): AdminAggregate {
  return {
    totalInvestors: rows.length,
    totalWallet: rows.reduce((s, r) => s + r.wallet, 0),
    totalBonusesDue: rows.reduce((s, r) => s + r.bonusesDue, 0),
    totalDeployed: rows.reduce((s, r) => s + r.deployed, 0),
    totalActivePlans: rows.reduce((s, r) => s + r.activePlansCount, 0),
  };
}

// ===== Cross-investor placement listing =====

export type PlacementRow = Placement & {
  userId: string;
  userName: string;
  userEmail: string;
  status: "active" | "completed";
  completedAt?: number;
  lockedBonusPaid?: number;
};

/** Every placement on the platform (active first, newest first). Admin only. */
export async function listAllPlacements(db: Firestore): Promise<PlacementRow[]> {
  const snap = await getDocs(collection(db, "users"));
  const rows: PlacementRow[] = [];
  for (const userDoc of snap.docs) {
    const data = userDoc.data() as UserState;
    const who = { userId: userDoc.id, userName: data.profile?.name ?? "—", userEmail: data.profile?.email ?? "" };
    for (const p of data.placements ?? []) rows.push({ ...p, ...who, status: "active" });
    for (const p of (data.completedPlacements ?? []) as CompletedPlacement[]) {
      rows.push({ ...p, ...who, status: "completed", completedAt: p.completedAt, lockedBonusPaid: p.lockedBonusPaid });
    }
  }
  return rows.sort((a, b) => (a.status === b.status ? b.startedAt - a.startedAt : a.status === "active" ? -1 : 1));
}

// ===== Cross-investor activity (collectionGroup) =====

export type AdminActivityRow = {
  id: string;
  path: string;
  userId: string;
  type: string;
  title: string;
  subtitle: string;
  amount?: number;
  amountKind?: "in" | "out" | "neutral";
  points?: number;
  at: number;
};

function rowFromActivityDoc(d: QueryDocumentSnapshot): AdminActivityRow {
  const data = d.data();
  const userId = d.ref.parent.parent?.id ?? "";
  // Firestore timestamps come back as Timestamp objects; normalise to ms.
  const at =
    data.at && typeof (data.at as { toMillis?: () => number }).toMillis === "function"
      ? (data.at as { toMillis: () => number }).toMillis()
      : typeof data.at === "number"
      ? data.at
      : Date.now();
  return {
    id: d.id,
    path: d.ref.path,
    userId,
    type: data.type ?? "unknown",
    title: data.title ?? "",
    subtitle: data.subtitle ?? "",
    amount: typeof data.amount === "number" ? data.amount : undefined,
    amountKind: data.amountKind,
    points: typeof data.points === "number" ? data.points : undefined,
    at,
  };
}

export type ActivityPage = {
  rows: AdminActivityRow[];
  lastDoc: QueryDocumentSnapshot | null;
  hasMore: boolean;
};

/**
 * Fetch up to `cap` cross-investor activity rows in one shot, then sort
 * client-side by `at` desc. This avoids needing a Firestore single-field
 * exemption for `collectionGroup('activity').orderBy('at')` — the spec
 * is committed in firestore.indexes.json but takes 5–10 minutes to build
 * the first time. The client-side cap stays well under Firestore's
 * collectionGroup limits for the prototype scale.
 */
export async function fetchAllActivity(
  db: Firestore,
  cap = 500
): Promise<AdminActivityRow[]> {
  const q = query(collectionGroup(db, "activity"), limit(cap));
  const [snap, internal] = await Promise.all([getDocs(q), fetchStartDateChanges(db)]);
  // Older start-date entries used to sit in member histories; they are internal now.
  const rows = snap.docs.map(rowFromActivityDoc).filter((r) => r.type !== "start-date-change");
  return [...rows, ...internal].sort((a, b) => b.at - a.at);
}

/**
 * Placement start-date changes. These are internal admin actions kept in the
 * admin audit trail (admins only) — members never see them in their history.
 */
async function fetchStartDateChanges(db: Firestore): Promise<AdminActivityRow[]> {
  try {
    const snap = await getDocs(query(collection(db, "admin_audit"), where("type", "==", "placement_start_changed"), limit(300)));
    return snap.docs.map((d) => {
      const x = d.data();
      return {
        id: d.id,
        path: d.ref.path,
        userId: typeof x.uid === "string" ? x.uid : "",
        type: "start-date-change",
        title: typeof x.title === "string" ? x.title : "Start date changed",
        subtitle: typeof x.subtitle === "string" ? x.subtitle : "",
        amountKind: "neutral" as const,
        at: typeof x.at === "number" ? x.at : Date.now(),
      };
    });
  } catch {
    return [];
  }
}

/** Legacy paginated fetch (requires the COLLECTION_GROUP_DESC exemption on `at`). */
export async function fetchActivityPage(
  db: Firestore,
  pageSize: number,
  after?: QueryDocumentSnapshot | null
): Promise<ActivityPage> {
  const base = query(collectionGroup(db, "activity"), orderBy("at", "desc"));
  const q = after ? query(base, startAfter(after), limit(pageSize)) : query(base, limit(pageSize));
  const snap = await getDocs(q);
  return {
    rows: snap.docs.map(rowFromActivityDoc),
    lastDoc: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
    hasMore: snap.docs.length === pageSize,
  };
}

/** Admin: change a member's join date (profile + community copies, audited). */
export async function adminSetJoinedAt(uid: string, joinedAt: number): Promise<{ before: number; after: number }> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  const r = await httpsCallable<{ uid: string; joinedAt: number }, { before: number; after: number }>(functions, "adminSetJoinedAt")({ uid, joinedAt });
  return r.data;
}

export type UplineLine = { placementId: string; capital: number; fromUserId?: string; fromName?: string; depth?: number; level?: number; toUserId?: string; toUserName?: string; pct?: number; amount?: number; paid?: boolean; reason?: string | null; skipped?: string };
export type FastStartDueLine = { toUserId: string; toUserName: string; tier: number; bonus: number; qualifying: number; paid: boolean; reason: string | null };
export type UplineResult = { ok: boolean; dryRun?: boolean; previous: string | null; uplineName: string; lines: UplineLine[]; fastStart?: FastStartDueLine[]; total: number; chain?: { uid: string; name: string }[] };
/** Admin: set / change a member's upline, optionally back-paying commissions on placements that never paid any. `dryRun` previews. */
export async function adminSetUpline(args: { uid: string; uplineUid: string; backpay: boolean; dryRun?: boolean; reason?: string }): Promise<UplineResult> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  const r = await httpsCallable<typeof args, UplineResult>(functions, "adminSetUpline")(args);
  return r.data;
}
/** Admin: pay the commission levels still missing under a member's current upline (their own + their downline's placements). `dryRun` previews. */
export async function adminPayMissingCommissions(args: { uid: string; dryRun?: boolean; reason?: string }): Promise<UplineResult> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  const r = await httpsCallable<typeof args, UplineResult>(functions, "adminPayMissingCommissions", { timeout: 120_000 })(args);
  return r.data;
}
