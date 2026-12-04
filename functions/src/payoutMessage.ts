import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { getDatabase } from "firebase-admin/database";
import { db } from "./init";

/**
 * "Your payout has been sent" — a message from Admin in the member's private
 * chat, sent when a withdrawal is marked released (Admin › Withdrawals ›
 * Message). One per payout (stamped on the withdrawal); a second payout of the
 * same member released within a few minutes is covered by the first message.
 */
export const DEFAULT_PAYOUT_MESSAGE =
  "Hello Good Day! 💙\n\nYour payout has been successfully sent! Kindly check your registered payout account and confirm once received. Thank you for your continued trust and support!";
const GROUP_MS = 10 * 60_000;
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
  const rtdb = getDatabase();
  const now = Date.now();
  const metaRef = rtdb.ref(`community/inboxMeta/${uid}`);
  const meta = ((await metaRef.once("value")).val() ?? null) as { lastFrom?: string; lastAt?: number; adminReadAt?: number; name?: string } | null;
  const waiting = !!meta && meta.lastFrom !== undefined && meta.lastFrom !== "admin" && (meta.lastAt ?? 0) > (meta.adminReadAt ?? 0);
  const id = rtdb.ref(`community/inbox/${uid}`).push().key as string;
  const upd: Record<string, unknown> = {
    [`community/inbox/${uid}/${id}`]: { from: "admin", name: "Admin", kind: "text", text: text.slice(0, 1000), at: now, auto: "payout" },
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

/**
 * Claim and send for one released withdrawal. Returns what happened. The claim
 * (stamp on the withdrawal + the member's last-sent time) is one transaction,
 * so two triggers or a trigger and the admin button can't both send.
 */
export async function sendPayoutMessage(withdrawalId: string, cfg?: Cfg): Promise<"sent" | "grouped" | "already" | "off" | string> {
  const c = cfg ?? (await config());
  if (!c.enabled) return "off";
  const wRef = db.collection("withdrawals").doc(withdrawalId);
  const first = (await wRef.get()).data() as W | undefined;
  if (!first || first.status !== "released") return "not released";
  if (first.releaseMessageAt) return "already";
  const m = await memberOf(first.userId);
  const skip = skipReason(first, m);
  if (skip) return skip;

  const now = Date.now();
  const outcome = await db.runTransaction(async (tx) => {
    const lastRef = db.collection("payout_messages").doc(first.userId);
    const [w, last] = await Promise.all([tx.get(wRef), tx.get(lastRef)]);
    const d = w.data() as W | undefined;
    if (!d || d.status !== "released" || d.releaseMessageAt) return "already" as const;
    const lastAt = Number(last.data()?.lastAt ?? 0);
    if (now - lastAt < GROUP_MS) {
      tx.update(wRef, { releaseMessageAt: now, releaseMessageGrouped: true });
      return "grouped" as const;
    }
    tx.update(wRef, { releaseMessageAt: now });
    tx.set(lastRef, { lastAt: now, withdrawalId }, { merge: true });
    return "sent" as const;
  });
  if (outcome !== "sent") return outcome;
  const first_ = (m!.name.split(/\s+/)[0] || "").slice(0, 30);
  await post(first.userId, m!, fillPayoutMessage(c.text, first_, first.amount));
  logger.info("payout message sent", { withdrawalId, uid: first.userId });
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
    // a few at a time; the claim transaction keeps one message per member even when two of their payouts run together
    const todo = rows.filter((r) => r.state === "waiting");
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map(async (r) => {
        const out = await sendPayoutMessage(r.id, cfg).catch((e) => { logger.error("payout message failed", { id: r.id, e: String(e) }); return "failed"; });
        if (out === "sent") sentNow += 1;
        r.state = out === "sent" || out === "grouped" || out === "already" ? "sent" : out;
        if (r.state === "sent") r.sentAt = Date.now();
      }));
    }
  }
  if (send) {
    await db.collection("admin_audit").add({ type: "payout_message_today", count: sentNow, day: start, by: adminUid, at: Date.now() });
  }
  return { enabled: cfg.enabled, day: start, rows, sentNow };
});
