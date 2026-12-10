"use client";

import type { WithdrawalRequest } from "@/lib/withdrawals";

/**
 * Admin › Withdrawals › Pending / Approved: download what is on screen as an
 * .xlsx to prepare the payouts. A Summary sheet (count + total per payout
 * method), then either one sheet per method or everything on one sheet.
 * Account numbers are written as text so a leading 0 stays. Built in the browser.
 */
export type WithdrawalsLayout = "split" | "one";

/** "GCash", "Maya", "BDO"… the same grouping as the totals on the page ("Mari Bank" = "MariBank"). */
export function payoutMethodOf(r: WithdrawalRequest): { key: string; label: string } {
  const label = (r.payout?.provider || r.destination?.split(/[\s·:]/)[0] || "Other").trim() || "Other";
  return { key: label.toLowerCase().replace(/\s+/g, ""), label };
}

const MANILA = 8 * 3_600_000;
const stamp = (ms: number) => new Date(ms).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const today = () => new Date(Date.now() + MANILA).toISOString().slice(0, 10);
const HEAD = { fontWeight: "bold" as const, backgroundColor: "#E8F5EE" };
const BOLD = { fontWeight: "bold" as const };
const MONEY = "#,##0.00";

type Col = { header: string; width: number; get: (r: WithdrawalRequest, i: number) => string | number; money?: boolean };
function columns(releaseLabel: (r: WithdrawalRequest) => string): Col[] {
  return [
    { header: "#", width: 5, get: (_r, i) => i + 1 },
    { header: "Release day", width: 14, get: (r) => releaseLabel(r) },
    { header: "Requested", width: 17, get: (r) => stamp(r.createdAt) },
    { header: "Member", width: 24, get: (r) => r.userName },
    { header: "Email", width: 28, get: (r) => r.userEmail },
    { header: "Amount (PHP)", width: 14, get: (r) => r.amount, money: true },
    { header: "Payout", width: 12, get: (r) => payoutMethodOf(r).label },
    { header: "Account name", width: 24, get: (r) => r.payout?.accountName ?? "" },
    { header: "Account number", width: 18, get: (r) => r.payout?.accountNumber ?? "" },
    { header: "Bank", width: 14, get: (r) => r.payout?.bankName ?? "" },
    { header: "Type", width: 11, get: (r) => (r.type === "long-term" ? "Long-term" : "Short-term") },
    { header: "Status", width: 10, get: (r) => (r.status === "approved" ? "Approved" : r.status === "pending" ? "Pending" : r.status) },
    { header: "Details changed", width: 15, get: (r) => (r.payout?.changedSince ? "Yes, check" : !r.payout ? "No details" : "") },
    { header: "Reference no.", width: 18, get: () => "" },
    { header: "Sent ✓", width: 8, get: () => "" },
  ];
}

function sheetRows(list: WithdrawalRequest[], cols: Col[]) {
  const header = cols.map((c) => ({ value: c.header, ...HEAD }));
  const body = list.map((r, i) =>
    cols.map((c) => {
      const v = c.get(r, i);
      if (c.money) return { value: Number(v) || 0, type: Number, format: MONEY };
      if (typeof v === "number") return { value: v, type: Number };
      return { value: String(v ?? ""), type: String };
    }),
  );
  const amountAt = cols.findIndex((c) => c.money);
  const total = cols.map((_c, k) =>
    k === 3 ? { value: `${list.length} withdrawal${list.length === 1 ? "" : "s"}`, ...BOLD }
      : k === amountAt ? { value: list.reduce((s, r) => s + r.amount, 0), type: Number, format: MONEY, ...BOLD }
      : k === 0 ? { value: "Total", ...BOLD } : null,
  );
  return [header, ...body, total];
}

/** Excel sheet names: ≤31 characters, none of []:*?/\ and unique. */
function sheetName(label: string, used: Set<string>): string {
  const base = label.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 28) || "Other";
  let name = base, n = 2;
  while (used.has(name.toLowerCase())) name = `${base} ${n++}`;
  used.add(name.toLowerCase());
  return name;
}

type ExcelOpts = {
  rows: WithdrawalRequest[];
  layout: WithdrawalsLayout;
  /** "Pending" / "Approved" */
  tabLabel: string;
  releaseAt: (r: WithdrawalRequest) => number | null;
  releaseLabel: (r: WithdrawalRequest) => string;
};

export async function downloadWithdrawalsExcel(opts: ExcelOpts): Promise<void> {
  const blob = await withdrawalsWorkbook(opts);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Withdrawals_${opts.tabLabel}_${today()}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The .xlsx itself (Summary + method sheets or one sheet). */
export async function withdrawalsWorkbook(opts: ExcelOpts): Promise<Blob> {
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  const { rows, layout, releaseAt, releaseLabel } = opts;
  const cols = columns(releaseLabel);
  const byRelease = (a: WithdrawalRequest, b: WithdrawalRequest) => (releaseAt(a) ?? a.createdAt) - (releaseAt(b) ?? b.createdAt) || a.createdAt - b.createdAt;

  const groups = new Map<string, { label: string; list: WithdrawalRequest[] }>();
  for (const r of rows) {
    const m = payoutMethodOf(r);
    const g = groups.get(m.key) ?? { label: m.label, list: [] };
    g.list.push(r);
    groups.set(m.key, g);
  }
  const ordered = [...groups.values()].sort((a, b) => b.list.reduce((s, r) => s + r.amount, 0) - a.list.reduce((s, r) => s + r.amount, 0));

  const summary = [
    [{ value: "Payout method", ...HEAD }, { value: "Withdrawals", ...HEAD }, { value: "Total (PHP)", ...HEAD }],
    ...ordered.map((g) => [{ value: g.label, type: String }, { value: g.list.length, type: Number }, { value: g.list.reduce((s, r) => s + r.amount, 0), type: Number, format: MONEY }]),
    [{ value: "Total", ...BOLD }, { value: rows.length, type: Number, ...BOLD }, { value: rows.reduce((s, r) => s + r.amount, 0), type: Number, format: MONEY, ...BOLD }],
  ];
  const used = new Set<string>(["summary"]);
  const widths = cols.map((c) => ({ width: c.width }));
  const sheets = [
    { data: summary, sheet: "Summary", columns: [{ width: 18 }, { width: 13 }, { width: 16 }], stickyRowsCount: 1 },
    ...(layout === "split"
      ? ordered.map((g) => ({ data: sheetRows([...g.list].sort(byRelease), cols), sheet: sheetName(g.label, used), columns: widths, stickyRowsCount: 1 }))
      : [{
          data: sheetRows([...rows].sort((a, b) => payoutMethodOf(a).label.localeCompare(payoutMethodOf(b).label) || a.userName.localeCompare(b.userName)), cols),
          sheet: sheetName("Withdrawals", used), columns: widths, stickyRowsCount: 1,
        }]),
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return writeExcelFile(sheets as any).toBlob();
}
