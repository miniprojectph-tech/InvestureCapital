import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getDatabase } from "firebase-admin/database";
import { db } from "./init";

/**
 * Admin › Investors › Tree: every member with who invited them, so the admin can
 * see any investor's uplines and whole downline. Admins only — members never
 * get this list (their own "My team" comes from getReferralStats, masked).
 *
 * Compact rows: u id · n name · e email · up inviter id · j joined · a active
 * amount placed · p active plan IDs · tl Team Leader · b banned · ad admin.
 */
export type TreeMember = { u: string; n: string; e: string; up: string | null; j: number | null; a: number; p: string[]; tl?: 1; b?: 1; ad?: 1 };

export const adminInvestorTree = onCall({ timeoutSeconds: 120, memory: "512MiB" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const me = await db.collection("users").doc(request.auth.uid).get();
  if (!me.exists || me.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");

  const [snap, tlSnap] = await Promise.all([
    db.collection("users").select("profile.name", "profile.email", "profile.joinedAt", "referredByUserId", "placements", "isAdmin", "banned").get(),
    getDatabase().ref("teamLeaders").once("value"),
  ]);
  const leaders = (tlSnap.val() ?? {}) as Record<string, unknown>;
  const members: TreeMember[] = snap.docs.map((d) => {
    const x = d.data() as {
      profile?: { name?: string; email?: string; joinedAt?: number };
      referredByUserId?: string;
      placements?: { id?: string; capital?: number }[];
      isAdmin?: boolean;
      banned?: unknown;
    };
    const plans = Array.isArray(x.placements) ? x.placements : [];
    const email = String(x.profile?.email ?? "");
    const row: TreeMember = {
      u: d.id,
      n: String(x.profile?.name || email.split("@")[0] || d.id.slice(0, 6)).slice(0, 80),
      e: email.slice(0, 120),
      up: typeof x.referredByUserId === "string" && x.referredByUserId && x.referredByUserId !== d.id ? x.referredByUserId : null,
      j: typeof x.profile?.joinedAt === "number" ? x.profile.joinedAt : null,
      a: plans.reduce((s, p) => s + (Number(p?.capital) || 0), 0),
      p: plans.map((p) => String(p?.id ?? "")).filter(Boolean),
    };
    if (leaders[d.id]) row.tl = 1;
    if (x.banned) row.b = 1;
    if (x.isAdmin === true) row.ad = 1;
    return row;
  });
  return { generatedAt: Date.now(), members };
});
