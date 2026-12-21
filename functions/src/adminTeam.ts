import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getAuth } from "firebase-admin/auth";
import { getDatabase } from "firebase-admin/database";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { db } from "./init";

/**
 * Admin team: one login per person. users/{uid}.isAdmin gives the Admin pages;
 * isOwner (the original admin) is the only one who may add or remove admins.
 * adminSince / adminRemovedAt keep former admins' names for the activity log.
 */
type U = { isAdmin?: boolean; isOwner?: boolean; adminSince?: number; adminRemovedAt?: number; banned?: unknown; profile?: { name?: string; email?: string; joinedAt?: number; photoURL?: string } };
const nameOfU = (u: U | undefined, uid: string) => String(u?.profile?.name || u?.profile?.email || uid.slice(0, 8));

async function caller(uid: string | undefined) {
  if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");
  const snap = await db.collection("users").doc(uid).get();
  const u = snap.data() as U | undefined;
  if (u?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  return { uid, u, ref: snap.ref };
}

/** Admin: who has admin access (and the owner). Makes the very first admin the owner. */
export const adminTeamList = onCall(async (request) => {
  const me = await caller(request.auth?.uid);
  const snap = await db.collection("users").where("isAdmin", "==", true).get();
  // First use: the single existing admin (the shared login) becomes the owner.
  if (!snap.docs.some((d) => (d.data() as U).isOwner === true) && snap.size === 1 && snap.docs[0].id === me.uid) {
    const since = Number(me.u?.profile?.joinedAt) || Date.now();
    await me.ref.update({ isOwner: true, adminSince: me.u?.adminSince ?? since });
    await db.collection("admin_audit").add({ type: "admin_owner_set", uid: me.uid, userName: nameOfU(me.u, me.uid), title: `${nameOfU(me.u, me.uid)} set as owner of the admin team`, by: me.uid, at: Date.now() });
    return listOut(me.uid);
  }
  return listOut(me.uid);
});

async function listOut(myUid: string) {
  const [cur, former] = await Promise.all([
    db.collection("users").where("isAdmin", "==", true).get(),
    db.collection("users").where("adminRemovedAt", ">", 0).get(),
  ]);
  const auth = getAuth();
  const admins = await Promise.all(cur.docs.map(async (d) => {
    const u = d.data() as U;
    let lastSignIn: number | null = null;
    try { const r = await auth.getUser(d.id); lastSignIn = r.metadata.lastRefreshTime ? Date.parse(r.metadata.lastRefreshTime) : r.metadata.lastSignInTime ? Date.parse(r.metadata.lastSignInTime) : null; } catch { /* no auth user */ }
    return { uid: d.id, name: nameOfU(u, d.id), email: String(u.profile?.email ?? ""), photo: u.profile?.photoURL ?? null, owner: u.isOwner === true, since: Number(u.adminSince) || null, lastSignIn };
  }));
  admins.sort((a, b) => Number(b.owner) - Number(a.owner) || (a.since ?? 0) - (b.since ?? 0));
  const me = admins.find((a) => a.uid === myUid);
  return {
    me: { uid: myUid, owner: me?.owner === true },
    admins,
    former: former.docs.filter((d) => (d.data() as U).isAdmin !== true).map((d) => {
      const u = d.data() as U;
      return { uid: d.id, name: nameOfU(u, d.id), email: String(u.profile?.email ?? ""), removedAt: Number(u.adminRemovedAt) || null };
    }),
  };
}

/** Owner only: give or take away admin access. */
export const adminTeamSet = onCall(async (request) => {
  const me = await caller(request.auth?.uid);
  if (me.u?.isOwner !== true) throw new HttpsError("permission-denied", "Only the owner can add or remove admins.");
  const d = (request.data ?? {}) as { uid?: unknown; admin?: unknown };
  const uid = typeof d.uid === "string" ? d.uid : "";
  if (!/^[A-Za-z0-9]{10,64}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  if (typeof d.admin !== "boolean") throw new HttpsError("invalid-argument", "Say add or remove.");
  if (uid === me.uid) throw new HttpsError("failed-precondition", "You can't change your own admin access.");
  const ref = db.collection("users").doc(uid);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That member no longer exists.");
  const u = snap.data() as U;
  const name = nameOfU(u, uid);
  const now = Date.now();
  if (d.admin) {
    if (u.isAdmin === true) return { ok: true, already: true };
    if (u.banned) throw new HttpsError("failed-precondition", "This member is banned. Unban them first.");
    try {
      if ((await getAuth().getUser(uid)).disabled) throw new HttpsError("failed-precondition", "This account is disabled.");
    } catch (e) { if (e instanceof HttpsError) throw e; throw new HttpsError("failed-precondition", "This member has no sign-in account."); }
    await ref.update({ isAdmin: true, isOwner: false, adminSince: now, adminAddedBy: me.uid, adminRemovedAt: FieldValue.delete() });
    await getDatabase().ref(`admins/${uid}`).set(true);
    await db.collection("admin_audit").add({ type: "admin_added", uid, userName: name, title: `Added ${name} as admin`, by: me.uid, at: now });
  } else {
    if (u.isAdmin !== true) return { ok: true, already: true };
    if (u.isOwner === true) throw new HttpsError("failed-precondition", "The owner can't be removed.");
    await ref.update({ isAdmin: false, adminRemovedAt: now, adminRemovedBy: me.uid });
    await getDatabase().ref(`admins/${uid}`).remove();
    await db.collection("admin_audit").add({ type: "admin_removed", uid, userName: name, title: `Removed ${name} as admin`, by: me.uid, at: now });
  }
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Admin activity: who did what, newest first.
// ---------------------------------------------------------------------------
const peso = (n: unknown) => `₱${(Number(n) || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
const TYPE_LABEL: Record<string, string> = {
  upline_set: "Set upline", account_tags_set: "Changed account tags", member_banned: "Banned member", member_unbanned: "Unbanned member",
  member_deleted_by_admin: "Deleted member", joined_date_changed: "Changed join date", placement_start_changed: "Changed placement start date",
  placement_term_changed: "Changed plan term", placement_cancelled: "Cancelled placement", wallet_adjusted: "Wallet adjustment",
  member_password_reset: "Reset member password", masterlist_entries_saved: "Saved Masterlist entries", team_leader_added: "Added Team Leader",
  team_leader_removed: "Removed Team Leader", team_leader_badge: "Changed Team Leader badge", chat_muted: "Muted in chat", chat_unmuted: "Unmuted in chat",
  room_created: "Created room", room_updated: "Edited room", room_deleted: "Deleted room", room_members: "Changed room members", room_hidden: "Hid room", room_shown: "Showed room",
  members_export: "Downloaded members Excel", redemptions_export: "Downloaded redemptions Excel", missing_commissions_paid: "Paid missing commissions",
  withdrawal_released_date: "Changed withdrawal date", withdrawal_requested_date: "Changed withdrawal request date", withdrawal_release_date: "Changed withdrawal release date",
  withdrawal_deleted: "Deleted rejected withdrawal", points_set: "Set game points", admin_added: "Added admin", admin_removed: "Removed admin", admin_owner_set: "Admin team owner set",
};
const human = (t: string) => TYPE_LABEL[t] ?? (t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, " "));

export const adminActivity = onCall({ memory: "512MiB", timeoutSeconds: 60 }, async (request) => {
  await caller(request.auth?.uid);
  const N = 300;
  const [audit, wApproved, wReleased, wRejected, pDone] = await Promise.all([
    db.collection("admin_audit").orderBy("at", "desc").limit(N).get(),
    db.collection("withdrawals").orderBy("approvedAt", "desc").limit(150).get(),
    db.collection("withdrawals").orderBy("releasedAt", "desc").limit(150).get(),
    db.collection("withdrawals").orderBy("processedAt", "desc").limit(200).get(),
    db.collection("plan_requests").orderBy("processedAt", "desc").limit(200).get(),
  ]);
  type Row = { id: string; at: number; by: string; what: string; member: string };
  const rows: Row[] = [];
  for (const d of audit.docs) {
    const x = d.data() as DocumentData;
    if (!x.by || !x.at) continue;
    const member = String(x.userName ?? x.name ?? x.memberName ?? "");
    const what = typeof x.title === "string" && x.title ? x.title : human(String(x.type ?? "change"));
    rows.push({ id: `a${d.id}`, at: Number(x.at), by: String(x.by), what: String(what).slice(0, 160), member: member.slice(0, 60) });
  }
  for (const d of wApproved.docs) {
    const x = d.data();
    if (x.approvedBy && x.approvedAt) rows.push({ id: `wa${d.id}`, at: Number(x.approvedAt), by: String(x.approvedBy), what: `Approved withdrawal ${peso(x.amount)}`, member: String(x.userName ?? "") });
  }
  for (const d of wReleased.docs) {
    const x = d.data();
    if (x.releasedBy && x.releasedAt) rows.push({ id: `wr${d.id}`, at: Number(x.releasedAt), by: String(x.releasedBy), what: `Released withdrawal ${peso(x.amount)}${x.releaseRef ? ` (ref ${x.releaseRef})` : ""}`, member: String(x.userName ?? "") });
  }
  for (const d of wRejected.docs) {
    const x = d.data();
    if (x.status === "rejected" && x.processedBy && x.processedAt) rows.push({ id: `wj${d.id}`, at: Number(x.processedAt), by: String(x.processedBy), what: `Rejected withdrawal ${peso(x.amount)}`, member: String(x.userName ?? "") });
  }
  for (const d of pDone.docs) {
    const x = d.data();
    if (!x.processedBy || !x.processedAt || (x.status !== "approved" && x.status !== "rejected")) continue;
    const term = x.termMonths ? ` · ${x.termMonths} month${x.termMonths === 1 ? "" : "s"}` : "";
    rows.push({ id: `p${d.id}`, at: Number(x.processedAt), by: String(x.processedBy), what: `${x.status === "approved" ? "Approved" : "Rejected"} placement ${peso(x.amount)}${term}`, member: String(x.userName ?? "") });
  }
  rows.sort((a, b) => b.at - a.at);
  const out = rows.slice(0, 600);
  const byIds = [...new Set(out.map((r) => r.by))].filter((u) => /^[A-Za-z0-9]{10,64}$/.test(u));
  const names: Record<string, string> = {};
  for (let i = 0; i < byIds.length; i += 100) {
    const docs = await db.getAll(...byIds.slice(i, i + 100).map((u) => db.collection("users").doc(u)));
    for (const s of docs) names[s.id] = s.exists ? nameOfU(s.data() as U, s.id) : "Deleted account";
  }
  return { rows: out, names };
});
