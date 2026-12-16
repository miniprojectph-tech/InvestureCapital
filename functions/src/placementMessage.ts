import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { db } from "./init";
import { firstNameOf, postAdminMessage } from "./payoutMessage";

/**
 * "Your placement has been approved" — a congratulations message from Admin in
 * the member's private chat when a placement becomes active (Admin › Placement
 * requests › Message).
 *
 * activateInTx queues the placement on placement_messages/{uid} inside the
 * SAME transaction that activates it, so an approval can't happen without its
 * queue entry. The trigger below waits a moment (placements approved together
 * share one message), then claims the queue in a transaction and sends once.
 */
export const DEFAULT_PLACEMENT_MESSAGE =
  "Congratulations {name}! 🎉\n\nYour placement {plan} {term} Plan of {amount} has been approved and is now active.\n\nThank you for your trust in Investure Capital. We're excited to grow with you! 💙";

export type PlacementSource = "request" | "manual" | "wallet" | "event";
export const PLACEMENT_SOURCES: PlacementSource[] = ["request", "manual", "wallet", "event"];
type Queued = { id: string; amount: number; termMonths: number; cycles: number; source: PlacementSource; at: number };
type Cfg = { enabled: boolean; text: string; sources: Record<PlacementSource, boolean> };

/** Placements approved within this window of the first one share one message. */
const GROUP_WAIT_MS = 20_000;
const queueRef = (uid: string) => db.collection("placement_messages").doc(uid);

/** Called from activateInTx (write phase): add the new placement to the member's queue. */
export function queuePlacementMessage(tx: Transaction, uid: string, q: Queued): void {
  tx.set(queueRef(uid), { pending: FieldValue.arrayUnion(q), updatedAt: q.at }, { merge: true });
}

async function config(): Promise<Cfg> {
  const s = (await db.doc("settings/platform").get()).data() as { placementMessage?: { enabled?: boolean; text?: string; sources?: Partial<Record<PlacementSource, boolean>> } } | undefined;
  const p = s?.placementMessage ?? {};
  const sources = Object.fromEntries(PLACEMENT_SOURCES.map((k) => [k, p.sources?.[k] !== false])) as Record<PlacementSource, boolean>;
  return { enabled: p.enabled !== false, text: String(p.text || DEFAULT_PLACEMENT_MESSAGE).slice(0, 1000), sources };
}

const peso = (n: number) => `₱${(Number.isFinite(n) ? n : 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const termOf = (m: number) => `${m} month${m === 1 ? "" : "s"}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const tag = (name: string) => new RegExp(`\\{\\{?\\s*${name}\\s*\\}?\\}`, "gi");

/**
 * Fill the admin's text for one or more placements. Several placements: plan IDs
 * are listed, the amount is the total and "placement … has been / is" become
 * plural. If their terms differ, each plan carries its own term
 * ("IC-A 3 months Plan and IC-B 6 months Plan").
 */
export function fillPlacementMessage(text: string, firstName: string, items: { id: string; amount: number; termMonths: number; cycles: number }[]): string {
  const many = items.length > 1;
  const terms = [...new Set(items.map((i) => i.termMonths))];
  const total = items.reduce((s, i) => s + i.amount, 0);
  let out = text;
  if (many && terms.length > 1) {
    const each = list(items.map((i) => `${i.id} ${termOf(i.termMonths)} Plan`));
    out = out.replace(new RegExp(`${tag("plan").source}\\s*${tag("term").source}\\s*Plan\\b`, "gi"), each);
    out = out.replace(tag("plan"), list(items.map((i) => `${i.id} (${termOf(i.termMonths)})`))).replace(tag("term"), "your chosen terms");
  }
  if (many) {
    out = out.replace(/\bYour placement\b/g, "Your placements").replace(/\bhas been approved and is now active\b/g, "have been approved and are now active");
  }
  return out
    .replace(tag("name"), firstName || "there")
    .replace(tag("plan"), list(items.map((i) => i.id)))
    .replace(tag("term"), termOf(terms[0] ?? 0))
    .replace(tag("amount"), peso(total))
    .replace(tag("payouts"), String(items.reduce((s, i) => s + i.cycles, 0)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Claim this member's queue and send one message for it. Returns what happened. */
export async function sendPlacementMessage(uid: string, waitMs = GROUP_WAIT_MS): Promise<string> {
  if (waitMs > 0) await sleep(waitMs);
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(queueRef(uid));
    const pending = ((snap.data()?.pending ?? []) as Queued[]).filter((q) => q && typeof q.id === "string");
    if (pending.length === 0) return [] as Queued[];
    tx.set(queueRef(uid), { pending: [], updatedAt: Date.now() }, { merge: true });
    return pending;
  });
  if (claimed.length === 0) return "nothing";

  const cfg = await config();
  const items = cfg.enabled ? claimed.filter((q) => cfg.sources[q.source] !== false).sort((a, b) => a.at - b.at) : [];
  const u = await db.collection("users").doc(uid).get();
  const d = (u.data() ?? {}) as { profile?: { name?: string; email?: string }; banned?: unknown };
  const name = String(d.profile?.name ?? "").trim();
  const email = String(d.profile?.email ?? "").toLowerCase();
  const reason = !cfg.enabled ? "off" : items.length === 0 ? "source off" : !u.exists ? "no member record" : email.endsWith("@example.com") ? "test account" : d.banned ? "banned" : null;

  const log = {
    uid,
    name: name || email.split("@")[0] || "Member",
    ids: claimed.map((q) => q.id),
    amount: claimed.reduce((s, q) => s + q.amount, 0),
    approvedAt: Math.min(...claimed.map((q) => q.at)),
    at: Date.now(),
  };
  if (reason) {
    await db.collection("placement_message_log").add({ ...log, state: reason });
    return reason;
  }
  const text = fillPlacementMessage(cfg.text, firstNameOf(name), items);
  await postAdminMessage(uid, { name, email }, text, "placement");
  await db.collection("placement_message_log").add({ ...log, ids: items.map((q) => q.id), amount: items.reduce((s, q) => s + q.amount, 0), state: "sent" });
  return "sent";
}

/** A queue still waiting this long was missed (a lost trigger); the next write sends it. */
const STALE_MS = 3 * 60_000;

/**
 * Fires when a member's queue goes from empty to not-empty — or when something
 * is added to a queue that has been waiting longer than STALE_MS, so a missed
 * trigger can't leave a member without messages for good.
 */
export const onPlacementQueued = onDocumentWritten({ document: "placement_messages/{uid}", timeoutSeconds: 120 }, async (event) => {
  const before = (event.data?.before.data()?.pending ?? []) as Partial<Queued>[];
  const after = (event.data?.after.data()?.pending ?? []) as Partial<Queued>[];
  if (after.length === 0) return;
  const oldest = Math.min(...before.map((q) => (typeof q?.at === "number" ? q.at : Date.now())));
  const stale = before.length > 0 && after.length > before.length && Date.now() - oldest > STALE_MS;
  if (before.length > 0 && !stale) return;
  try {
    const r = await sendPlacementMessage(event.params.uid);
    logger.info("placement message", { uid: event.params.uid, result: r });
  } catch (err) {
    logger.error("placement message failed", { uid: event.params.uid, err });
  }
});
