"use client";

import { httpsCallable } from "firebase/functions";
import { getFirebase } from "./firebase";
import { nextWeekStart } from "./week";
import { REWARD_TYPE_LABELS, type Redemption, type RedemptionStatus, type RewardType } from "./rewards";

/**
 * Admin › Rewards & redemptions: totals for a period (this week / this month /
 * all time / picked dates) and the Excel download (Summary, Redemptions,
 * By member, By day). Rejected redemptions gave their points back, so they are
 * counted on their own and left out of "given", "by member" and "by day".
 */
export type RedemptionPeriod = "week" | "month" | "all" | "custom";
export const PERIOD_LABEL: Record<RedemptionPeriod, string> = { week: "This week", month: "This month", all: "All time", custom: "Pick dates" };

const HOUR = 3_600_000;
const DAY = 86_400_000;
const MANILA = 8 * HOUR;

/** "2026-12-11" → Manila midnight (ms). */
export const manilaDayStart = (ymd: string) => Date.parse(`${ymd}T00:00:00+08:00`);
export const manilaYmd = (ms: number) => new Date(ms + MANILA).toISOString().slice(0, 10);

export function periodRange(p: RedemptionPeriod, now: number, from?: string, to?: string): { start: number; end: number } {
  if (p === "week") { const start = nextWeekStart(now) - 7 * DAY; return { start, end: start + 7 * DAY }; }
  if (p === "month") {
    const d = new Date(now + MANILA);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - MANILA;
    return { start, end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - MANILA };
  }
  if (p === "custom" && from && to) {
    const a = manilaDayStart(from), b = manilaDayStart(to);
    if (Number.isFinite(a) && Number.isFinite(b)) return { start: Math.min(a, b), end: Math.max(a, b) + DAY };
  }
  return { start: -Infinity, end: Infinity };
}

const shortDate = (ms: number, year = true) => new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
const stamp = (ms: number) => new Date(ms).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function periodText(p: RedemptionPeriod, range: { start: number; end: number }, rows: Redemption[]): string {
  if (p === "all") {
    if (!rows.length) return "All time";
    const ts = rows.map((r) => r.createdAt);
    return `All time (${shortDate(Math.min(...ts))} – ${shortDate(Math.max(...ts))})`;
  }
  return `${PERIOD_LABEL[p] === "Pick dates" ? "" : `${PERIOD_LABEL[p]} `}(${shortDate(range.start)} – ${shortDate(range.end - 1)})`.trim();
}

export const pesoOf = (r: Redemption) => (r.type === "wallet" ? Number(r.walletAmount) || 0 : 0);

export type StatusTotals = { count: number; points: number; peso: number };
export type RewardLine = { name: string; type: RewardType; fulfilled: number; pending: number; rejected: number; points: number; peso: number };
export type MemberLine = { uid: string; name: string; email: string; count: number; points: number; peso: number; first: number; last: number };

export function summarize(rows: Redemption[]) {
  const by: Record<RedemptionStatus, StatusTotals> = { fulfilled: { count: 0, points: 0, peso: 0 }, pending: { count: 0, points: 0, peso: 0 }, rejected: { count: 0, points: 0, peso: 0 } };
  const rewards = new Map<string, RewardLine>();
  const members = new Map<string, MemberLine>();
  let itemsToShip = 0;
  for (const r of rows) {
    const s = by[r.status] ?? by.pending;
    s.count++; s.points += r.cost || 0; s.peso += pesoOf(r);
    if (r.status === "pending" && r.type !== "wallet") itemsToShip++;
    const key = r.rewardName || r.rewardId;
    const rl = rewards.get(key) ?? { name: key, type: r.type, fulfilled: 0, pending: 0, rejected: 0, points: 0, peso: 0 };
    rl[r.status]++;
    if (r.status !== "rejected") { rl.points += r.cost || 0; if (r.status === "fulfilled") rl.peso += pesoOf(r); }
    rewards.set(key, rl);
    if (r.status !== "rejected") {
      const m = members.get(r.userId) ?? { uid: r.userId, name: r.userName, email: r.userEmail, count: 0, points: 0, peso: 0, first: r.createdAt, last: r.createdAt };
      m.count++; m.points += r.cost || 0; if (r.status === "fulfilled") m.peso += pesoOf(r);
      m.first = Math.min(m.first, r.createdAt); m.last = Math.max(m.last, r.createdAt);
      members.set(r.userId, m);
    }
  }
  const rewardList = [...rewards.values()].sort((a, b) => b.peso - a.peso || b.points - a.points);
  const memberList = [...members.values()].sort((a, b) => b.peso - a.peso || b.points - a.points || a.name.localeCompare(b.name));
  return { by, itemsToShip, rewards: rewardList, members: memberList };
}

type MemberInfo = { name: string; email: string; referralCode: string; phone: string; joinedAt: number | null; wallet: number; points: number | null; tags: string; upline: string };

const HEAD = { fontWeight: "bold" as const, backgroundColor: "#E8F5EE" };
const BOLD = { fontWeight: "bold" as const };
const MONEY = "#,##0.00";
const INT = "#,##0";
type Cell = { value: string | number; type?: typeof String | typeof Number; format?: string; fontWeight?: "bold"; backgroundColor?: string } | null;
const t = (v: unknown, bold = false): Cell => ({ value: String(v ?? ""), type: String, ...(bold ? BOLD : {}) });
const n = (v: number, fmt = INT, bold = false): Cell => ({ value: Math.round((Number(v) || 0) * 100) / 100, type: Number, format: fmt, ...(bold ? BOLD : {}) });
const head = (cols: string[]): Cell[] => cols.map((c) => ({ value: c, ...HEAD }));
const STATUS_WORD: Record<RedemptionStatus, string> = { fulfilled: "Fulfilled", pending: "Pending", rejected: "Rejected" };

/** Fetch member details, build the 4-sheet .xlsx, and download it. Returns the file name. */
export async function downloadRedemptionsExcel(rows: Redemption[], periodLine: string, fileLabel: string): Promise<string> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Download isn't available right now.");
  const uids = [...new Set([...rows.map((r) => r.userId), ...rows.map((r) => r.processedBy).filter((x): x is string => !!x)])];
  const res = await httpsCallable<{ uids: string[]; rows: number; period: string }, { members: Record<string, MemberInfo> }>(functions, "adminRedemptionsExport", { timeout: 120_000 })({ uids, rows: rows.length, period: periodLine });
  const info = res.data.members ?? {};
  const { default: writeExcelFile } = await import("write-excel-file/browser");

  const sum = summarize(rows);
  const total = { count: rows.length, points: sum.by.fulfilled.points + sum.by.pending.points, peso: sum.by.fulfilled.peso };

  // Summary
  const summary: Cell[][] = [
    [t("By status", true), null, null, null],
    head(["Status", "Count", "Points", "₱ given"]),
    ...(["fulfilled", "pending", "rejected"] as RedemptionStatus[]).map((s) => [t(STATUS_WORD[s]), n(sum.by[s].count), n(sum.by[s].points), n(s === "fulfilled" ? sum.by[s].peso : 0, MONEY)]),
    [t("Total (not counting rejected)", true), n(sum.by.fulfilled.count + sum.by.pending.count, INT, true), n(total.points, INT, true), n(total.peso, MONEY, true)],
    [null],
    [t("By reward", true)],
    head(["Reward", "Type", "Fulfilled", "Pending", "Rejected", "Points", "₱ given"]),
    ...sum.rewards.map((r) => [t(r.name), t(REWARD_TYPE_LABELS[r.type] ?? r.type), n(r.fulfilled), n(r.pending), n(r.rejected), n(r.points), n(r.peso, MONEY)]),
    [null],
    [t(`Period: ${periodLine} · Made ${stamp(Date.now())}`)],
    [t("Rejected redemptions gave the points back, so they are not in the totals, By member or By day.")],
  ];

  // Redemptions
  const RCOLS: [string, number][] = [["Date redeemed", 20], ["Member", 24], ["Email", 30], ["Referral code", 14], ["Phone / GCash", 15], ["Reward", 24], ["Type", 13], ["Points", 10], ["₱ amount", 11], ["Status", 10], ["Date done", 20], ["Done by", 18], ["Note", 30], ["Points left now", 15], ["Wallet now", 12], ["Tags", 18], ["Upline", 22], ["Joined", 14], ["Redemption ID", 22]];
  const sorted = [...rows].sort((a, b) => b.createdAt - a.createdAt);
  const redemptions: Cell[][] = [
    head(RCOLS.map((c) => c[0])),
    ...sorted.map((r) => {
      const m = info[r.userId];
      const auto = r.type === "wallet" && r.status === "fulfilled" && !r.processedBy;
      return [
        t(stamp(r.createdAt)), t(r.userName || m?.name), t(r.userEmail || m?.email), t(m?.referralCode), t(m?.phone),
        t(r.rewardName), t(REWARD_TYPE_LABELS[r.type] ?? r.type), n(r.cost), r.type === "wallet" ? n(pesoOf(r), MONEY) : t(""),
        t(STATUS_WORD[r.status] ?? r.status), t(r.processedAt ? stamp(r.processedAt) : ""),
        t(auto ? "Automatic" : r.processedBy ? info[r.processedBy]?.name || "Admin" : ""), t(r.note ?? ""),
        m && m.points != null ? n(m.points) : t(""), m ? n(m.wallet, MONEY) : t(""), t(m?.tags), t(m?.upline),
        t(m?.joinedAt ? shortDate(m.joinedAt) : ""), t(r.id),
      ];
    }),
    [t("Total", true), t(`${rows.length} redemption${rows.length === 1 ? "" : "s"}`, true), null, null, null, null, null, n(total.points, INT, true), n(total.peso, MONEY, true), ...Array(10).fill(null)],
  ];

  // By member
  const byMember: Cell[][] = [
    head(["Member", "Email", "Referral code", "Phone / GCash", "Redemptions", "Points spent", "₱ given", "First", "Last", "Points left now", "Tags"]),
    ...sum.members.map((x) => {
      const m = info[x.uid];
      return [t(x.name || m?.name), t(x.email || m?.email), t(m?.referralCode), t(m?.phone), n(x.count), n(x.points), n(x.peso, MONEY), t(shortDate(x.first)), t(shortDate(x.last)), m && m.points != null ? n(m.points) : t(""), t(m?.tags)];
    }),
    [t("Total", true), t(`${sum.members.length} member${sum.members.length === 1 ? "" : "s"}`, true), null, null, n(sum.members.reduce((s, x) => s + x.count, 0), INT, true), n(total.points, INT, true), n(total.peso, MONEY, true), null, null, null, null],
  ];

  // By day (Manila)
  const days = new Map<string, { at: number; count: number; points: number; peso: number; who: Set<string> }>();
  for (const r of rows) {
    if (r.status === "rejected") continue;
    const k = manilaYmd(r.createdAt);
    const d = days.get(k) ?? { at: r.createdAt, count: 0, points: 0, peso: 0, who: new Set<string>() };
    d.count++; d.points += r.cost || 0; if (r.status === "fulfilled") d.peso += pesoOf(r); d.who.add(r.userId);
    days.set(k, d);
  }
  const dayKeys = [...days.keys()].sort().reverse();
  const byDay: Cell[][] = [
    head(["Day", "Redemptions", "Points", "₱ given", "Members"]),
    ...dayKeys.map((k) => { const d = days.get(k)!; return [t(shortDate(manilaDayStart(k))), n(d.count), n(d.points), n(d.peso, MONEY), n(d.who.size)]; }),
    [t("Total", true), n(sum.by.fulfilled.count + sum.by.pending.count, INT, true), n(total.points, INT, true), n(total.peso, MONEY, true), n(sum.members.length, INT, true)],
  ];

  const sheets = [
    { data: summary, sheet: "Summary", columns: [{ width: 30 }, { width: 13 }, { width: 12 }, { width: 12 }, { width: 11 }, { width: 13 }, { width: 13 }] },
    { data: redemptions, sheet: "Redemptions", columns: RCOLS.map((c) => ({ width: c[1] })), stickyRowsCount: 1 },
    { data: byMember, sheet: "By member", columns: [24, 30, 14, 15, 13, 13, 13, 14, 14, 15, 18].map((width) => ({ width })), stickyRowsCount: 1 },
    { data: byDay, sheet: "By day", columns: [16, 13, 13, 13, 11].map((width) => ({ width })), stickyRowsCount: 1 },
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blob = await writeExcelFile(sheets as any).toBlob();
  const name = `Redemptions_${fileLabel}_${manilaYmd(Date.now())}.xlsx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}
