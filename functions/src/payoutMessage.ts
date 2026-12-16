import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { getDatabase } from "firebase-admin/database";
import { db } from "./init";

/**
 * "Your payout has been sent" — a message from Admin in the member's private
 * chat, sent when a withdrawal is marked released (Admin › Withdrawals ›
 * Message). One per release (stamped on each withdrawal); payouts of the same
 * member released together get one message with the total.
 */
export const DEFAULT_PAYOUT_MESSAGE =
  "Hello {name}, Good Day! 💙\n\nYour payout of {amount} has been successfully sent! Kindly check your registered payout account and confirm once received. Thank you for your continued trust and support!";
/** Payouts of one member released this close together share one message (a bulk release stamps them one by one). */
const SIBLING_MS = 5 * 60_000;
const MANILA = 8 * 3_600_000;

type Cfg = { enabled: boolean; text: string };
type W = { userId: string; amount: number; status: string; releasedAt?: number; migratedRelease?: boolean; releaseMessageAt?: number };

async function config(): Promise<Cfg> {
  const s = (await db.doc("settings/platform").get()).data() as { payoutMessage?: { enabled?: boolean; text?: string } } | undefined;
  const p = s?.payoutMessage ?? {};
  return { enabled: p.enabled !== false, text: String(p.text || DEFAULT_PAYOUT_MESSAGE).slice(0, 1000) };
}

const peso = (n: number) => `₱${(Number.isFinite(n) ? n : 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function fillPayoutMessage(text: string, firstName: string, amount: number): string {
  return text.replace(/\{\{?\s*name\s*\}?\}/gi, firstName || "there").replace(/\{\{?\s*amount\s*\}?\}/gi, peso(amount));
}

type Member = { name: string; email: string; banned: boolean; isAdmin: boolean };
async function memberOf(uid: string): Promise<Member | null> {
  const u = await db.collection("users").doc(uid).get();
  if (!u.exists) return null;
  const d = u.data() as { profile?: { name?: string; email?: string }; banned?: unknown; isAdmin?: boolean };
  return { name: String(d.profile?.name ?? "").trim(), email: String(d.profile?.email ?? "").toLowerCase(), banned: !!d.banned, isAdmin: d.isAdmin === true };
}
const skipReason = (w: W, m: Member | null): string | null =>
  w.migratedRelease ? "old record" : !m ? "no member record" : m.email.endsWith("@example.com") ? "test account" : m.banned ? "banned" : null;

/** Post the message into community/inbox/{uid}. If the member's last message is still waiting for a reply, the thread stays in "Needs reply". */
async function post(uid: string, m: Member, text: string): Promise<void> {
  return postAdminMessage(uid, m, text, "payout");
}

/** An automatic Admin message in the member's private chat (`auto` marks what sent it). */
export async function postAdminMessage(uid: string, m: { name: string; email: string }, text: string, auto: string): Promise<void> {
  const rtdb = getDatabase();
  const now = Date.now();
  const metaRef = rtdb.ref(`community/inboxMeta/${uid}`);
  const meta = ((await metaRef.once("value")).val() ?? null) as { lastFrom?: string; lastAt?: number; adminReadAt?: number; name?: string } | null;
  const waiting = !!meta && meta.lastFrom !== undefined && meta.lastFrom !== "admin" && (meta.lastAt ?? 0) > (meta.adminReadAt ?? 0);
  const id = rtdb.ref(`community/inbox/${uid}`).push().key as string;
  const upd: Record<string, unknown> = {
    [`community/inbox/${uid}/${id}`]: { from: "admin", name: "Admin", kind: "text", text: text.slice(0, 1000), at: now, auto },
  };
  if (!waiting) {
    upd[`community/inboxMeta/${uid}/lastAt`] = now;
    upd[`community/inboxMeta/${uid}/lastText`] = text.replace(/\s+/g, " ").slice(0, 120);
    upd[`community/inboxMeta/${uid}/lastFrom`] = "admin";
    if (!meta?.name) {
      upd[`community/inboxMeta/${uid}/name`] = (m.name || m.email.split("@")[0] || "Member").slice(0, 40);
      if (m.email) upd[`community/inboxMeta/${uid}/email`] = m.email;
    }
  }
  await rtdb.ref().update(upd);
}

/** "mark anthony" → "Mark"; "MARIA" → "Maria"; "JoAnn" stays. */
export function firstNameOf(full: string): string {
  const w = (full.trim().split(/\s+/)[0] || "").slice(0, 30);
  if (!w) return "";
  const rest = w.slice(1);
  return w[0].toUpperCase() + (rest === rest.toUpperCase() || rest === rest.toLowerCase() ? rest.toLowerCase() : rest);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Claim and send for one released withdrawal. Returns what happened.
 * Payouts of the same member released together (within SIBLING_MS of each
 * other) become ONE message with the total. The trigger waits `waitMs` first so
 * a bulk release has finished stamping them all. The claim (stamp on every
 * payout in the group) is one transaction, so two triggers or a trigger and the
 * admin button can't both send.
 */
export async function sendPayoutMessage(withdrawalId: string, cfg?: Cfg, waitMs = 0): Promise<"sent" | "grouped" | "already" | "off" | string> {
  const c = cfg ?? (await config());
  if (!c.enabled) return "off";
  const wRef = db.collection("withdrawals").doc(withdrawalId);
  const first = (await wRef.get()).data() as W | undefined;
  if (!first || first.status !== "released") return "not released";
  if (first.releaseMessageAt) return "already";
  const m = await memberOf(first.userId);
  const skip = skipReason(first, m);
  if (skip) return skip;
  if (waitMs > 0) await sleep(waitMs);

  const now = Date.now();
  const mine = db.collection("withdrawals").where("userId", "==", first.userId).where("status", "==", "released");
  const outcome = await db.runTransaction(async (tx) => {
    const [w, all] = await Promise.all([tx.get(wRef), tx.get(mine)]);
    const d = w.data() as W | undefined;
    if (!d || d.status !== "released" || d.releaseMessageAt) return null;
    const at = Number(d.releasedAt) || now;
    const group = all.docs.filter((x) => {
      const o = x.data() as W;
      return !o.releaseMessageAt && !o.migratedRelease && Math.abs((Number(o.releasedAt) || 0) - at) <= SIBLING_MS;
    });
    if (!group.some((x) => x.id === withdrawalId)) group.push(w as FirebaseFirestore.QueryDocumentSnapshot);
    for (const x of group) tx.update(x.ref, x.id === withdrawalId ? { releaseMessageAt: now } : { releaseMessageAt: now, releaseMessageGrouped: true });
    const total = group.reduce((s, x) => s + (Number((x.data() as W).amount) || 0), 0);
    tx.set(db.collection("payout_messages").doc(first.userId), { lastAt: now, withdrawalId, ids: group.map((x) => x.id), total }, { merge: true });
    return { total, count: group.length };
  });
  if (!outcome) return "already";
  await post(first.userId, m!, fillPayoutMessage(c.text, firstNameOf(m!.name), Math.round(outcome.total * 100) / 100));
  logger.info("payout message sent", { withdrawalId, uid: first.userId, payouts: outcome.count, total: outcome.total });
  return "sent";
}

/** Start of today in Manila, as epoch ms. */
function manilaTodayStart(now = Date.now()): number {
  const d = new Date(now + MANILA);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - MANILA;
}

/**
 * Admin: today's released withdrawals (Manila day) and whether each member got
 * the message; with send: true, send it to everyone still waiting.
 */
export const adminPayoutMessageToday = onCall({ timeoutSeconds: 300 }, async (request) => {
  const adminUid = request.auth?.uid;
  if (!adminUid) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(adminUid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const send = (request.data as { send?: unknown } | undefined)?.send === true;
  const cfg = await config();
  if (send && !cfg.enabled) throw new HttpsError("failed-precondition", "The payout message is switched off. Turn it on first.");

  const start = manilaTodayStart();
  const snap = await db.collection("withdrawals").where("releasedAt", ">=", start).get();
  const docs = snap.docs.filter((d) => (d.data() as W).status === "released").sort((a, b) => Number(a.data().releasedAt) - Number(b.data().releasedAt));
  const members = new Map<string, Member | null>();
  const uids = [...new Set(docs.map((d) => (d.data() as W).userId))];
  for (let i = 0; i < uids.length; i += 20) {
    const part = uids.slice(i, i + 20);
    const got = await Promise.all(part.map(memberOf));
    part.forEach((u, k) => members.set(u, got[k]));
  }

  const rows: { id: string; uid: string; name: string; amount: number; releasedAt: number; state: string; sentAt?: number }[] = docs.map((d) => {
    const w = d.data() as W;
    const m = members.get(w.userId) ?? null;
    return { id: d.id, uid: w.userId, name: m?.name || "Member", amount: Number(w.amount) || 0, releasedAt: Number(w.releasedAt) || 0, state: w.releaseMessageAt ? "sent" : skipReason(w, m) ?? "waiting", ...(w.releaseMessageAt ? { sentAt: w.releaseMessageAt } : {}) };
  });
  let sentNow = 0;
  if (send) {
    // members a few at a time; one member's payouts one after another, so the first call groups them and the rest come back "already"
    const byUid = new Map<string, typeof rows>();
    for (const r of rows) if (r.state === "waiting") byUid.set(r.uid, [...(byUid.get(r.uid) ?? []), r]);
    const groups = [...byUid.values()];
    for (let i = 0; i < groups.length; i += 8) {
      await Promise.all(groups.slice(i, i + 8).map(async (list) => {
        for (const r of list) {
          const out = await sendPayoutMessage(r.id, cfg).catch((e) => { logger.error("payout message failed", { id: r.id, e: String(e) }); return "failed"; });
          if (out === "sent") sentNow += 1;
          r.state = out === "sent" || out === "grouped" || out === "already" ? "sent" : out;
          if (r.state === "sent") r.sentAt = Date.now();
        }
      }));
    }
  }
  if (send) {
    await db.collection("admin_audit").add({ type: "payout_message_today", count: sentNow, day: start, by: adminUid, at: Date.now() });
  }
  return { enabled: cfg.enabled, day: start, rows, sentNow };
});
