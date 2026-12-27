"use client";

import { collection, getDocs } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { getFirebase } from "./firebase";
import { giftLabel, type XmasGift } from "./christmas";

/**
 * Admin › Christmas › Gifts given › Download Excel: every gift won in the
 * CHRISTMAS letter game (not just the latest 500 on screen), with member
 * details from the admin-only adminRedemptionsExport callable (kind
 * "christmas", audited). Sheets: Summary, Winners (one row per gift), By member.
 */
type MemberInfo = { name: string; email: string; referralCode: string; phone: string; tags: string };
type Cell = { value: string | number; type?: typeof String | typeof Number; format?: string; fontWeight?: "bold"; backgroundColor?: string } | null;

const MANILA = 8 * 3_600_000;
const ymd = (ms: number) => new Date(ms + MANILA).toISOString().slice(0, 10);
const stamp = (ms: number) => new Date(ms).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const MONEY = "#,##0.00";
const INT = "#,##0";
const HEAD = { fontWeight: "bold" as const, backgroundColor: "#E8F5EE" };
const t = (v: unknown, bold = false): Cell => ({ value: String(v ?? ""), type: String, ...(bold ? { fontWeight: "bold" as const } : {}) });
const n = (v: number, fmt = INT, bold = false): Cell => ({ value: Math.round((Number(v) || 0) * 100) / 100, type: Number, format: fmt, ...(bold ? { fontWeight: "bold" as const } : {}) });
const head = (cols: string[]): Cell[] => cols.map((c) => ({ value: c, ...HEAD }));
const KIND: Record<XmasGift["kind"], string> = { wallet: "Wallet", load: "Load", points: "Game Points" };
const statusWord = (g: XmasGift) =>
  g.kind !== "load" ? "Added" : g.status === "sent" ? "Sent" : g.status === "to_send" ? "To send" : "Waiting for number";

/** Load every gift, fetch member details, build the .xlsx and download it. Returns the file name. */
export async function downloadChristmasWinnersExcel(adminName: string): Promise<string> {
  const { db, functions } = getFirebase();
  if (!db || !functions) throw new Error("Download isn't available right now.");
  const snap = await getDocs(collection(db, "christmas_gifts"));
  const gifts = snap.docs.map((d) => ({ ...(d.data() as Omit<XmasGift, "id">), id: d.id })).sort((a, b) => b.at - a.at);
  if (!gifts.length) throw new Error("No gifts have been won yet.");
  const uids = [...new Set(gifts.map((g) => g.uid))];
  const res = await httpsCallable<{ uids: string[]; rows: number; kind: string }, { members: Record<string, MemberInfo> }>(functions, "adminRedemptionsExport", { timeout: 120_000 })({ uids, rows: gifts.length, kind: "christmas" });
  const sheets = christmasSheets(gifts, res.data.members ?? {}, adminName);
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blob = await writeExcelFile(sheets as any).toBlob();
  const name = `Christmas-winners_${ymd(Date.now())}.xlsx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/** The 3 sheets (Summary, Winners, By member). `gifts` newest first. */
export function christmasSheets(gifts: XmasGift[], info: Record<string, MemberInfo>, adminName: string) {
  const uids = [...new Set(gifts.map((g) => g.uid))];
  const sumBy = (f: (g: XmasGift) => boolean) => { const l = gifts.filter(f); return { count: l.length, amount: l.reduce((s, g) => s + (g.amount || 0), 0) }; };
  const wallet = sumBy((g) => g.kind === "wallet");
  const loadSent = sumBy((g) => g.kind === "load" && g.status === "sent");
  const loadOpen = sumBy((g) => g.kind === "load" && g.status !== "sent");
  const points = sumBy((g) => g.kind === "points");
  const first = Math.min(...gifts.map((g) => g.at)), last = Math.max(...gifts.map((g) => g.at));

  const summary: Cell[][] = [
    head(["Item", "Gifts", "Amount"]),
    [t("Winners (members)"), n(uids.length), null],
    [t("Gifts given"), n(gifts.length), null],
    [t("Wallet credit (₱)"), n(wallet.count), n(wallet.amount, MONEY)],
    [t("Load sent (₱)"), n(loadSent.count), n(loadSent.amount, MONEY)],
    [t("Load not sent yet (₱)"), n(loadOpen.count), n(loadOpen.amount, MONEY)],
    [t("Game Points"), n(points.count), n(points.amount)],
    [t("Total ₱ (wallet + all load)", true), n(wallet.count + loadSent.count + loadOpen.count, INT, true), n(wallet.amount + loadSent.amount + loadOpen.amount, MONEY, true)],
    [null],
    [t(`Gifts won ${stamp(first)} – ${stamp(last)} (Manila time)`)],
    [t(`Downloaded ${stamp(Date.now())} by ${adminName || "Admin"}`)],
    [t("Gifts won in \"Admins only\" mode were real gifts and are included. Use the Tags column to spot test or team accounts.")],
  ];

  const WCOLS: [string, number][] = [["Date won", 20], ["Member", 24], ["Email", 30], ["Member ID", 13], ["GCash / phone", 15], ["Gift", 18], ["Type", 12], ["Amount", 11], ["Status", 18], ["Load number", 14], ["Number given", 20], ["Sent on", 20], ["Sent by", 18], ["Ref", 16], ["Tags", 18], ["Word #", 8], ["Gift ID", 22]];
  const winners: Cell[][] = [
    head(WCOLS.map((c) => c[0])),
    ...gifts.map((g) => {
      const m = info[g.uid];
      return [
        t(stamp(g.at)), t(m?.name || g.name), t(m?.email), t(m?.referralCode), t(m?.phone),
        t(g.label || giftLabel(g)), t(KIND[g.kind] ?? g.kind), n(g.amount, g.kind === "points" ? INT : MONEY), t(statusWord(g)),
        t(g.mobile ?? ""), t(g.numberAt ? stamp(g.numberAt) : ""), t(g.sentAt ? stamp(g.sentAt) : ""), t(g.sentByName ?? ""), t(g.sentRef ?? ""),
        t(m?.tags), n(g.set || 0), t(g.id),
      ];
    }),
  ];

  type Line = { uid: string; count: number; wallet: number; load: number; points: number; first: number; last: number };
  const lines = new Map<string, Line>();
  for (const g of gifts) {
    const l = lines.get(g.uid) ?? { uid: g.uid, count: 0, wallet: 0, load: 0, points: 0, first: g.at, last: g.at };
    l.count++; l[g.kind] += g.amount || 0; l.first = Math.min(l.first, g.at); l.last = Math.max(l.last, g.at);
    lines.set(g.uid, l);
  }
  const people = [...lines.values()].sort((a, b) => (b.wallet + b.load) - (a.wallet + a.load) || b.points - a.points || b.count - a.count);
  const shortDay = (ms: number) => new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric" });
  const byMember: Cell[][] = [
    head(["Member", "Email", "Member ID", "GCash / phone", "Gifts", "Wallet ₱", "Load ₱", "Game Points", "Total ₱", "First win", "Last win", "Tags"]),
    ...people.map((l) => {
      const m = info[l.uid], g = gifts.find((x) => x.uid === l.uid);
      return [t(m?.name || g?.name), t(m?.email), t(m?.referralCode), t(m?.phone), n(l.count), n(l.wallet, MONEY), n(l.load, MONEY), n(l.points), n(l.wallet + l.load, MONEY), t(shortDay(l.first)), t(shortDay(l.last)), t(m?.tags)];
    }),
    [t("Total", true), t(`${people.length} member${people.length === 1 ? "" : "s"}`, true), null, null, n(gifts.length, INT, true), n(wallet.amount, MONEY, true), n(loadSent.amount + loadOpen.amount, MONEY, true), n(points.amount, INT, true), n(wallet.amount + loadSent.amount + loadOpen.amount, MONEY, true), null, null, null],
  ];

  return [
    { data: summary, sheet: "Summary", columns: [{ width: 34 }, { width: 10 }, { width: 14 }] },
    { data: winners, sheet: "Winners", columns: WCOLS.map((c) => ({ width: c[1] })), stickyRowsCount: 1 },
    { data: byMember, sheet: "By member", columns: [24, 30, 13, 15, 8, 12, 12, 12, 12, 11, 11, 18].map((width) => ({ width })), stickyRowsCount: 1 },
  ];
}
