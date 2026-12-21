"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/lib/utils";
import { loadAdminActivity, type ActivityRow } from "@/lib/adminTeam";

const fmtWhen = (ms: number) => new Date(ms).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const PAGE = 100;

/**
 * Admin › Settings › Admin activity: every admin action with the person who did
 * it (placements, withdrawals and the admin log), newest first. Admin-only.
 */
export function AdminActivityCard() {
  const [data, setData] = useState<{ rows: ActivityRow[]; names: Record<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [who, setWho] = useState<string>("all");
  const [shown, setShown] = useState(PAGE);
  const [dl, setDl] = useState(false);

  const fetchRows = () => loadAdminActivity().then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : "Could not load.")).finally(() => setLoading(false));
  const load = () => { setLoading(true); fetchRows(); };
  useEffect(() => { fetchRows(); }, []);

  const people = useMemo(() => {
    if (!data) return [];
    const count = new Map<string, number>();
    for (const r of data.rows) count.set(r.by, (count.get(r.by) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([uid, n]) => ({ uid, n, name: data.names[uid] ?? "Unknown" }));
  }, [data]);
  const rows = useMemo(() => (data ? data.rows.filter((r) => who === "all" || r.by === who) : []), [data, who]);
  const nameOf = (uid: string) => data?.names[uid] ?? "Unknown";

  async function excel() {
    setDl(true);
    try {
      const { default: writeExcelFile } = await import("write-excel-file/browser");
      const header = ["When (Manila)", "Who", "What", "Member"].map((h) => ({ value: h, fontWeight: "bold" as const, backgroundColor: "#E8F5EE" }));
      const body = rows.map((r) => [fmtWhen(r.at), nameOf(r.by), r.what, r.member].map((v) => ({ value: v, type: String })));
      const blob = await writeExcelFile([header, ...body], { sheet: "Admin activity", columns: [20, 24, 60, 28].map((width) => ({ width })), stickyRowsCount: 1 }).toBlob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `admin-activity${who === "all" ? "" : "-" + nameOf(who).replace(/[^\w]+/g, "-").toLowerCase()}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } finally { setDl(false); }
  }

  return (
    <Card className="mb-3">
      <CardHeader
        title="Admin activity"
        subtitle="Approvals, releases and other admin changes, with the person who did each one. Members never see this."
        right={
          <div className="flex items-center gap-2">
            <button onClick={load} disabled={loading} className="p-2 rounded-lg border border-border text-text-muted hover:text-text disabled:opacity-50" aria-label="Refresh"><RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} /></button>
            <button onClick={excel} disabled={!rows.length || dl} className="px-3 py-2 rounded-lg border border-border text-[12px] flex items-center gap-1.5 disabled:opacity-40">{dl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Excel</button>
          </div>
        }
      />
      {error && <p className="text-[12px] text-red m-0 mb-2">{error}</p>}
      {!data ? (
        !error && <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-text-subtle" /></div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {[{ uid: "all", name: "All", n: data.rows.length }, ...people].map((p) => (
              <button key={p.uid} onClick={() => { setWho(p.uid); setShown(PAGE); }} aria-pressed={who === p.uid}
                className={cn("text-[12px] px-3 py-1 rounded-full border", who === p.uid ? "text-gold border-gold/45 bg-gold/10" : "text-text-muted border-border bg-canvas hover:text-text")}>
                {p.name} <span className="text-text-subtle">{p.n}</span>
              </button>
            ))}
          </div>
          <div className="overflow-x-auto border border-border rounded-xl">
            <table className="w-full text-[12.5px] border-collapse min-w-[620px]">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-text-subtle">
                  <th className="text-left font-semibold px-3 py-2 border-b border-border">When</th>
                  <th className="text-left font-semibold px-3 py-2 border-b border-border">Who</th>
                  <th className="text-left font-semibold px-3 py-2 border-b border-border">What</th>
                  <th className="text-left font-semibold px-3 py-2 border-b border-border">Member</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((r) => (
                  <tr key={r.id} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 text-text-muted whitespace-nowrap tabular-nums">{fmtWhen(r.at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap"><span className="inline-flex items-center gap-1.5 font-medium"><Avatar name={nameOf(r.by)} id={r.by} size={20} />{nameOf(r.by)}</span></td>
                    <td className="px-3 py-2">{r.what}</td>
                    <td className="px-3 py-2 text-text-muted">{r.member || "–"}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-text-subtle">Nothing yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {rows.length > shown && (
            <button onClick={() => setShown((n) => n + PAGE)} className="mt-3 text-[12px] text-gold hover:underline">Show {Math.min(PAGE, rows.length - shown)} more</button>
          )}
          <p className="text-[11px] text-text-subtle m-0 mt-2">Shows the most recent {data.rows.length} actions. Before separate logins, everything was done from one shared account, so older actions all show that account.</p>
        </>
      )}
    </Card>
  );
}
