import { getDatabase } from "firebase-admin/database";
import { db } from "./init";
import { postAdminMessage, firstNameOf } from "./payoutMessage";
import { officeHoursOf, officeStatus, opensPhrase, hoursSummary } from "./officeHoursCore";

/** Skip the automatic reply when an admin wrote in this chat in the last half hour (they're answering live). */
const LIVE_MS = 30 * 60_000;

/**
 * A member wrote to Admin. Outside office hours (admin-set, Manila time) they get
 * ONE friendly automatic reply per closed period saying when we'll answer. The
 * thread stays in "Needs reply" (postAdminMessage leaves a waiting thread alone)
 * and gets an "after hours" mark for the admin Inbox until someone replies.
 */
export async function officeHoursReply(uid: string, now = Date.now()): Promise<string> {
  const cfg = officeHoursOf((await db.doc("settings/platform").get()).data()?.officeHours);
  if (!cfg.enabled) return "off";
  const status = officeStatus(cfg, now);
  if (status.open) return "open";
  const rtdb = getDatabase();

  const recent = await rtdb.ref(`community/inbox/${uid}`).orderByKey().limitToLast(15).once("value");
  let adminLive = false;
  recent.forEach((c) => {
    const v = c.val() as { from?: string; auto?: string; at?: number } | null;
    if (v?.from === "admin" && !v.auto && Number(v.at ?? 0) > now - LIVE_MS) adminLive = true;
  });
  if (adminLive) return "admin-live";

  // One reply per closed period: the period is named by the moment we open again.
  const period = status.opensAt ?? -1;
  const tx = await rtdb.ref(`officeHours/replied/${uid}`).transaction((cur) => (cur === period ? undefined : period));
  if (!tx.committed) return "already";

  const u = (await db.collection("users").doc(uid).get()).data() as { profile?: { name?: string; email?: string } } | undefined;
  const name = String(u?.profile?.name ?? "");
  const email = String(u?.profile?.email ?? "");
  const text = cfg.text
    .replace(/\{name\}/g, firstNameOf(name || email.split("@")[0] || "there"))
    .replace(/\{opens\}/g, opensPhrase(status))
    .replace(/\{hours\}/g, hoursSummary(cfg));
  await postAdminMessage(uid, { name, email }, text, "hours");
  await rtdb.ref(`community/inboxMeta/${uid}/afterHours`).set(now);
  return "sent";
}
