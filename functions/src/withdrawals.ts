import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getDatabase } from "firebase-admin/database";
import { logger } from "firebase-functions";
import { db } from "./init";
import { FieldValue } from "firebase-admin/firestore";
import { grantBonusSpins } from "./events";
import { payoutKey, raiseFlag } from "./moderation";
import { sendPayoutMessage } from "./payoutMessage";
import { mergeWithdrawalSchedule, releaseDateFor, formatReleaseDate, type WithdrawalScheduleConfig } from "./withdrawalSchedule";

type Withdrawal = {
  userId: string;
  amount: number;
  destination?: string;
  /** pending → approved (being processed) → released (money sent); or rejected (refunded) before release. */
  status: "pending" | "approved" | "released" | "rejected";
  createdAt: number;
  scheduledReleaseAt?: number | null;
  note?: string;
  releasedAt?: number;
  releaseRef?: string;
  /** Set by the one-time move of old "approved" (= already sent) records to "released": no notice. */
  migratedRelease?: boolean;
};

const peso = (n: number) => `₱${(Number.isFinite(n) ? n : 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const PAYOUT_LABEL: Record<string, string> = { gotyme: "GoTyme", gcash: "GCash", bankTransfer: "Bank transfer" };
const MAX_WITHDRAWAL = 100_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

type PayoutMethod = { type?: string; accountName?: string; accountNumber?: string; bankName?: string };

/** "GCash · Juan Dela Cruz · ···· 4567" — built from the member's SAVED payout method. */
function destinationOf(m: PayoutMethod): string {
  const provider = m.type === "bankTransfer" && m.bankName ? m.bankName : PAYOUT_LABEL[m.type ?? ""] ?? "Payout";
  const num = String(m.accountNumber ?? "").replace(/\s+/g, "");
  const tail = num.length <= 4 ? num : `···· ${num.slice(-4)}`;
  return `${provider} · ${String(m.accountName ?? "").slice(0, 80)} · ${tail}`.slice(0, 200);
}

/** Everything needed to send the money, frozen on the request. */
export function payoutSnapshot(m: PayoutMethod): { type: string; provider: string; accountName: string; accountNumber: string; bankName?: string } {
  const provider = m.type === "bankTransfer" && m.bankName ? m.bankName : PAYOUT_LABEL[m.type ?? ""] ?? "Payout";
  return {
    type: String(m.type ?? ""),
    provider,
    accountName: String(m.accountName ?? "").slice(0, 120),
    accountNumber: String(m.accountNumber ?? "").replace(/\s+/g, "").slice(0, 60),
    ...(m.bankName ? { bankName: String(m.bankName).slice(0, 80) } : {}),
  };
}

/**
 * A member asks to withdraw from their wallet. The wallet debit and the request
 * are ONE transaction, so money can't leave the wallet without a request, and a
 * request can't exist without the debit behind it. Name, email, destination and
 * release date all come from the server's copy — nothing the caller sends is
 * trusted except the amount.
 */
export const requestWithdrawal = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  const uid = request.auth.uid;
  const raw = (request.data as { amount?: unknown } | undefined)?.amount;
  if (typeof raw !== "number" || !Number.isFinite(raw)) throw new HttpsError("invalid-argument", "Enter an amount.");
  const amount = round2(raw);
  if (amount > MAX_WITHDRAWAL) throw new HttpsError("invalid-argument", "That amount is too large.");

  const settings = await db.doc("settings/platform").get();
  const schedule: WithdrawalScheduleConfig = mergeWithdrawalSchedule(
    settings.exists ? (settings.data()?.withdrawalSchedule as Partial<WithdrawalScheduleConfig>) : null,
  );
  // The minimum is the admin's setting, enforced here — the form's own check is only a courtesy.
  if (amount < schedule.minAmount) throw new HttpsError("invalid-argument", `The minimum withdrawal is ${peso(schedule.minAmount)}.`);
  const now = Date.now();
  const userRef = db.collection("users").doc(uid);
  const wRef = db.collection("withdrawals").doc();

  // A payout account that belongs to a banned member: flag this account for review and hold withdrawals.
  const pre = (await userRef.get()).data() as { profile?: { name?: string; email?: string }; payoutMethod?: PayoutMethod } | undefined;
  if (pre?.payoutMethod?.accountNumber) {
    const b = (await db.collection("banned_payouts").doc(payoutKey(pre.payoutMethod.type ?? "", pre.payoutMethod.accountNumber)).get()).data() as { fromUid?: string } | undefined;
    if (b && b.fromUid !== uid) {
      await raiseFlag(uid, pre, ["banned payout account"], b.fromUid ?? "", true);
      throw new HttpsError("failed-precondition", "Withdrawals are on hold for a quick review. Please message the admin.");
    }
  }

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Account not found.");
    const u = snap.data() as { profile?: { name?: string; email?: string }; balances?: { wallet?: number }; payoutMethod?: PayoutMethod; banned?: unknown; withdrawHold?: boolean };
    if (u.banned) throw new HttpsError("permission-denied", "This account is suspended.");
    if (u.withdrawHold === true) throw new HttpsError("failed-precondition", "Withdrawals are on hold for a quick review. Please message the admin.");
    const method = u.payoutMethod;
    if (!method || !method.type || !method.accountNumber) {
      throw new HttpsError("failed-precondition", "Set up your mode of payout first.");
    }
    const wallet = Number(u.balances?.wallet ?? 0);
    if (!Number.isFinite(wallet) || wallet < amount) throw new HttpsError("failed-precondition", "Insufficient wallet balance.");
    tx.update(userRef, { "balances.wallet": round2(wallet - amount) });
    tx.set(wRef, {
      userId: uid,
      userName: String(u.profile?.name ?? "").slice(0, 80),
      userEmail: String(u.profile?.email ?? request.auth?.token.email ?? "").slice(0, 120),
      amount,
      type: "short-term",
      destination: destinationOf(method),
      // the full details the admin pays to, as they were when the member asked (admin-only screen)
      payout: payoutSnapshot(method),
      status: "pending",
      createdAt: now,
      scheduledReleaseAt: releaseDateFor(now, schedule),
    });
  });
  return { ok: true, id: wRef.id, amount };
});

/**
 * Bell notifications for the withdrawal lifecycle. Members can't write their
 * own notifications (rules), so this runs server-side on every change to a
 * withdrawals doc:
 *   created             → "request received" with the scheduled release date
 *   pending → approved  → "approved, being processed" with the expected release date
 *   approved → released → "released" with the reference number (and the event bonus spin)
 *   → rejected          → "rejected" (wallet refunded by the admin action)
 */
export const onWithdrawalWritten = onDocumentWritten({ document: "withdrawals/{id}", timeoutSeconds: 120 }, async (event) => {
  const before = event.data?.before.exists ? (event.data.before.data() as Withdrawal) : null;
  const after = event.data?.after.exists ? (event.data.after.data() as Withdrawal) : null;
  if (!after || !after.userId) return;

  const now = Date.now();
  const write = (data: { type: string; title: string; body: string; amount: number }) =>
    db.collection("users").doc(after.userId).collection("notifications").add({ ...data, withdrawalId: event.params.id, at: now, read: false });

  if (!before) {
    // Fill in the release date if the client didn't (older app bundle).
    let releaseAt = after.scheduledReleaseAt ?? null;
    if (releaseAt == null) {
      const s = await db.doc("settings/platform").get();
      const cfg: WithdrawalScheduleConfig = mergeWithdrawalSchedule(s.exists ? (s.data()?.withdrawalSchedule as Partial<WithdrawalScheduleConfig>) : null);
      releaseAt = releaseDateFor(after.createdAt ?? now, cfg);
      if (releaseAt != null) await event.data!.after.ref.update({ scheduledReleaseAt: releaseAt }).catch(() => {});
    }
    await write({
      type: "withdrawal",
      title: `Withdrawal request received — ${peso(after.amount)}`,
      body: releaseAt != null
        ? `Scheduled for release on ${formatReleaseDate(releaseAt, { withYear: true })}${after.destination ? ` to ${after.destination}` : ""}. Funds are held until then.`
        : `Pending admin approval${after.destination ? ` · ${after.destination}` : ""}.`,
      amount: after.amount,
    });
    return;
  }

  // An admin undid a release (adminUndoRelease): that function tells the member itself, if asked.
  if (before.status === "released" && after.status !== "released") return;

  if (before.status === after.status) {
    // An admin moved a pending withdrawal's release date.
    const was = before.scheduledReleaseAt ?? null, is = after.scheduledReleaseAt ?? null;
    if ((after.status === "pending" || after.status === "approved") && is != null && is !== was) {
      await write({
        type: "withdrawal",
        title: `Withdrawal release date moved — ${peso(after.amount)}`,
        body: `Now scheduled for ${formatReleaseDate(is, { withYear: true })}${was != null ? ` (was ${formatReleaseDate(was)})` : ""}. Funds are held until then.`,
        amount: after.amount,
      });
    }
    return;
  }
  if (after.status === "approved") {
    const at = after.scheduledReleaseAt ?? null;
    await write({
      type: "withdrawal",
      title: `Withdrawal approved — ${peso(after.amount)}`,
      body: at != null && at + 86_400_000 > now
        ? `Being processed. Release expected ${formatReleaseDate(at, { withYear: true })}${after.destination ? ` to ${after.destination}` : ""}.`
        : `Being processed. It will be released shortly${after.destination ? ` to ${after.destination}` : ""}.`,
      amount: after.amount,
    });
  } else if (after.status === "released") {
    if (after.migratedRelease) return; // old record re-labelled, already announced when it was approved
    grantBonusSpins(after.userId, "withdrawal").catch(() => {});
    await write({
      type: "withdrawal",
      title: `Withdrawal released — ${peso(after.amount)}`,
      body: `Sent${after.destination ? ` to ${after.destination}` : ""}.${after.releaseRef ? ` Reference ${after.releaseRef}.` : ""}`,
      amount: after.amount,
    });
    // the admin's "payout sent" message in the member's private chat (Admin › Withdrawals › Message)
    // wait 30 s so a bulk release has stamped all of this member's payouts; they go out as one message with the total
    await sendPayoutMessage(event.params.id, undefined, 30_000).catch((e) => logger.error("payout message failed", { id: event.params.id, e: String(e) }));
  } else if (after.status === "rejected") {
    await write({
      type: "withdrawal",
      title: `Withdrawal rejected — ${peso(after.amount)} returned to your wallet`,
      body: after.note ? `Reason: ${after.note}` : "The amount is back in your wallet.",
      amount: after.amount,
    });
  }
  logger.info("withdrawal notification", { id: event.params.id, status: after.status });
});

/**
 * Admin approves (pending → approved, still to be sent) or rejects (pending or
 * approved → rejected, wallet refunded). The time is the SERVER's clock (an
 * admin device with a wrong date once stamped approvals 36 hours early), and
 * each decision is one transaction, so a double-click can't refund twice.
 * A released withdrawal can't be rejected: the money has gone.
 */
export const adminDecideWithdrawal = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  if (!adminUid) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(adminUid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const d = (request.data ?? {}) as { id?: unknown; decision?: unknown; note?: unknown };
  const id = typeof d.id === "string" ? d.id : "";
  const decision = d.decision === "approve" || d.decision === "reject" ? d.decision : null;
  const note = typeof d.note === "string" ? d.note.trim().slice(0, 300) : "";
  if (!id || !/^[A-Za-z0-9]{6,40}$/.test(id)) throw new HttpsError("invalid-argument", "Pick a withdrawal.");
  if (!decision) throw new HttpsError("invalid-argument", "Approve or reject.");

  const wRef = db.collection("withdrawals").doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(wRef);
    if (!snap.exists) throw new HttpsError("not-found", "That withdrawal no longer exists.");
    const w = snap.data() as Withdrawal & { status?: string };
    const can = decision === "approve" ? w.status === "pending" : w.status === "pending" || w.status === "approved";
    if (!can) throw new HttpsError("failed-precondition", `This withdrawal is already ${w.status === "approved" ? "approved" : w.status}.`);
    const now = Date.now();
    const userRef = db.collection("users").doc(w.userId);
    const u = await tx.get(userRef);
    // a banned member's money stays put until an admin unbans them (rejecting still refunds the wallet)
    if (decision === "approve" && u.exists && (u.data() as { banned?: unknown }).banned) {
      throw new HttpsError("failed-precondition", "This member is banned. Reject the withdrawal, or unban them first.");
    }
    if (decision === "reject") {
      if (u.exists) tx.update(userRef, { "balances.wallet": FieldValue.increment(Number(w.amount) || 0) });
    }
    tx.update(wRef, {
      status: decision === "approve" ? "approved" : "rejected",
      processedAt: now,
      processedBy: adminUid,
      ...(decision === "approve" ? { approvedAt: now, approvedBy: adminUid } : {}),
      ...(note ? { note } : {}),
    });
    return { ok: true, status: decision === "approve" ? "approved" : "rejected", processedAt: now };
  });
});

/**
 * Admin marks approved withdrawals RELEASED once the money has actually been
 * sent: one or many at a time (payout day), each with an optional transfer
 * reference and an optional screenshot (Storage withdrawal-proofs/, admins
 * only). Each one is its own transaction; anything not "approved" any more, or
 * whose member was banned meanwhile, is skipped and reported back.
 */
export const adminReleaseWithdrawals = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  if (!adminUid) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(adminUid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const raw = (request.data as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpsError("invalid-argument", "Pick at least one withdrawal.");
  if (raw.length > 100) throw new HttpsError("invalid-argument", "Release at most 100 at a time.");
  const items = raw.map((x) => {
    const o = (x ?? {}) as { id?: unknown; ref?: unknown; proofPath?: unknown };
    const id = typeof o.id === "string" ? o.id : "";
    if (!/^[A-Za-z0-9]{6,40}$/.test(id)) throw new HttpsError("invalid-argument", "Pick a withdrawal.");
    const ref = typeof o.ref === "string" ? o.ref.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    const proofPath = typeof o.proofPath === "string" && o.proofPath.startsWith(`withdrawal-proofs/${id}/`) ? o.proofPath.slice(0, 200) : "";
    return { id, ref, proofPath };
  });

  const released: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const it of items) {
    try {
      await db.runTransaction(async (tx) => {
        const wRef = db.collection("withdrawals").doc(it.id);
        const snap = await tx.get(wRef);
        if (!snap.exists) throw new Error("no longer exists");
        const w = snap.data() as Withdrawal;
        if (w.status !== "approved") throw new Error(w.status === "pending" ? "not approved yet" : `already ${w.status}`);
        const u = await tx.get(db.collection("users").doc(w.userId));
        if (u.exists && (u.data() as { banned?: unknown }).banned) throw new Error("member is banned");
        tx.update(wRef, {
          status: "released",
          releasedAt: Date.now(),
          releasedBy: adminUid,
          ...(it.ref ? { releaseRef: it.ref } : {}),
          ...(it.proofPath ? { releaseProofPath: it.proofPath } : {}),
        });
      });
      released.push(it.id);
    } catch (e) {
      skipped.push({ id: it.id, reason: e instanceof Error ? e.message : "failed" });
    }
  }
  return { ok: true, released, skipped };
});

/**
 * Admin deletes a REJECTED withdrawal: the request and its bell notices are
 * removed, so it disappears from the member's history too. The wallet was
 * already refunded when it was rejected, so no money moves. A copy of the
 * request goes to the admin audit.
 */
export const adminDeleteWithdrawal = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  if (!adminUid) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(adminUid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const id = typeof request.data?.id === "string" ? request.data.id : "";
  if (!id || !/^[A-Za-z0-9_-]{6,60}$/.test(id)) throw new HttpsError("invalid-argument", "Pick a withdrawal.");
  const wRef = db.collection("withdrawals").doc(id);
  const snap = await wRef.get();
  if (!snap.exists) throw new HttpsError("not-found", "That withdrawal no longer exists.");
  const w = snap.data() as Withdrawal & { status?: string; userName?: string; amount?: number; createdAt?: number; processedAt?: number; note?: string };
  if (w.status !== "rejected") throw new HttpsError("failed-precondition", "Only rejected withdrawals can be deleted.");
  const notes = await db.collection("users").doc(w.userId).collection("notifications").where("withdrawalId", "==", id).get();
  const batch = db.batch();
  batch.delete(wRef);
  for (const n of notes.docs) batch.delete(n.ref);
  batch.set(db.collection("admin_audit").doc(), {
    type: "withdrawal_deleted", uid: w.userId, userName: w.userName ?? "", withdrawalId: id,
    title: `Rejected withdrawal deleted: ${w.userName ?? "a member"}, ₱${Number(w.amount ?? 0).toLocaleString("en-PH")}`,
    subtitle: w.note ? `Reason it was rejected: ${String(w.note).slice(0, 200)}` : "",
    snapshot: { ...w }, by: adminUid, at: Date.now(),
  });
  await batch.commit();
  return { ok: true, notices: notes.size };
});

/**
 * Admin: undo a release made by mistake (the money was NOT sent). The
 * withdrawal goes back to "pending" (approve it again) or "approved" (goes out
 * with the next release). The wallet is not touched: the amount stays held for
 * this withdrawal. Optionally removes the "Withdrawal released" bell notice and
 * the bonus spin it gave, deletes the automatic "payout sent" chat message (only
 * when that message was for this payout alone) and tells the member the date.
 * Only releases from the last 7 days. Logged as withdrawal_release_undone.
 */
export const adminUndoRelease = onCall({ timeoutSeconds: 60 }, async (request) => {
  const adminUid = request.auth?.uid;
  if (!adminUid) throw new HttpsError("unauthenticated", "Sign in required.");
  const caller = await db.collection("users").doc(adminUid).get();
  if (caller.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
  const d = (request.data ?? {}) as { id?: unknown; to?: unknown; removeNotice?: unknown; removeChat?: unknown; notifyMember?: unknown; reason?: unknown };
  const id = typeof d.id === "string" ? d.id : "";
  if (!/^[A-Za-z0-9]{6,40}$/.test(id)) throw new HttpsError("invalid-argument", "Pick a withdrawal.");
  const to = d.to === "approved" ? "approved" : "pending";
  const reason = typeof d.reason === "string" ? d.reason.trim().slice(0, 300) : "";
  const now = Date.now();
  const wRef = db.collection("withdrawals").doc(id);

  const w = await db.runTransaction(async (tx) => {
    const snap = await tx.get(wRef);
    if (!snap.exists) throw new HttpsError("not-found", "That withdrawal no longer exists.");
    const x = snap.data() as Withdrawal & { userName?: string; releasedAt?: number; releasedBy?: string; releaseMessageAt?: number; scheduledReleaseAt?: number | null };
    if (x.status !== "released") throw new HttpsError("failed-precondition", `This withdrawal is ${x.status}, not released.`);
    if (!x.releasedAt || x.releasedAt < now - 7 * 86_400_000) throw new HttpsError("failed-precondition", "Only releases from the last 7 days can be undone.");
    const del = FieldValue.delete();
    tx.update(wRef, {
      status: to,
      releasedAt: del, releasedBy: del, releaseRef: del, releaseProofPath: del, releaseMessageAt: del, releaseMessageGrouped: del,
      ...(to === "pending" ? { approvedAt: del, approvedBy: del, processedAt: del, processedBy: del } : {}),
      releaseUndone: { at: now, by: adminUid, reason, releasedAt: x.releasedAt, releasedBy: x.releasedBy ?? "", to },
    });
    return { ...x, id };
  });

  const done: string[] = [];
  const userRef = db.collection("users").doc(w.userId);

  if (d.removeNotice !== false) {
    // the "Withdrawal released" notice, and the event bonus spin the release gave (if still unused)
    const notes = await userRef.collection("notifications").where("withdrawalId", "==", id).get();
    const released = notes.docs.filter((n) => String(n.data().title ?? "").startsWith("Withdrawal released"));
    for (const n of released) await n.ref.delete();
    if (released.length) done.push("released notice removed");
    const spins = await userRef.collection("notifications").where("at", ">=", (w.releasedAt ?? now) - 60_000).get(); // one range filter, no composite index
    for (const n of spins.docs) {
      const nd = n.data() as { body?: string; at?: number; eventId?: string };
      if (n.data().type !== "event" || !/withdrawal was released/i.test(nd.body ?? "") || (nd.at ?? 0) > (w.releasedAt ?? now) + 10 * 60_000 || !nd.eventId) continue;
      const sRef = db.collection("events").doc(nd.eventId).collection("spinners").doc(w.userId);
      const took = await db.runTransaction(async (tx) => {
        const s = await tx.get(sRef);
        const bonus = Number(s.data()?.bonus ?? 0);
        if (bonus > 0) tx.update(sRef, { bonus: bonus - 1 });
        tx.delete(n.ref);
        return bonus > 0;
      });
      done.push(took ? "bonus spin taken back" : "bonus spin already used");
    }
  }

  if (d.removeChat !== false && w.releaseMessageAt) {
    // only when that message was for this payout alone (a grouped message also covers other payouts)
    const siblings = await db.collection("withdrawals").where("userId", "==", w.userId).where("releaseMessageAt", "==", w.releaseMessageAt).get();
    if (siblings.docs.some((x) => x.id !== id)) {
      done.push("chat message kept (it also covers other payouts)");
    } else {
      const rtdb = getDatabase();
      const inbox = rtdb.ref(`community/inbox/${w.userId}`);
      const recent = ((await inbox.orderByKey().limitToLast(200).once("value")).val() ?? {}) as Record<string, { auto?: string; at?: number; text?: string; from?: string }>;
      const entries = Object.entries(recent);
      const hit = entries.filter(([, m]) => m.auto === "payout" && Math.abs((m.at ?? 0) - w.releaseMessageAt!) < 2 * 60_000).sort((a, b) => Math.abs((a[1].at ?? 0) - w.releaseMessageAt!) - Math.abs((b[1].at ?? 0) - w.releaseMessageAt!))[0];
      if (hit) {
        const upd: Record<string, unknown> = { [`community/inbox/${w.userId}/${hit[0]}`]: null };
        const rest = entries.filter(([k]) => k !== hit[0]);
        const lastKey = entries[entries.length - 1]?.[0];
        if (lastKey === hit[0]) {
          const prev = rest[rest.length - 1]?.[1];
          upd[`community/inboxMeta/${w.userId}/lastText`] = prev ? String(prev.text ?? "").replace(/\s+/g, " ").slice(0, 120) : "";
          if (prev?.from) upd[`community/inboxMeta/${w.userId}/lastFrom`] = prev.from === "admin" ? "admin" : prev.from;
        }
        await rtdb.ref().update(upd);
        done.push("payout chat message deleted");
      } else done.push("payout chat message not found");
    }
  }

  if (d.notifyMember === true) {
    const at = w.scheduledReleaseAt ?? null;
    await userRef.collection("notifications").add({
      type: "withdrawal",
      title: `Withdrawal update — ${peso(w.amount)}`,
      body: `${at != null ? `Your withdrawal is scheduled for release on ${formatReleaseDate(at, { withYear: true })}.` : "Your withdrawal is still being processed."} The earlier "released" notice was sent by mistake.`,
      amount: w.amount, withdrawalId: id, at: now, read: false,
    });
    done.push("member told");
  }

  await db.collection("admin_audit").add({
    type: "withdrawal_release_undone", uid: w.userId, userName: w.userName ?? "", withdrawalId: id,
    title: `Release undone: ${w.userName ?? "a member"}'s ${peso(w.amount)} withdrawal`,
    subtitle: [`back to ${to === "pending" ? "pending approval" : "approved"}`, reason, ...done].filter(Boolean).join(" · "),
    releasedAt: w.releasedAt ?? null, releasedBy: w.releasedBy ?? "", by: adminUid, at: now,
  });
  return { ok: true, status: to, done };
});
