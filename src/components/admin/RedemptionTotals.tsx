"use client";

import { useMemo, useState } from "react";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { Card } from "@/components/Card";
import { cn, formatPHP } from "@/lib/utils";
import { REWARD_TYPE_LABELS, type Redemption } from "@/lib/rewards";
import { PERIOD_LABEL, periodRange, periodText, summarize, manilaYmd, downloadRedemptionsExcel, type RedemptionPeriod } from "@/lib/redemptionsReport";

const PERIODS: RedemptionPeriod[] = ["week", "month", "all", "custom"];
const pts = (v: number) => `${Math.round(v).toLocaleString("en-PH")} pts`;

/** Admin › Rewards & redemptions: how much has been given / is waiting, for a period, plus the Excel download. */
export function RedemptionTotals({ redemptions }: { redemptions: Redemption[] }) {
  const [now] = useState(() => Date.now());
  const [period, setPeriod] = useState<RedemptionPeriod>("all");
  const [from, setFrom] = useState(() => manilaYmd(now - 6 * 86_400_000));
  const [to, setTo] = useState(() => manilaYmd(now));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const range = periodRange(period, now, from, to);
  const rows = useMemo(() => redemptions.filter((r) => r.createdAt >= range.start && r.createdAt < range.end), [redemptions, range.start, range.end]);
  const sum = useMemo(() => summarize(rows), [rows]);
  const line = periodText(period, range, rows);
  const top = sum.members[0];

  async function download() {
    setBusy(true); setErr(null); setDone(null);
    try {
      const label = period === "custom" ? `${manilaYmd(range.start)}_to_${manilaYmd(range.end - 1)}` : { week: "ThisWeek", month: "ThisMonth", all: "AllTime" }[period];
      setDone(await downloadRedemptionsExcel(rows, line, label));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not make the file. Try again.");
    } finally { setBusy(false); }
  }

  const box = "flex-1 min-w-[150px] rounded-lg border border-border px-3 py-2.5";
  return (
    <Card className="mb-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {PERIODS.map((p) => (
          <button key={p} type="button" onClick={() => setPeriod(p)}
            className={cn("text-[11px] px-2.5 py-1.5 rounded-md border transition", period === p ? "border-green/50 bg-green/10 text-green" : "border-border text-text-muted hover:bg-card-elev")}>
            {PERIOD_LABEL[p]}{p === "custom" ? "…" : ""}
          </button>
        ))}
        {period === "custom" && (
          <span className="flex items-center gap-1.5 text-[11px] text-text-muted">
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="bg-canvas border border-border rounded-md px-2 py-1 text-[11px] text-text" aria-label="From" />
            to
            <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="bg-canvas border border-border rounded-md px-2 py-1 text-[11px] text-text" aria-label="To" />
          </span>
        )}
        <button type="button" onClick={() => void download()} disabled={busy || rows.length === 0}
          className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-strong text-[11px] text-text hover:bg-card-elev disabled:opacity-50">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5 text-green" />} Download Excel
        </button>
      </div>
      <p className="text-[10px] text-text-subtle m-0 mt-1.5">{line}{err ? "" : done ? ` · Downloaded ${done}` : ""}</p>
      {err && <p className="text-[11px] text-red m-0 mt-1">{err}</p>}

      <div className="flex flex-wrap gap-2 mt-3">
        <div className={box}>
          <p className="text-[10px] text-text-muted m-0">Given out (fulfilled)</p>
          <p className="text-[18px] font-medium text-green m-0 mt-0.5 font-mono tabular-nums">{formatPHP(sum.by.fulfilled.peso)}</p>
          <p className="text-[10px] text-text-subtle m-0 mt-0.5">{sum.by.fulfilled.count.toLocaleString()} redemptions · {pts(sum.by.fulfilled.points)}</p>
        </div>
        <div className={box}>
          <p className="text-[10px] text-text-muted m-0">Waiting (pending)</p>
          <p className="text-[18px] font-medium m-0 mt-0.5 font-mono tabular-nums">{formatPHP(sum.by.pending.peso)}</p>
          <p className="text-[10px] text-text-subtle m-0 mt-0.5">{sum.by.pending.count.toLocaleString()} redemptions · {pts(sum.by.pending.points)} · {sum.itemsToShip} item{sum.itemsToShip === 1 ? "" : "s"} to ship</p>
        </div>
        <div className={box}>
          <p className="text-[10px] text-text-muted m-0">Rejected</p>
          <p className="text-[18px] font-medium text-text-muted m-0 mt-0.5 font-mono tabular-nums">{sum.by.rejected.count.toLocaleString()}</p>
          <p className="text-[10px] text-text-subtle m-0 mt-0.5">{pts(sum.by.rejected.points)} went back to members</p>
        </div>
        <div className={box}>
          <p className="text-[10px] text-text-muted m-0">Members who redeemed</p>
          <p className="text-[18px] font-medium m-0 mt-0.5 font-mono tabular-nums">{sum.members.length.toLocaleString()}</p>
          <p className="text-[10px] text-text-subtle m-0 mt-0.5 truncate">{top ? `Top: ${top.name} · ${top.peso ? formatPHP(top.peso) : pts(top.points)}` : "—"}</p>
        </div>
      </div>

      {sum.rewards.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <p className="text-[10px] text-text-muted m-0 mb-1">By reward</p>
          <table className="w-full text-[11px] tabular-nums border-collapse min-w-[520px]">
            <thead>
              <tr className="text-text-muted text-left border-b border-border-strong">
                <th className="font-normal py-1.5 pr-2">Reward</th><th className="font-normal py-1.5 pr-2">Type</th>
                <th className="font-normal py-1.5 pr-2 text-right">Fulfilled</th><th className="font-normal py-1.5 pr-2 text-right">Pending</th>
                <th className="font-normal py-1.5 pr-2 text-right">Points</th><th className="font-normal py-1.5 text-right">₱ given</th>
              </tr>
            </thead>
            <tbody>
              {sum.rewards.map((r) => (
                <tr key={r.name} className="border-b border-border">
                  <td className="py-1.5 pr-2">{r.name}</td><td className="py-1.5 pr-2 text-text-muted">{REWARD_TYPE_LABELS[r.type] ?? r.type}</td>
                  <td className="py-1.5 pr-2 text-right font-mono">{r.fulfilled.toLocaleString()}</td><td className="py-1.5 pr-2 text-right font-mono">{r.pending.toLocaleString()}</td>
                  <td className="py-1.5 pr-2 text-right font-mono">{r.points.toLocaleString()}</td><td className="py-1.5 text-right font-mono">{r.type === "wallet" ? formatPHP(r.peso) : "—"}</td>
                </tr>
              ))}
              <tr className="font-medium">
                <td className="py-1.5 pr-2">Total</td><td />
                <td className="py-1.5 pr-2 text-right font-mono">{sum.by.fulfilled.count.toLocaleString()}</td><td className="py-1.5 pr-2 text-right font-mono">{sum.by.pending.count.toLocaleString()}</td>
                <td className="py-1.5 pr-2 text-right font-mono">{(sum.by.fulfilled.points + sum.by.pending.points).toLocaleString()}</td><td className="py-1.5 text-right font-mono">{formatPHP(sum.by.fulfilled.peso)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-[10px] text-text-subtle m-0 mt-1">Rejected ones gave their points back, so they aren&apos;t in these totals.</p>
        </div>
      )}
    </Card>
  );
}
