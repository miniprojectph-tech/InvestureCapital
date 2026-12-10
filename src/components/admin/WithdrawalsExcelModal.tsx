"use client";

import { useState } from "react";
import { Loader2, FileSpreadsheet } from "lucide-react";
import { Modal } from "@/components/Modal";
import { cn, formatPHP } from "@/lib/utils";
import type { WithdrawalRequest } from "@/lib/withdrawals";
import { downloadWithdrawalsExcel, payoutMethodOf, type WithdrawalsLayout } from "@/lib/withdrawalsExcel";

type Choice = { key: string; title: string; rows: WithdrawalRequest[]; note?: string };

/** Admin › Withdrawals › Pending / Approved: pick the day (or every day) and the layout, then download the .xlsx. */
export function WithdrawalsExcelModal({ open, onClose, tabLabel, dayTitle, dayRows, allRows, searching, releaseAt, releaseLabel }: {
  open: boolean;
  onClose: () => void;
  tabLabel: string;
  dayTitle: string | null;
  dayRows: WithdrawalRequest[];
  allRows: WithdrawalRequest[];
  searching: boolean;
  releaseAt: (r: WithdrawalRequest) => number | null;
  releaseLabel: (r: WithdrawalRequest) => string;
}) {
  const [which, setWhich] = useState<"day" | "all">("day");
  const [layout, setLayout] = useState<WithdrawalsLayout>("split");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const overdue = allRows.filter((r) => releaseLabel(r).startsWith("Overdue")).length;
  const choices: Choice[] = [
    ...(dayTitle ? [{ key: "day", title: dayTitle, rows: dayRows }] : []),
    { key: "all", title: `Every day in ${tabLabel}`, rows: allRows, note: overdue ? `includes ${overdue} overdue` : undefined },
  ];
  const pick = choices.find((c) => c.key === which) ?? choices[choices.length - 1];
  const methods = new Set(pick.rows.map((r) => payoutMethodOf(r).key)).size;
  const sum = (rows: WithdrawalRequest[]) => rows.reduce((s, r) => s + r.amount, 0);

  async function download() {
    if (!pick.rows.length) return setErr("Nothing to download.");
    setBusy(true); setErr(null);
    try {
      await downloadWithdrawalsExcel({ rows: pick.rows, layout, tabLabel, releaseAt, releaseLabel });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not make the file. Try again.");
    } finally { setBusy(false); }
  }

  const opt = (on: boolean) => cn("w-full text-left flex gap-2.5 items-start px-3 py-2 rounded-lg border text-[12px] transition", on ? "border-green/50 bg-green/10" : "border-border hover:bg-card-elev");
  const dot = (on: boolean) => cn("w-3.5 h-3.5 mt-0.5 rounded-full border-2 shrink-0", on ? "border-[4px] border-green" : "border-border-strong");

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title={`Download ${tabLabel.toLowerCase()} withdrawals`} maxWidth="max-w-md">
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-[11px] text-text-muted m-0 mb-1.5">Which withdrawals{searching ? " (matching your search)" : ""}</p>
          <div className="flex flex-col gap-1.5">
            {choices.map((c) => (
              <button key={c.key} type="button" onClick={() => setWhich(c.key as "day" | "all")} className={opt(pick.key === c.key)}>
                <span className={dot(pick.key === c.key)} />
                <span className="min-w-0">
                  <span className="block text-text">{c.title}</span>
                  <span className="block text-[11px] text-text-muted">{c.rows.length} withdrawal{c.rows.length === 1 ? "" : "s"} · {formatPHP(sum(c.rows))}{c.note ? ` (${c.note})` : ""}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="text-[11px] text-text-muted m-0 mb-1.5">Layout</p>
          <div className="flex flex-col gap-1.5">
            <button type="button" onClick={() => setLayout("split")} className={opt(layout === "split")}>
              <span className={dot(layout === "split")} />
              <span><span className="block text-text">One sheet per payout method</span><span className="block text-[11px] text-text-muted">Summary, then {methods === 1 ? "1 method sheet" : `${methods} method sheets`} (GCash, Maya, banks…)</span></span>
            </button>
            <button type="button" onClick={() => setLayout("one")} className={opt(layout === "one")}>
              <span className={dot(layout === "one")} />
              <span><span className="block text-text">Everything on one sheet</span><span className="block text-[11px] text-text-muted">Summary, then all sorted by payout method, then name</span></span>
            </button>
          </div>
        </div>
        <p className="text-[10px] text-text-subtle m-0">Includes account names and numbers (as text, so a leading 0 stays), plus blank &ldquo;Reference no.&rdquo; and &ldquo;Sent ✓&rdquo; columns. The file contains account numbers, so keep it private.</p>
        {err && <p className="text-[11px] text-red m-0">{err}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted">Cancel</button>
          <button type="button" onClick={() => void download()} disabled={busy || !pick.rows.length} className="flex-1 py-2.5 rounded-lg bg-gold text-gold-dark text-[12px] font-medium disabled:opacity-50 flex items-center justify-center gap-1.5">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />} Download
          </button>
        </div>
      </div>
    </Modal>
  );
}
