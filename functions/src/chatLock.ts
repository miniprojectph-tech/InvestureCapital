import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getDatabase } from "firebase-admin/database";
import { db } from "./init";

/**
 * Chat lock (admin: Community › Chat lock). When on, members who have never
 * had a plan (or, in "active" mode, have no plan running) can read and react in
 * the Community Room and the other rooms but cannot post. The app shows them a
 * pop-up with Chat with Admin and, if switched on, chosen Team Leaders.
 *
 * The RTDB rules enforce it from two server-written values:
 *   community/settings/chatLock {on, mode, reactions}   (mirrored from settings/platform)
 *   members/{uid}/plan {ever, active}                    (written here)
 * A member with no `plan` record counts as locked, so the record is refreshed
 * when they open the community (refreshChatAccess) and for everyone when the
 * admin opens the Chat lock tab (adminChatLockStats).
 */
export type ChatLockMode = "ever" | "active";
export type ChatLockConfig = { on: boolean; mode: ChatLockMode; reactions: boolean; tlOn: boolean; tls: string[]; ownTl: boolean; text: string };
export const DEFAULT_CHAT_LOCK_TEXT = "Activate your first plan to chat in the community.\nHave a question? Our Admin support team is happy to help.";
export const DEFAULT_CHAT_LOCK: ChatLockConfig = { on: false, mode: "ever", reactions: true, tlOn: true, tls: [], ownTl: true, text: DEFAULT_CHAT_LOCK_TEXT };

export function chatLockOf(community: unknown): ChatLockConfig {
  const c = ((community as { chatLock?: unknown } | undefined)?.chatLock ?? {}) as Partial<Record<keyof ChatLockConfig, unknown>>;
  const b = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    on: b(c.on, DEFAULT_CHAT_LOCK.on),
    mode: c.mode === "active" ? "active" : "ever",
    reactions: b(c.reactions, DEFAULT_CHAT_LOCK.reactions),
    tlOn: b(c.tlOn, DEFAULT_CHAT_LOCK.tlOn),
    tls: Array.isArray(c.tls) ? c.tls.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x)).slice(0, 50) : [],
    ownTl: b(c.ownTl, DEFAULT_CHAT_LOCK.ownTl),
    text: typeof c.text === "string" && c.text.trim() ? c.text.slice(0, 400) : DEFAULT_CHAT_LOCK_TEXT,
  };
}

type PlanFields = { placements?: unknown[]; completedPlacements?: unknown[]; activePlans?: unknown[]; completedPlans?: unknown[] };
const PLAN_FIELDS = ["placements", "completedPlacements", "activePlans", "completedPlans"] as const;
/** "Ever" counts the old system's plans too, so long-time members are never locked. */
export function planFlags(u: PlanFields | undefined): { ever: boolean; active: boolean } {
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const active = n(u?.placements) + n(u?.activePlans) > 0;
  return { active, ever: active || n(u?.completedPlacements) + n(u?.completedPlans) > 0 };
}
const same = (a: unknown, b: { ever: boolean; active: boolean }) =>
  !!a && typeof a === "object" && (a as { ever?: unknown }).ever === b.ever && (a as { active?: unknown }).active === b.active;

async function loadConfig(): Promise<ChatLockConfig> {
  return chatLockOf((await db.doc("settings/platform").get()).data()?.community);
}

/** Member: refresh my own "has a plan" record for the chat rules (one read). */
export const refreshChatAccess = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const uid = request.auth.uid;
  const snap = await db.collection("users").doc(uid).get();
  const flags = planFlags(snap.data() as PlanFields | undefined);
  const ref = getDatabase().ref(`members/${uid}/plan`);
  if (!same((await ref.once("value")).val(), flags)) await ref.set(flags);
  return flags;
});

/** Admin: refresh everyone's record and count who can chat with the current setting. */
export const adminChatLockStats = onCall({ timeoutSeconds: 120, memory: "512MiB" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const me = await db.collection("users").doc(request.auth.uid).get();
  if (me.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const rtdb = getDatabase();
  const [users, members, cfg] = await Promise.all([
    db.collection("users").select(...PLAN_FIELDS, "isAdmin").get(),
    rtdb.ref("members").once("value"),
    loadConfig(),
  ]);
  const cur = (members.val() ?? {}) as Record<string, { plan?: unknown }>;
  const upd: Record<string, unknown> = {};
  let ever = 0, active = 0, total = 0;
  for (const d of users.docs) {
    const x = d.data() as PlanFields & { isAdmin?: boolean };
    const f = planFlags(x);
    if (!same(cur[d.id]?.plan, f)) upd[`${d.id}/plan`] = f;
    if (x.isAdmin === true) continue;
    total++;
    if (f.ever) ever++;
    if (f.active) active++;
  }
  const keys = Object.keys(upd);
  for (let i = 0; i < keys.length; i += 500) {
    await rtdb.ref("members").update(Object.fromEntries(keys.slice(i, i + 500).map((k) => [k, upd[k]])));
  }
  const canChat = cfg.mode === "active" ? active : ever;
  return { total, ever, active, canChat, locked: total - canChat, updated: keys.length, mode: cfg.mode };
});

type TlOption = { uid: string; name: string; photo: string | null; own: boolean };

/** The member's nearest Team Leader up their invite chain, if any. */
async function ownTeamLeader(uid: string, leaders: Record<string, unknown>): Promise<string | null> {
  const seen = new Set<string>([uid]);
  let cur = String((await db.collection("users").doc(uid).get()).data()?.referredByUserId ?? "");
  for (let hop = 0; cur && hop < 20 && !seen.has(cur); hop++) {
    if (leaders[cur]) return cur;
    seen.add(cur);
    cur = String((await db.collection("users").doc(cur).get()).data()?.referredByUserId ?? "");
  }
  return null;
}

async function tlOptionsFor(uid: string, cfg: ChatLockConfig): Promise<TlOption[]> {
  if (!cfg.on || !cfg.tlOn) return [];
  const leaders = ((await getDatabase().ref("teamLeaders").once("value")).val() ?? {}) as Record<string, { name?: string }>;
  const own = cfg.ownTl ? await ownTeamLeader(uid, leaders) : null;
  const ids = [...(own ? [own] : []), ...cfg.tls.filter((t) => t !== own && leaders[t])].filter((t) => t !== uid);
  const docs = ids.length ? await db.getAll(...ids.map((t) => db.collection("users").doc(t))) : [];
  return ids.map((t, i) => {
    const photo = docs[i]?.data()?.profile?.photoURL;
    return { uid: t, name: String(leaders[t]?.name ?? "Team Leader").slice(0, 40), photo: typeof photo === "string" ? photo : null, own: t === own };
  });
}

/** Member: the Team Leaders the pop-up may offer (own Team Leader first). */
export const chatLockOptions = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  return { tls: await tlOptionsFor(request.auth.uid, await loadConfig()) };
});

/** Member: open a private chat with one of those Team Leaders (members can't start one themselves). */
export const startTlChat = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const uid = request.auth.uid;
  const tlUid = String((request.data as { tlUid?: unknown } | undefined)?.tlUid ?? "");
  const allowed = await tlOptionsFor(uid, await loadConfig());
  const tl = allowed.find((t) => t.uid === tlUid);
  if (!tl) throw new HttpsError("permission-denied", "This Team Leader isn't available for chat right now.");
  const rtdb = getDatabase();
  const idx = `community/dmIndex/${tlUid}/${uid}`, meta = `community/dmMeta/${uid}/${tlUid}`;
  if ((await rtdb.ref(`${idx}/lastAt`).once("value")).exists()) return { ok: true, existed: true };
  const u = (await db.collection("users").doc(uid).get()).data() as { profile?: { name?: string; email?: string; photoURL?: string } } | undefined;
  const name = String(u?.profile?.name || u?.profile?.email?.split("@")[0] || "Member").slice(0, 40);
  const photo = typeof u?.profile?.photoURL === "string" && /^https:\/\/firebasestorage\.googleapis\.com\//.test(u.profile.photoURL) ? u.profile.photoURL.slice(0, 1000) : null;
  const now = Date.now();
  await rtdb.ref().update({
    [idx]: { name, photo, lastAt: now, lastText: "", lastFrom: uid, tlReadAt: now },
    [meta]: { tlName: tl.name, tlPhoto: tl.photo, lastAt: now, lastText: "", lastFrom: uid, memberReadAt: now },
  });
  return { ok: true, existed: false };
});
