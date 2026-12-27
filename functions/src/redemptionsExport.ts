import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./init";

/**
 * Admin › Rewards & redemptions › Download Excel. The page already has the
 * redemption rows; this fills in the member details for the people in them
 * (referral code, phone, join date, wallet, Game Points left, tags, upline) and
 * the names of admins who fulfilled/rejected. Admin-only, audited.
 */
export type RedemptionMember = {
  name: string;
  email: string;
  referralCode: string;
  phone: string;
  joinedAt: number | null;
  wallet: number;
  points: number | null;
  tags: string;
  upline: string;
};

const MAX_UIDS = 3000;
const str = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

type UserDoc = {
  profile?: { name?: unknown; email?: unknown; phone?: unknown; joinedAt?: unknown };
  balances?: { wallet?: unknown };
  referralCode?: unknown;
  referredByUserId?: unknown;
  payoutMethod?: { type?: unknown; accountNumber?: unknown };
};

async function getAllChunked(refs: FirebaseFirestore.DocumentReference[], fields: string[]) {
  const out: FirebaseFirestore.DocumentSnapshot[] = [];
  for (let i = 0; i < refs.length; i += 200) {
    const part = refs.slice(i, i + 200);
    if (part.length) out.push(...(await db.getAll(...part, { fieldMask: fields })));
  }
  return out;
}

export const adminRedemptionsExport = onCall({ memory: "512MiB", timeoutSeconds: 120 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(request.auth.uid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");

  const data = (request.data ?? {}) as { uids?: unknown; rows?: unknown; period?: unknown; kind?: unknown };
  // the same member details also feed Admin › Christmas › Gifts given › Download Excel
  const christmas = data.kind === "christmas";
  const uids = Array.isArray(data.uids)
    ? [...new Set(data.uids.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x)))]
    : [];
  if (uids.length > MAX_UIDS) throw new HttpsError("invalid-argument", "Too many members in one file.");

  const users = await getAllChunked(uids.map((u) => db.collection("users").doc(u)), ["profile", "balances.wallet", "referralCode", "referredByUserId", "payoutMethod"]);
  const states = await getAllChunked(uids.map((u) => db.collection("users").doc(u).collection("game").doc("state")), ["points"]);

  // Uplines: one more read for any sponsor not already in the list.
  const byUid = new Map(users.map((s) => [s.id, (s.data() ?? {}) as UserDoc]));
  const sponsorIds = [...new Set([...byUid.values()].map((u) => str(u.referredByUserId, 128)).filter((s) => s && !byUid.has(s)))];
  const sponsors = await getAllChunked(sponsorIds.map((u) => db.collection("users").doc(u)), ["profile.name"]);
  const nameOf = new Map<string, string>();
  for (const [id, u] of byUid) nameOf.set(id, str(u.profile?.name));
  for (const s of sponsors) nameOf.set(s.id, str((s.data() as UserDoc | undefined)?.profile?.name));

  const [tagSnap, linkSnap] = await Promise.all([db.collection("account_tags").get(), db.collection("account_tag_links").get()]);
  const tagName = new Map(tagSnap.docs.map((d) => [d.id, str(d.data().name, 40)] as const));
  const wanted = new Set(uids);
  const tagsOf = new Map<string, string>();
  for (const d of linkSnap.docs) {
    if (!wanted.has(d.id)) continue;
    const ids = Array.isArray(d.data().tags) ? (d.data().tags as unknown[]) : [];
    tagsOf.set(d.id, ids.map((x) => (typeof x === "string" ? tagName.get(x) ?? "" : "")).filter(Boolean).sort().join("; "));
  }

  const pointsOf = new Map(states.map((s) => [s.ref.parent.parent!.id, s.exists ? num(s.get("points")) : null]));
  const members: Record<string, RedemptionMember> = {};
  for (const id of uids) {
    const u = byUid.get(id);
    if (!u) continue;
    const pm = u.payoutMethod;
    const gcash = pm && pm.type === "gcash" ? str(pm.accountNumber, 60).replace(/\s+/g, "") : "";
    const sponsor = str(u.referredByUserId, 128);
    members[id] = {
      name: str(u.profile?.name),
      email: str(u.profile?.email),
      referralCode: str(u.referralCode, 40),
      phone: str(u.profile?.phone, 40) || gcash,
      joinedAt: typeof u.profile?.joinedAt === "number" ? u.profile.joinedAt : null,
      wallet: Math.round(num(u.balances?.wallet) * 100) / 100,
      points: pointsOf.get(id) ?? null,
      tags: tagsOf.get(id) ?? "",
      upline: sponsor ? nameOf.get(sponsor) || "" : "",
    };
  }

  const rows = typeof data.rows === "number" && Number.isFinite(data.rows) ? Math.round(data.rows) : null;
  const period = str(data.period, 60);
  await db.collection("admin_audit").add(christmas
    ? { type: "christmas_winners_export", title: "Christmas winners Excel downloaded", subtitle: `${rows ?? 0} gifts · ${uids.length} members`, rows, members: uids.length, by: request.auth.uid, at: Date.now() }
    : { type: "redemptions_export", rows, members: uids.length, period, by: request.auth.uid, at: Date.now() });
  logger.info(christmas ? "christmas winners export" : "redemptions export", { rows, members: uids.length, by: request.auth.uid });
  return { ok: true, generatedAt: Date.now(), members };
});
