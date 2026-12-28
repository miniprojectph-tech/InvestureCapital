import { onCall, HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { getAuth } from "firebase-admin/auth";
import { getDatabase } from "firebase-admin/database";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "./init";

/**
 * Account bans and sign-up protection (admin only).
 *
 *   bans/{uid}                 the ban record (reason, until, money, what else was blocked)
 *   users/{uid}.banned         { at, until, money } — the member's own record, so payouts/withdrawals can check it
 *   banned_ips/{key}           { ip, until, fromUid }      sign-ups / sign-ins refused (enforced by the
 *                                                          login hooks once the login service is upgraded)
 *   banned_payouts/{key}       { type, number, fromUid }   withdrawals held on any account using it
 *   banned_devices/{id}        { fromUid, at }             sign-ups on that device are refused; an account made
 *                                                          there after the block is suspended on its first visit
 *   sessions/{uid}             { lastIp, ips[], devices[] } recorded once a day per member, for flags + IP bans
 *   account_flags/{uid}        a new account linked to a banned one, for admin review
 *
 * A banned account is DISABLED, not deleted, so its email stays registered and
 * can't be used to sign up again. Every action goes to admin_audit.
 */

const DAY = 86_400_000;
export const DEFAULT_BANNED_MESSAGE = "This account has been suspended. Please contact support if you think this is a mistake.";

// Well-known temporary-inbox services (refused at sign-up while the switch is on).
const THROWAWAY = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com", "sharklasers.com", "grr.la",
  "10minutemail.com", "10minutemail.net", "10minemail.com", "temp-mail.org", "temp-mail.io", "tempmail.com", "tempmail.net", "tempmailo.com",
  "tempmail.plus", "tempmailaddress.com", "tempr.email", "temp-mail.ru", "yopmail.com", "yopmail.net", "yopmail.fr", "trashmail.com",
  "trashmail.de", "trashmail.net", "getnada.com", "nada.email", "dispostable.com", "maildrop.cc", "mailnesia.com", "mailcatch.com",
  "throwawaymail.com", "fakeinbox.com", "fakemail.net", "emailondeck.com", "mohmal.com", "moakt.com", "mintemail.com", "mytemp.email",
  "spamgourmet.com", "spam4.me", "mailpoof.com", "burnermail.io", "inboxkitten.com", "emailfake.com", "fakemailgenerator.com",
  "33mail.com", "anonaddy.me", "mail.tm", "mail.gw", "tmail.ws", "tmpmail.org", "tmpmail.net", "tmpeml.com", "1secmail.com",
  "1secmail.org", "1secmail.net", "esiix.com", "wwjmp.com", "xojxe.com", "yoggm.com", "oosln.com", "vjuum.com", "laafd.com",
  "txcct.com", "dpptd.com", "rteet.com", "dcctb.com", "kzccv.com", "qiott.com", "wuuvo.com", "icznn.com", "ezztt.com",
  "emltmp.com", "linshiyouxiang.net", "byom.de", "discard.email", "discardmail.com", "dropmail.me", "10mail.org", "zetmail.com",
  "spambox.us", "mailforspam.com", "jetable.org", "trash-mail.com", "wegwerfmail.de", "einrot.com", "cuvox.de", "fleckens.hu",
  "gustr.com", "jourrapide.com", "rhyta.com", "superrito.com", "teleworm.us", "armyspy.com", "dayrep.com", "luxusmail.org",
  "minuteinbox.com", "mailtemp.uk", "tempinbox.com", "tempemail.co", "instantemailaddress.com", "emailtemporanea.com",
  "correotemporal.org", "crazymailing.com", "mailbox.in.ua", "harakirimail.com", "mail7.io", "inboxbear.com", "trbvm.com",
]);

export const emailDomain = (email: string) => (email.split("@")[1] ?? "").trim().toLowerCase();
export const isThrowaway = (email: string) => {
  const d = emailDomain(email);
  if (!d) return false;
  if (THROWAWAY.has(d)) return true;
  // sub-domains of a listed service (e.g. x.mailinator.com)
  return [...THROWAWAY].some((t) => d.endsWith(`.${t}`));
};

export type SecurityConfig = { blockThrowaway: boolean; signupsPerIpPerDay: number; botCheck: boolean; bannedMessage: string; blockBannedDevices: boolean };
export async function loadSecurity(): Promise<SecurityConfig> {
  const s = ((await db.doc("settings/platform").get()).data()?.security ?? {}) as Partial<SecurityConfig>;
  const n = Math.round(Number(s.signupsPerIpPerDay));
  return {
    blockThrowaway: s.blockThrowaway !== false,
    blockBannedDevices: s.blockBannedDevices !== false,
    signupsPerIpPerDay: Number.isFinite(n) && n >= 1 && n <= 50 ? n : 3,
    botCheck: s.botCheck === true,
    bannedMessage: typeof s.bannedMessage === "string" && s.bannedMessage.trim() ? s.bannedMessage.trim().slice(0, 300) : DEFAULT_BANNED_MESSAGE,
  };
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
/** "112.198.1.2" / IPv6 → a safe document id. */
export const ipKey = (ip: string) => ip.replace(/[^A-Za-z0-9.:]/g, "_").replace(/\//g, "_").slice(0, 80);
/** Digits only for GCash / GoTyme / bank numbers, so spaces or dashes don't dodge a ban. */
export const payoutKey = (type: string, number: string) => `${str(type, 20) || "other"}_${number.replace(/\D/g, "").slice(0, 30)}`;

/** The caller's IP, as seen by the function's front end. */
export function callerIp(request: CallableRequest<unknown>): string {
  const xf = request.rawRequest?.headers?.["x-forwarded-for"];
  const first = (Array.isArray(xf) ? xf[0] : xf ?? "").split(",")[0].trim();
  return str(first || request.rawRequest?.ip || "", 64);
}

async function assertAdmin(uid: string | undefined) {
  if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");
  const snap = await db.collection("users").doc(uid).get();
  if (snap.data()?.isAdmin !== true) throw new HttpsError("permission-denied", "Admin role required.");
}

const audit = (entry: Record<string, unknown>) => db.collection("admin_audit").add({ ...entry, at: Date.now() });

// ---------------------------------------------------------------------------
// Public (no sign-in needed)
// ---------------------------------------------------------------------------

/**
 * The sign-in screen asks this when sign-in is refused with "account disabled":
 * the admin's banned message, plus the end date for a temporary ban.
 */
export const getBanNotice = onCall(async (request) => {
  const email = str((request.data as { email?: unknown } | undefined)?.email, 200).toLowerCase();
  const sec = await loadSecurity();
  if (!email || !email.includes("@")) return { banned: false };
  try {
    const u = await getAuth().getUserByEmail(email);
    if (!u.disabled) return { banned: false };
    const ban = (await db.collection("bans").doc(u.uid).get()).data() as { status?: string; until?: number | null } | undefined;
    return { banned: true, message: sec.bannedMessage, until: ban?.status === "active" ? ban.until ?? null : null };
  } catch {
    return { banned: false };
  }
});

/** Sign-up asks this first: refused emails get a plain message before an account is made. */
export const DEVICE_BLOCKED_MESSAGE = "New accounts can't be created on this device. Please contact support if you think this is a mistake.";
const DEVICE_RE = /^[A-Za-z0-9_-]{8,40}$/;

export const checkSignup = onCall(async (request) => {
  const d = (request.data ?? {}) as { email?: unknown; device?: unknown };
  const email = str(d.email, 200).toLowerCase();
  const device = str(d.device, 40);
  const sec = await loadSecurity();
  if (sec.blockThrowaway && isThrowaway(email)) {
    return { ok: false, message: "Please sign up with your regular email address, such as Gmail or Yahoo." };
  }
  // a banned member's phone / browser: no new account
  if (sec.blockBannedDevices && DEVICE_RE.test(device) && (await db.collection("banned_devices").doc(device).get()).exists) {
    logger.info("sign-up refused: banned device", { device });
    return { ok: false, message: DEVICE_BLOCKED_MESSAGE };
  }
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Members: a daily session note (IP + device) → flags for accounts linked to a banned one
// ---------------------------------------------------------------------------

type DeviceSeen = { id: string; at: number; first?: number; ip?: string; ua?: string };
type Session = { lastIp?: string; lastAt?: number; ips?: { ip: string; at: number }[]; devices?: DeviceSeen[]; deviceIds?: string[]; ipList?: string[] };

/** "Android · Chrome" from a user-agent header (only this short label is kept). */
export function deviceLabel(ua: string): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "";
  const br = /FBAN|FBAV|FB_IAB/.test(ua) ? "Facebook app" : /Instagram/.test(ua) ? "Instagram app" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  return [os, br].filter(Boolean).join(" · ") || "Unknown device";
}

export const recordSession = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");
  const device = str((request.data as { device?: unknown } | undefined)?.device, 40);
  const ip = callerIp(request);
  const now = Date.now();
  const ref = db.collection("sessions").doc(uid);
  const cur = ((await ref.get()).data() ?? {}) as Session;
  const ips = [{ ip, at: now }, ...(cur.ips ?? []).filter((x) => x.ip !== ip)].filter((x) => x.ip).slice(0, 10);
  const uaRaw = request.rawRequest?.headers?.["user-agent"];
  const ua = deviceLabel(str(Array.isArray(uaRaw) ? uaRaw[0] : uaRaw ?? "", 400));
  const prev = (cur.devices ?? []).find((x) => x.id === device);
  const devices: DeviceSeen[] = DEVICE_RE.test(device)
    ? [{ id: device, at: now, first: prev?.first ?? prev?.at ?? now, ip, ua }, ...(cur.devices ?? []).filter((x) => x.id !== device)].slice(0, 5)
    : cur.devices ?? [];
  // flat lists so the admin "linked accounts" lookup can search by device / IP
  await ref.set({ lastIp: ip, lastAt: now, ips, devices, deviceIds: devices.map((d) => d.id), ipList: ips.map((x) => x.ip) }, { merge: true });

  // Linked to a banned account? (IP, device or payout account) → flag for review.
  const reasons: string[] = [];
  let linkedUid = "";
  let deviceBlock: { fromUid?: string; fromName?: string; at?: number } | undefined;
  if (ip) {
    const b = (await db.collection("banned_ips").doc(ipKey(ip)).get()).data() as { until?: number | null; fromUid?: string } | undefined;
    if (b && (b.until == null || b.until > now) && b.fromUid !== uid) { reasons.push("same IP"); linkedUid = b.fromUid ?? linkedUid; }
  }
  if (devices[0] && devices[0].id === device) {
    const b = (await db.collection("banned_devices").doc(device).get()).data() as { fromUid?: string; fromName?: string; at?: number } | undefined;
    if (b && b.fromUid !== uid) { reasons.push("same device"); linkedUid = b.fromUid ?? linkedUid; deviceBlock = b; }
  }
  const userSnap = await db.collection("users").doc(uid).get();
  const u = userSnap.data() as { isAdmin?: boolean; banned?: unknown; profile?: { name?: string; email?: string }; payoutMethod?: { type?: string; accountNumber?: string } } | undefined;

  // An account made on a banned device AFTER the block (it got past the sign-up check): suspend it now.
  // Accounts that were already on that phone before the ban (family, shared phone) are only flagged.
  if (deviceBlock && u && u.isAdmin !== true && !u.banned && (await loadSecurity()).blockBannedDevices) {
    const created = Date.parse((await getAuth().getUser(uid)).metadata.creationTime);
    // an admin who unbanned this account already decided: only flag from then on
    const lifted = (await db.collection("bans").doc(uid).get()).data()?.status === "lifted";
    if (!lifted && Number.isFinite(created) && created >= (deviceBlock.at ?? Infinity)) {
      await autoBan(uid, u, deviceBlock);
      return { ok: true, banned: true };
    }
  }
  if (u?.payoutMethod?.accountNumber) {
    const b = (await db.collection("banned_payouts").doc(payoutKey(u.payoutMethod.type ?? "", u.payoutMethod.accountNumber)).get()).data() as { fromUid?: string } | undefined;
    if (b && b.fromUid !== uid) { reasons.push("banned payout account"); linkedUid = b.fromUid ?? linkedUid; }
  }
  if (reasons.length) await raiseFlag(uid, u, reasons, linkedUid, reasons.includes("banned payout account"));
  return { ok: true };
});

/** Suspend a new account made on a banned member's device (same effect as a permanent ban, money frozen). */
async function autoBan(uid: string, u: { profile?: { name?: string; email?: string } }, b: { fromUid?: string; fromName?: string }) {
  const now = Date.now();
  const name = str(u.profile?.name, 60), email = str(u.profile?.email, 120);
  const reason = `Automatic: same device as ${b.fromName || "a banned member"}`;
  await getAuth().updateUser(uid, { disabled: true });
  await getAuth().revokeRefreshTokens(uid);
  const batch = db.batch();
  batch.set(db.collection("bans").doc(uid), { uid, name, email, reason, reasonTag: "Multiple accounts", until: null, money: "freeze", status: "active", by: "system", auto: true, linkedUid: b.fromUid ?? "", at: now });
  batch.set(db.collection("users").doc(uid), { banned: { at: now, until: null, money: "freeze", auto: true } }, { merge: true });
  batch.set(db.collection("account_flags").doc(uid), { uid, name, email, reasons: ["same device"], linkedUid: b.fromUid ?? "", linkedName: b.fromName ?? "", status: "dismissed", autoBanned: true, at: now }, { merge: true });
  await batch.commit();
  await getDatabase().ref().update({
    [`community/muted/${uid}`]: { name: (name || email).slice(0, 40), at: now, ban: true },
    [`community/status/${uid}`]: null,
  }).catch((e) => logger.warn("auto-ban: chat clean-up failed", { uid, e: String(e) }));
  await audit({ type: "member_auto_banned", uid, userName: name, title: `Auto-suspended ${name || email}`, subtitle: reason, linkedUid: b.fromUid ?? "", by: "system" });
}

/** Create or update the review flag; a payout match also holds withdrawals. Dismissed reasons don't come back. */
export async function raiseFlag(uid: string, u: { profile?: { name?: string; email?: string } } | undefined, reasons: string[], linkedUid: string, holdWithdrawals: boolean) {
  const ref = db.collection("account_flags").doc(uid);
  const cur = ((await ref.get()).data() ?? {}) as { reasons?: string[]; dismissed?: string[]; status?: string };
  const fresh = reasons.filter((r) => !(cur.dismissed ?? []).includes(r));
  if (!fresh.length) return;
  const linked = linkedUid ? (await db.collection("users").doc(linkedUid).get()).data() as { profile?: { name?: string; email?: string } } | undefined : undefined;
  await ref.set({
    uid,
    name: str(u?.profile?.name, 60),
    email: str(u?.profile?.email, 120),
    reasons: [...new Set([...(cur.status === "open" ? cur.reasons ?? [] : []), ...fresh])],
    linkedUid,
    linkedName: str(linked?.profile?.name, 60) || str(linked?.profile?.email, 120),
    status: "open",
    at: Date.now(),
  }, { merge: true });
  if (holdWithdrawals) await db.collection("users").doc(uid).set({ withdrawHold: true }, { merge: true });
}

// ---------------------------------------------------------------------------
// Admin: ban / unban / flags / IP bans
// ---------------------------------------------------------------------------

type BanArgs = { uid?: unknown; reason?: unknown; reasonTag?: unknown; days?: unknown; money?: unknown; banIp?: unknown; ipDays?: unknown; banPayout?: unknown; banDevice?: unknown };
export const BAN_REASONS = ["Multiple accounts", "Fake receipt", "Scam or abuse in chat", "Payout fraud", "Other"];
const reasonTagOf = (v: unknown) => (typeof v === "string" && BAN_REASONS.includes(v) ? v : "");

export const adminBanMember = onCall({ timeoutSeconds: 60 }, async (request) => {
  const adminUid = request.auth?.uid;
  await assertAdmin(adminUid);
  const a = (request.data ?? {}) as BanArgs;
  const uid = str(a.uid, 128);
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  if (uid === adminUid) throw new HttpsError("failed-precondition", "You can't ban your own account.");
  const reason = str(a.reason, 300);
  const reasonTag = reasonTagOf(a.reasonTag);
  const days = a.days === 7 || a.days === 30 ? a.days : null;
  const ipDays = a.ipDays === 7 || a.ipDays === 30 ? a.ipDays : a.ipDays === null ? null : 30;
  const money = a.money === "hold" ? "hold" : "freeze";
  const now = Date.now();
  const until = days ? now + days * DAY : null;

  const userRef = db.collection("users").doc(uid);
  const [userSnap, sessSnap] = await Promise.all([userRef.get(), db.collection("sessions").doc(uid).get()]);
  if (!userSnap.exists) throw new HttpsError("not-found", "That member no longer exists.");
  const u = userSnap.data() as { isAdmin?: boolean; profile?: { name?: string; email?: string }; payoutMethod?: { type?: string; accountNumber?: string } };
  if (u.isAdmin === true) throw new HttpsError("failed-precondition", "Admin accounts can't be banned. Remove the admin role first.");
  const sess = (sessSnap.data() ?? {}) as Session;
  const name = str(u.profile?.name, 60);
  const email = str(u.profile?.email, 120);

  // the sign-in itself: disabled (email stays taken) and every session ends
  await getAuth().updateUser(uid, { disabled: true });
  await getAuth().revokeRefreshTokens(uid);

  const blocked: Record<string, unknown> = {};
  const batch = db.batch();
  if (a.banIp === true && sess.lastIp) {
    const ipUntil = ipDays ? now + ipDays * DAY : null;
    batch.set(db.collection("banned_ips").doc(ipKey(sess.lastIp)), { ip: sess.lastIp, until: ipUntil, fromUid: uid, fromName: name || email, by: adminUid, at: now });
    blocked.ip = sess.lastIp;
    blocked.ipUntil = ipUntil;
  }
  if (a.banPayout === true && u.payoutMethod?.accountNumber) {
    const key = payoutKey(u.payoutMethod.type ?? "", u.payoutMethod.accountNumber);
    batch.set(db.collection("banned_payouts").doc(key), { type: str(u.payoutMethod.type, 20), number: u.payoutMethod.accountNumber.replace(/\D/g, ""), fromUid: uid, fromName: name || email, by: adminUid, at: now });
    blocked.payout = key;
  }
  if (a.banDevice === true && sess.devices?.length) {
    for (const d of sess.devices.slice(0, 3)) batch.set(db.collection("banned_devices").doc(d.id), { fromUid: uid, fromName: name || email, by: adminUid, at: now });
    blocked.devices = sess.devices.slice(0, 3).map((d) => d.id);
  }
  batch.set(db.collection("bans").doc(uid), { uid, name, email, reason, reasonTag, until, money, status: "active", by: adminUid, at: now, ...blocked });
  batch.set(userRef, { banned: { at: now, until, money } }, { merge: true });
  await batch.commit();

  // out of the chats straight away (posting is refused for muted members), status gone
  await getDatabase().ref().update({
    [`community/muted/${uid}`]: { name: (name || email).slice(0, 40), at: now, ban: true },
    [`community/status/${uid}`]: null,
  }).catch((e) => logger.warn("ban: chat clean-up failed", { uid, e: String(e) }));

  await audit({ type: "member_banned", uid, userName: name, title: `Banned ${name || email}${until ? ` until ${new Date(until).toISOString().slice(0, 10)}` : " permanently"}`, subtitle: [reasonTag, reason].filter(Boolean).join(" · ") || null, money, blocked, by: adminUid });
  return { ok: true, until, blocked };
});

async function liftBan(uid: string, by: string, auto = false) {
  const ref = db.collection("bans").doc(uid);
  const ban = (await ref.get()).data() as { status?: string; name?: string; email?: string } | undefined;
  await getAuth().updateUser(uid, { disabled: false }).catch((e: { code?: string }) => { if (e?.code !== "auth/user-not-found") throw e; });
  const batch = db.batch();
  batch.set(ref, { status: "lifted", liftedAt: Date.now(), liftedBy: by, auto }, { merge: true });
  batch.set(db.collection("users").doc(uid), { banned: FieldValue.delete() }, { merge: true });
  // the IP / payout / device blocks this ban added go with it
  for (const coll of ["banned_ips", "banned_payouts", "banned_devices"]) {
    const snap = await db.collection(coll).where("fromUid", "==", uid).get();
    for (const d of snap.docs) batch.delete(d.ref);
  }
  await batch.commit();
  const mutedRef = getDatabase().ref(`community/muted/${uid}`);
  const muted = (await mutedRef.get()).val() as { ban?: boolean } | null;
  if (muted?.ban) await mutedRef.remove();
  await audit({ type: auto ? "member_ban_expired" : "member_unbanned", uid, userName: ban?.name ?? "", title: `${auto ? "Ban ended" : "Unbanned"}: ${ban?.name || ban?.email || uid}`, by });
}

export const adminUnbanMember = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  await assertAdmin(adminUid);
  const uid = str((request.data as { uid?: unknown } | undefined)?.uid, 128);
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  await liftBan(uid, adminUid as string);
  return { ok: true };
});

/** Review a flag: dismiss it (and release a withdrawal hold). Banning goes through adminBanMember. */
export const adminDismissFlag = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  await assertAdmin(adminUid);
  const uid = str((request.data as { uid?: unknown } | undefined)?.uid, 128);
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  const ref = db.collection("account_flags").doc(uid);
  const cur = ((await ref.get()).data() ?? {}) as { reasons?: string[]; dismissed?: string[]; name?: string };
  await ref.set({ status: "dismissed", dismissed: [...new Set([...(cur.dismissed ?? []), ...(cur.reasons ?? [])])], dismissedBy: adminUid, dismissedAt: Date.now() }, { merge: true });
  await db.collection("users").doc(uid).set({ withdrawHold: FieldValue.delete() }, { merge: true });
  await audit({ type: "account_flag_dismissed", uid, userName: cur.name ?? "", title: `Flag dismissed: ${cur.name || uid}`, subtitle: (cur.reasons ?? []).join(", ") || null, by: adminUid });
  return { ok: true };
});

export const adminLiftIpBan = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  await assertAdmin(adminUid);
  const key = str((request.data as { key?: unknown } | undefined)?.key, 80);
  if (!key) throw new HttpsError("invalid-argument", "Pick an IP.");
  const ref = db.collection("banned_ips").doc(key);
  const b = (await ref.get()).data() as { ip?: string } | undefined;
  await ref.delete();
  await audit({ type: "ip_ban_lifted", title: `IP ban lifted: ${b?.ip ?? key}`, by: adminUid });
  return { ok: true };
});

/** Temporary bans end on their own; expired IP blocks are cleared. */
export const liftExpiredBans = onSchedule({ schedule: "every 60 minutes", timeZone: "Asia/Manila" }, async () => {
  const now = Date.now();
  // one range filter (no composite index needed); permanent bans have until = null and never match
  const ended = await db.collection("bans").where("until", "<=", now).get();
  const due = { docs: ended.docs.filter((d) => d.data().status === "active"), get size() { return this.docs.length; } };
  for (const d of due.docs) {
    try { await liftBan(d.id, "system", true); } catch (e) { logger.error("liftExpiredBans failed", { uid: d.id, e: String(e) }); }
  }
  const ips = await db.collection("banned_ips").where("until", "<=", now).get();
  for (const d of ips.docs) await d.ref.delete();
  if (due.size || ips.size) logger.info("expired bans lifted", { bans: due.size, ips: ips.size });
});

// ---------------------------------------------------------------------------
// Admin: why a member is banned + who else used their devices / IPs
// ---------------------------------------------------------------------------

/** Change the reason pick and note on a ban later (the member never sees either). */
export const adminEditBanNote = onCall(async (request) => {
  const adminUid = request.auth?.uid;
  await assertAdmin(adminUid);
  const d = (request.data ?? {}) as { uid?: unknown; reasonTag?: unknown; reason?: unknown };
  const uid = str(d.uid, 128);
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  const ref = db.collection("bans").doc(uid);
  const cur = (await ref.get()).data() as { name?: string; email?: string } | undefined;
  if (!cur) throw new HttpsError("not-found", "This member has no ban record.");
  const reasonTag = reasonTagOf(d.reasonTag), reason = str(d.reason, 300);
  await ref.set({ reasonTag, reason, noteEditedBy: adminUid, noteEditedAt: Date.now() }, { merge: true });
  await audit({ type: "ban_note_edited", uid, userName: cur.name ?? "", title: `Ban note edited: ${cur.name || cur.email || uid}`, subtitle: [reasonTag, reason].filter(Boolean).join(" · ") || null, by: adminUid });
  return { ok: true };
});

const PRIVATE_IP = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fc|fd|fe80)/i;
const ISP_NAMES: Record<string, string> = { PLDT: "PLDT", GLOBET: "Globe", GLOBE: "Globe", DTC: "DITO", DITO: "DITO", SMART: "Smart", CONVERGE: "Converge", CICT: "Converge", SKY: "Sky", SKYBB: "Sky", EASTERN: "Eastern Communications", BAYAN: "Bayan" };

/** Approximate city / province of an IP from ipwho.is (free; only the IP is sent). */
async function locationOf(ip: string): Promise<string> {
  try {
    const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,region,country,country_code`, { signal: AbortSignal.timeout(6000) });
    const j = (await r.json()) as { success?: boolean; city?: string; region?: string; country?: string; country_code?: string };
    if (!j.success) { logger.info("ip location lookup: no result", { status: r.status }); return ""; }
    const region = str(j.region, 60).replace(/\s*\(.*?\)\s*/g, " ").trim();
    const parts = [str(j.city, 60), region].filter((x, i, all) => x && all.indexOf(x) === i);
    if (j.country_code && j.country_code !== "PH") parts.push(str(j.country, 40));
    return parts.join(", ");
  } catch (e) {
    logger.warn("ip location lookup failed", { e: String(e) });
    return "";
  }
}

/** Internet provider (public IP registry, RDAP) + approximate location of an IP, cached 60 days. */
async function ipInfoOf(ip: string): Promise<{ provider: string; location: string }> {
  if (!ip || PRIVATE_IP.test(ip)) return { provider: "", location: "" };
  const ref = db.collection("ip_info").doc(ipKey(ip));
  const hit = (await ref.get()).data() as { provider?: string; location?: string; at?: number } | undefined;
  if (hit && typeof hit.location === "string" && (hit.at ?? 0) > Date.now() - 60 * DAY) return { provider: hit.provider ?? "", location: hit.location };
  const [provider, location] = await Promise.all([providerOf(ip, hit?.provider), locationOf(ip)]);
  if (provider || location) await ref.set({ ip, provider, location, at: Date.now() });
  return { provider, location };
}

async function providerOf(ip: string, fallback = ""): Promise<string> {
  try {
    // APNIC first (Philippine networks), then the general registry finder for the rest of the world
    let r: Response | null = null;
    for (const base of ["https://rdap.apnic.net/ip/", "https://rdap.org/ip/"]) {
      try {
        r = await fetch(base + encodeURIComponent(ip), { signal: AbortSignal.timeout(8000), headers: { accept: "application/rdap+json, application/json" } });
        if (r.ok) break;
        logger.info("ip provider lookup: not found", { base, status: r.status });
      } catch (e) { logger.warn("ip provider lookup failed", { base, e: String(e) }); r = null; }
    }
    if (!r?.ok) return fallback;
    const j = (await r.json()) as { name?: string; country?: string; remarks?: { description?: string[] }[]; entities?: { vcardArray?: [string, unknown[][]] }[] };
    const fns = (j.entities ?? []).flatMap((e) => (e.vcardArray?.[1] ?? []).filter((x) => x[0] === "fn").map((x) => String(x[3] ?? "")));
    const irt = fns.map((f) => /^IRT-([A-Z0-9]+)-/i.exec(f)?.[1]?.toUpperCase()).find(Boolean);
    const known = irt ? ISP_NAMES[irt] : Object.entries(ISP_NAMES).find(([k]) => fns.some((f) => f.toUpperCase().includes(k)))?.[1];
    return str(known || fns.find((f) => !/^IRT-/i.test(f)) || j.remarks?.[0]?.description?.[0] || j.name || "", 60);
  } catch {
    return fallback;
  }
}

type BanDoc = { status?: string; reason?: string; reasonTag?: string; until?: number | null; at?: number; by?: string; money?: string; auto?: boolean; linkedUid?: string; noteEditedBy?: string; noteEditedAt?: number; ip?: string };
type UserDoc = { profile?: { name?: string; email?: string } };
const nameOf = (u: UserDoc | undefined, uid: string) => str(u?.profile?.name, 60) || str(u?.profile?.email, 120) || uid;

async function getMany<T>(coll: string, ids: string[]): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 100) {
    const snaps = await db.getAll(...uniq.slice(i, i + 100).map((id) => db.collection(coll).doc(id)));
    for (const s of snaps) if (s.exists) out.set(s.id, s.data() as T);
  }
  return out;
}

/** Sessions of other members that share any of these devices / IPs. */
async function sessionsSharing(deviceIds: string[], ips: string[], exclude: string) {
  const found = new Map<string, Session>();
  const runs: Promise<FirebaseFirestore.QuerySnapshot>[] = [];
  if (deviceIds.length) runs.push(db.collection("sessions").where("deviceIds", "array-contains-any", deviceIds.slice(0, 30)).limit(60).get());
  if (ips.length) runs.push(db.collection("sessions").where("ipList", "array-contains-any", ips.slice(0, 30)).limit(60).get());
  for (const snap of await Promise.all(runs)) for (const d of snap.docs) if (d.id !== exclude) found.set(d.id, d.data() as Session);
  return found;
}

/** Admin › Investors › Details: ban reason, devices + IPs used, and other accounts on the same device / IP. */
export const adminMemberLinks = onCall({ timeoutSeconds: 60 }, async (request) => {
  await assertAdmin(request.auth?.uid);
  const uid = str((request.data as { uid?: unknown } | undefined)?.uid, 128);
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) throw new HttpsError("invalid-argument", "Pick a member.");
  const [userSnap, sessSnap, banSnap, flagSnap] = await Promise.all(["users", "sessions", "bans", "account_flags"].map((c) => db.collection(c).doc(uid).get()));
  const sess = (sessSnap.data() ?? {}) as Session;
  const ban = banSnap.data() as BanDoc | undefined;
  const flag = flagSnap.data() as { status?: string; reasons?: string[]; linkedName?: string } | undefined;
  const devices = sess.devices ?? [];
  const ips = sess.ips ?? [];
  const deviceIds = devices.map((d) => d.id);
  const ipVals = ips.map((x) => x.ip).filter(Boolean);

  const [blockedDevs, blockedIps, others] = await Promise.all([
    getMany<{ fromUid?: string }>("banned_devices", deviceIds),
    getMany<{ until?: number | null }>("banned_ips", ipVals.map(ipKey)),
    sessionsSharing(deviceIds, ipVals, uid),
  ]);
  const otherIds = [...others.keys()].slice(0, 40);
  const [oUsers, oBans, oFlags] = await Promise.all([getMany<UserDoc>("users", otherIds), getMany<BanDoc>("bans", otherIds), getMany<{ status?: string }>("account_flags", otherIds)]);
  const staff = await getMany<UserDoc>("users", [ban?.by ?? "", ban?.noteEditedBy ?? ""].filter((x) => x && x !== "system"));
  const ipInfo = new Map<string, { provider: string; location: string }>();
  await Promise.all([...new Set(ipVals)].slice(0, 12).map(async (ip) => ipInfo.set(ip, await ipInfoOf(ip))));

  const linked = otherIds.map((oid) => {
    const s = others.get(oid)!;
    const sharedDevices = (s.deviceIds ?? (s.devices ?? []).map((d) => d.id)).filter((d) => deviceIds.includes(d));
    const sharedIps = (s.ipList ?? (s.ips ?? []).map((x) => x.ip)).filter((ip) => ipVals.includes(ip));
    const b = oBans.get(oid);
    const banned = b?.status === "active";
    return {
      uid: oid,
      name: nameOf(oUsers.get(oid), oid),
      email: str(oUsers.get(oid)?.profile?.email, 120),
      via: sharedDevices.length ? "device" : "ip",
      sharedDevices: sharedDevices.map((d) => deviceIds.indexOf(d) + 1),
      sharedIps,
      status: banned ? (b?.auto ? "auto" : "banned") : oFlags.get(oid)?.status === "open" ? "flagged" : "active",
      reason: banned ? [b?.reasonTag, b?.reason].filter(Boolean).join(" · ") : "",
      lastAt: s.lastAt ?? null,
    };
  }).sort((a, b) => (a.via === b.via ? (b.lastAt ?? 0) - (a.lastAt ?? 0) : a.via === "device" ? -1 : 1));

  return {
    name: nameOf(userSnap.data() as UserDoc | undefined, uid),
    ban: ban ? {
      status: ban.status ?? "", reasonTag: ban.reasonTag ?? "", reason: ban.reason ?? "", until: ban.until ?? null, at: ban.at ?? null, money: ban.money ?? "",
      auto: ban.auto === true, by: ban.by === "system" ? "Automatic" : nameOf(staff.get(ban.by ?? ""), "an admin"),
      editedAt: ban.noteEditedAt ?? null, editedBy: ban.noteEditedBy ? nameOf(staff.get(ban.noteEditedBy), "an admin") : "",
    } : null,
    flag: flag?.status === "open" ? { reasons: flag.reasons ?? [], linkedName: flag.linkedName ?? "" } : null,
    devices: devices.map((d, i) => ({ n: i + 1, label: d.ua || "", at: d.at, first: d.first ?? null, ip: d.ip ?? "", blocked: blockedDevs.has(d.id) })),
    ips: ips.map((x) => ({ ip: x.ip, at: x.at, provider: ipInfo.get(x.ip)?.provider ?? "", location: ipInfo.get(x.ip)?.location ?? "", blocked: blockedIps.has(ipKey(x.ip)) })),
    linked,
  };
});

/** Settings › Security › Banned devices: each banned member whose devices are blocked, with the other accounts on them. */
export const adminBannedDevices = onCall({ timeoutSeconds: 60 }, async (request) => {
  await assertAdmin(request.auth?.uid);
  const snap = await db.collection("banned_devices").limit(1000).get();
  const groups = new Map<string, { ids: string[]; at: number; fromName: string }>();
  for (const d of snap.docs) {
    const b = d.data() as { fromUid?: string; fromName?: string; at?: number };
    const k = b.fromUid || "?";
    const g = groups.get(k) ?? { ids: [], at: 0, fromName: b.fromName ?? "" };
    g.ids.push(d.id); g.at = Math.max(g.at, b.at ?? 0);
    groups.set(k, g);
  }
  const owners = [...groups.keys()].filter((k) => k !== "?");
  const [bans, sessions] = await Promise.all([getMany<BanDoc>("bans", owners), getMany<Session>("sessions", owners)]);
  const list = await Promise.all([...groups.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, 200).map(async ([fromUid, g]) => {
    const others = await sessionsSharing(g.ids, [], fromUid);
    const oIds = [...others.keys()].slice(0, 20);
    const [oUsers, oBans] = await Promise.all([getMany<UserDoc>("users", oIds), getMany<BanDoc>("bans", oIds)]);
    const b = bans.get(fromUid);
    return {
      uid: fromUid, name: g.fromName || fromUid, devices: g.ids.length, at: g.at,
      reason: [b?.reasonTag, b?.reason].filter(Boolean).join(" · "),
      ips: (sessions.get(fromUid)?.ips ?? []).map((x) => x.ip).slice(0, 10),
      others: oIds.map((o) => ({ uid: o, name: nameOf(oUsers.get(o), o), status: oBans.get(o)?.status === "active" ? (oBans.get(o)?.auto ? "auto" : "banned") : "active" })),
    };
  }));
  return { list };
});
