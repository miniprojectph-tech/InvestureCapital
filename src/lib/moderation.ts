"use client";

import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { getFirebase } from "./firebase";
import { useAuth } from "./auth";

/** Bans, review flags and sign-up protection. All admin data is admin-only by rule; members only see the sign-in message. */

export const DEFAULT_BANNED_MESSAGE = "This account has been suspended. Please contact support if you think this is a mistake.";

export type BanMoney = "freeze" | "hold";
export type Ban = {
  uid: string; name: string; email: string; reason: string; reasonTag: string; auto: boolean;
  until: number | null; money: BanMoney; status: "active" | "lifted"; at: number;
  ip?: string; ipUntil?: number | null; payout?: string; devices?: string[];
};
export type AccountFlag = { uid: string; name: string; email: string; reasons: string[]; linkedUid: string; linkedName: string; status: "open" | "dismissed"; at: number };
export type BannedIp = { key: string; ip: string; until: number | null; fromUid: string; fromName: string; at: number };

function call<T = unknown, R = unknown>(name: string, data: T): Promise<R> {
  const { functions } = getFirebase();
  if (!functions) return Promise.reject(new Error("Not connected."));
  return httpsCallable<T, R>(functions, name)(data).then((r) => r.data);
}

// ----- members / sign-in screen -----
export const getBanNotice = (email: string) => call<{ email: string }, { banned: boolean; message?: string; until?: number | null }>("getBanNotice", { email });
export const checkSignup = (email: string, device: string) => call<{ email: string; device: string }, { ok: boolean; message?: string }>("checkSignup", { email, device });
export const recordSession = (device: string) => call<{ device: string }, { ok: boolean; banned?: boolean }>("recordSession", { device });

/** The full message a banned person sees, with the end date for a temporary ban. */
export function banNoticeText(n: { message?: string; until?: number | null }): string {
  const msg = n.message?.trim() || DEFAULT_BANNED_MESSAGE;
  if (!n.until) return msg;
  const d = new Date(n.until).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" });
  return `${msg} Suspended until ${d}.`;
}

/**
 * A random id kept on this phone / browser, so a banned person can't simply make a
 * new account on it. Kept in three places (local storage, a cookie, IndexedDB) so
 * clearing one of them doesn't give a fresh id; whichever is found is copied back
 * to the others.
 */
const DEVICE_KEY = "investure.device";
const DEVICE_RE = /^[A-Za-z0-9_-]{8,40}$/;
const okId = (v: unknown): v is string => typeof v === "string" && DEVICE_RE.test(v);
function cookieId(): string | null {
  try { const m = document.cookie.match(/(?:^|;\s*)inv_d=([A-Za-z0-9_-]{8,40})/); return m ? m[1] : null; } catch { return null; }
}
function saveSync(id: string) {
  try { localStorage.setItem(DEVICE_KEY, id); } catch { /* private mode */ }
  try { document.cookie = `inv_d=${id}; Max-Age=34560000; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`; } catch { /* ignore */ }
}
function idb<T>(fn: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open("investure", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        try {
          const tx = open.result.transaction("kv", mode);
          const req = fn(tx.objectStore("kv"));
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => resolve(null);
          tx.oncomplete = () => open.result.close();
        } catch { resolve(null); }
      };
    } catch { resolve(null); }
  });
}
export function deviceId(): string {
  try {
    let id: string | null = localStorage.getItem(DEVICE_KEY);
    if (!okId(id)) id = cookieId();
    if (!okId(id)) id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 20);
    saveSync(id);
    return id;
  } catch {
    return "";
  }
}
/** Same as deviceId(), but also checks IndexedDB (survives a cleared local storage / cookies). */
export async function deviceIdSure(): Promise<string> {
  const fromLocal = (() => { try { return localStorage.getItem(DEVICE_KEY) ?? cookieId(); } catch { return cookieId(); } })();
  const stored = await Promise.race([idb((s) => s.get("device") as IDBRequest<string>, "readonly"), new Promise<null>((r) => setTimeout(() => r(null), 800))]);
  // IndexedDB is the hardest to clear, so it wins when both exist
  const id = okId(stored) ? stored : okId(fromLocal) ? fromLocal : deviceId();
  saveSync(id);
  if (stored !== id) void idb((s) => s.put(id, "device"), "readwrite");
  return id;
}

// ----- admin -----
export const BAN_REASONS = ["Multiple accounts", "Fake receipt", "Scam or abuse in chat", "Payout fraud", "Other"] as const;
export type BanArgs = { uid: string; reason: string; reasonTag: string; days: 7 | 30 | null; money: BanMoney; banIp: boolean; ipDays: 7 | 30 | null; banPayout: boolean; banDevice: boolean };
export const banMember = (a: BanArgs) => call<BanArgs, { ok: boolean; until: number | null; blocked: Record<string, unknown> }>("adminBanMember", a);
export const unbanMember = (uid: string) => call("adminUnbanMember", { uid });
export const dismissFlag = (uid: string) => call("adminDismissFlag", { uid });
export const liftIpBan = (key: string) => call("adminLiftIpBan", { key });
export const editBanNote = (uid: string, reasonTag: string, reason: string) => call("adminEditBanNote", { uid, reasonTag, reason });

export type LinkStatus = "banned" | "auto" | "flagged" | "active";
export type MemberLinks = {
  name: string;
  ban: { status: string; reasonTag: string; reason: string; until: number | null; at: number | null; money: string; auto: boolean; by: string; editedAt: number | null; editedBy: string } | null;
  flag: { reasons: string[]; linkedName: string } | null;
  devices: { n: number; label: string; at: number; first: number | null; ip: string; blocked: boolean }[];
  ips: { ip: string; at: number; provider: string; location: string; blocked: boolean }[];
  linked: { uid: string; name: string; email: string; via: "device" | "ip"; sharedDevices: number[]; sharedIps: string[]; status: LinkStatus; reason: string; lastAt: number | null }[];
};
export const memberLinks = (uid: string) => call<{ uid: string }, MemberLinks>("adminMemberLinks", { uid });
export type BannedDeviceGroup = { uid: string; name: string; devices: number; at: number; reason: string; ips: string[]; others: { uid: string; name: string; status: LinkStatus }[] };
export const bannedDevices = () => call<object, { list: BannedDeviceGroup[] }>("adminBannedDevices", {});

function useAdminCollection<T>(name: string, field: string, value: string, map: (id: string, d: Record<string, unknown>) => T): T[] {
  const { user } = useAuth();
  const [rows, setRows] = useState<T[]>([]);
  useEffect(() => {
    if (!user?.isAdmin) return;
    const { db } = getFirebase();
    if (!db) return;
    const q = field ? query(collection(db, name), where(field, "==", value)) : collection(db, name);
    return onSnapshot(q, (s) => setRows(s.docs.map((d) => map(d.id, d.data()))), () => setRows([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.isAdmin, name, field, value]);
  return rows;
}

const num = (v: unknown) => (typeof v === "number" ? v : 0);
const s = (v: unknown) => (typeof v === "string" ? v : "");
export const useActiveBans = () => useAdminCollection<Ban>("bans", "status", "active", (id, d) => ({
  uid: id, name: s(d.name), email: s(d.email), reason: s(d.reason), reasonTag: s(d.reasonTag), auto: d.auto === true, until: typeof d.until === "number" ? d.until : null,
  money: d.money === "hold" ? "hold" : "freeze", status: "active", at: num(d.at),
  ip: s(d.ip) || undefined, ipUntil: typeof d.ipUntil === "number" ? d.ipUntil : null, payout: s(d.payout) || undefined,
}));
export const useOpenFlags = () => useAdminCollection<AccountFlag>("account_flags", "status", "open", (id, d) => ({
  uid: id, name: s(d.name), email: s(d.email), reasons: Array.isArray(d.reasons) ? (d.reasons as string[]) : [], linkedUid: s(d.linkedUid), linkedName: s(d.linkedName), status: "open", at: num(d.at),
}));
export const useBannedIps = () => useAdminCollection<BannedIp>("banned_ips", "", "", (id, d) => ({
  key: id, ip: s(d.ip), until: typeof d.until === "number" ? d.until : null, fromUid: s(d.fromUid), fromName: s(d.fromName), at: num(d.at),
}));
