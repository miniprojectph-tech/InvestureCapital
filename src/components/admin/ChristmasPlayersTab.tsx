"use client";

/**
 * Admin › Christmas › Players: every member's CHRISTMAS board, who is close to
 * finishing, and (click a row) where each of their letters came from.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, Download, Loader2, RefreshCw, Search } from "lucide-react";
import { Card } from "@/components/Card";
import { cn } from "@/lib/utils";
import {
  XMAS_LETTERS, boardTiles, lettersHeld, missingLetters, loadLetterLog, manilaDate, useXmasPlayers,
  type LetterLog, type XmasPlayer, type XmasStats,
} from "@/lib/christmas";

type Filter = "all" | "close" | "done" | "spares" | "drops";
type Sort = "close" | "recent" | "name" | "letters";
const FILTERS: { id: Filter; label: string; test: (p: XmasPlayer) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "close", label: "1 letter away", test: (p) => missingLetters(p.have).length === 1 },
  { id: "done", label: "Completed", test: (p) => (p.setsDone ?? 0) > 0 },
  { id: "spares", label: "Has 3+ spares", test: (p) => (p.spares ?? 0) >= 3 },
  { id: "drops", label: "Caught in drops", test: (p) => (p.dropsCaught ?? 0) > 0 },
];
const SOURCE: Record<LetterLog["source"], string> = { daily: "Daily letter", drop: "Santa drop", trade: "Traded spares", redeem: "Redeemed" };
const when = (ms: number) => new Date(ms).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function ChristmasPlayersTab({ stats }: { stats: XmasStats | null }) {
  const { players, loaded, reload } = useXmasPlayers();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("close");
  const [open, setOpen] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, LetterLog[] | "loading" | "error">>({});
  const [limit, setLimit] = useState(100);

  const [openedAt] = useState(() => Date.now());
  const today = manilaDate(openedAt);
  const summary = useMemo(() => {
    const miss: Record<string, number> = {};
    for (const p of players) for (const l of missingLetters(p.have)) miss[l] = (miss[l] ?? 0) + 1;
    const top = XMAS_LETTERS.map((l) => [l, miss[l] ?? 0] as const).sort((a, b) => b[1] - a[1])[0];
    return {
      close: players.filter((p) => missingLetters(p.have).length === 1).length,
      done: players.reduce((s, p) => s + (p.setsDone ?? 0), 0),
      today: players.filter((p) => p.lastDay === today || (p.lastLetter?.at && manilaDate(p.lastLetter.at) === today)).length,
      missing: top && players.length ? { letter: top[0], pct: Math.round((top[1] / players.length) * 100) } : null,
    };
  }, [players, today]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = FILTERS.find((x) => x.id === filter)!;
    const list = players.filter((p) => f.test(p) && (!needle || (p.name ?? "").toLowerCase().includes(needle) || p.uid.toLowerCase().startsWith(needle)));
    const by: Record<Sort, (a: XmasPlayer, b: XmasPlayer) => number> = {
      close: (a, b) => lettersHeld(b.have) - lettersHeld(a.have) || (b.spares ?? 0) - (a.spares ?? 0),
      recent: (a, b) => (b.lastLetter?.at ?? b.updatedAt ?? 0) - (a.lastLetter?.at ?? a.updatedAt ?? 0),
      name: (a, b) => (a.name ?? "").localeCompare(b.name ?? ""),
      letters: (a, b) => (b.lettersTotal ?? 0) - (a.lettersTotal ?? 0),
    };
    return list.sort(by[sort]);
  }, [players, q, filter, sort]);

  const toggle = (uid: string) => {
    if (open === uid) { setOpen(null); return; }
    setOpen(uid);
    if (logs[uid] && logs[uid] !== "error") return;
    setLogs((l) => ({ ...l, [uid]: "loading" }));
    loadLetterLog(uid).then((x) => setLogs((l) => ({ ...l, [uid]: x }))).catch(() => setLogs((l) => ({ ...l, [uid]: "error" })));
  };

  const exportCsv = () => {
    const head = ["Name", "Member ID", "Letters on board (of 9)", "Missing", "Spares", "Words completed", "Letters received", "Daily letters", "Caught in drops", "Last letter", "Last letter from", "Last letter at"];
    const lines = rows.map((p) => [
      p.name, p.uid, lettersHeld(p.have), missingLetters(p.have).join(" "), p.spares ?? 0, p.setsDone ?? 0, p.lettersTotal ?? 0, p.daysCollected ?? 0, p.dropsCaught ?? 0,
      p.lastLetter?.letters.join(" ") ?? "", p.lastLetter ? SOURCE[p.lastLetter.source] : "", p.lastLetter ? when(p.lastLetter.at) : "",
    ].map(csvCell).join(","));
    const blob = new Blob(["﻿" + [head.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `christmas-players-${today}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const tile = (label: string, value: string, tone?: string, sub?: string) => (
    <div className="rounded-lg bg-card-elev px-3 py-2.5">
      <p className="m-0 text-[10px] text-text-muted">{label}</p>
      <p className={cn("m-0 text-[18px] font-semibold tabular-nums", tone)}>{value}</p>
      {sub && <p className="m-0 text-[10px] text-text-subtle">{sub}</p>}
    </div>
  );

  return (
    <Card>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {tile("Playing", players.length.toLocaleString())}
        {tile("1 letter away", summary.close.toLocaleString(), "text-[#F5C66B]")}
        {tile("Words completed", summary.done.toLocaleString(), "text-green")}
        {tile("Got a letter today", summary.today.toLocaleString(), undefined, `${(stats?.dropCatches ?? 0).toLocaleString()} drop catches so far`)}
        {tile("Most missing", summary.missing ? summary.missing.letter : "—", undefined, summary.missing ? `${summary.missing.pct}% of players don't have it` : undefined)}
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-4">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-subtle" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name" className="w-full bg-canvas border border-border rounded-lg pl-8 pr-3 py-2 text-[12px] text-text outline-none focus:border-[#F5C66B]/50" />
        </div>
        {FILTERS.map((f) => (
          <button key={f.id} type="button" onClick={() => setFilter(f.id)} className={cn("text-[11px] px-2.5 py-1.5 rounded-full border transition", filter === f.id ? "border-[#F5C66B]/50 bg-[#F5C66B]/10 text-[#F5C66B]" : "border-border text-text-muted hover:text-text")}>
            {f.label}
          </button>
        ))}
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="ml-auto bg-canvas border border-border rounded-lg px-2 py-1.5 text-[11px] text-text">
          <option value="close">Closest to finishing</option>
          <option value="recent">Latest letter</option>
          <option value="letters">Most letters received</option>
          <option value="name">Name</option>
        </select>
        <button type="button" onClick={reload} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-border text-text-muted hover:text-text flex items-center gap-1.5"><RefreshCw className="w-3 h-3" /> Refresh</button>
        <button type="button" onClick={exportCsv} disabled={!rows.length} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-border text-text-muted hover:text-text flex items-center gap-1.5 disabled:opacity-50"><Download className="w-3 h-3" /> Excel (CSV)</button>
      </div>

      <div className="mt-3 overflow-x-auto">
        <div className="min-w-[720px]">
          <div className="grid grid-cols-[minmax(0,1.3fr)_200px_60px_60px_70px_minmax(0,1.2fr)_20px] gap-3 px-2 py-1.5 text-[10px] uppercase tracking-wider text-text-subtle border-b border-border">
            <span>Member</span><span>Board</span><span className="text-right">Spares</span><span className="text-right">Done</span><span className="text-right">Letters</span><span>Last letter</span><span />
          </div>
          {!loaded && <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-[#F5C66B]" /></div>}
          {loaded && rows.length === 0 && <p className="text-[12px] text-text-subtle text-center py-8 m-0">{players.length ? "No player matches." : "Nobody has a letter yet."}</p>}
          {rows.slice(0, limit).map((p) => {
            const isOpen = open === p.uid;
            const log = logs[p.uid];
            return (
              <div key={p.uid} className={cn("border-b border-border", isOpen && "bg-card-elev/40")}>
                <button type="button" onClick={() => toggle(p.uid)} className="w-full grid grid-cols-[minmax(0,1.3fr)_200px_60px_60px_70px_minmax(0,1.2fr)_20px] gap-3 items-center px-2 py-2 text-left text-[12px] hover:bg-card-elev/40">
                  <span className="truncate text-text">{p.name || p.uid.slice(0, 8)}</span>
                  <span className="flex gap-[2px]">
                    {boardTiles(p.have).map((t, k) => <b key={k} className={cn("w-[19px] h-[22px] rounded text-[11px] flex items-center justify-center", t.on ? "bg-[#F5C66B] text-[#3A2700]" : "bg-white/[0.06] text-text-subtle")}>{t.letter}</b>)}
                  </span>
                  <span className={cn("text-right tabular-nums", (p.spares ?? 0) >= 3 ? "text-[#F5C66B]" : "text-text-muted")}>{p.spares ?? 0}</span>
                  <span className="text-right tabular-nums text-text-muted">{p.setsDone ? `${p.setsDone}×` : "0"}</span>
                  <span className="text-right tabular-nums text-text-muted">{p.lettersTotal ?? 0}</span>
                  <span className="truncate text-[11px] text-text-muted">{p.lastLetter ? `${p.lastLetter.letters.join(" ") || "—"} · ${SOURCE[p.lastLetter.source]} · ${when(p.lastLetter.at)}` : p.today ? `${p.today.letters.join(" ")} · Daily letter · ${p.today.day}` : "—"}</span>
                  {isOpen ? <ChevronUp className="w-3.5 h-3.5 text-text-subtle" /> : <ChevronDown className="w-3.5 h-3.5 text-text-subtle" />}
                </button>
                {isOpen && (
                  <div className="px-3 pb-3">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-muted mb-2">
                      <span>{p.daysCollected ?? 0} daily letters</span>
                      <span>{p.dropsCaught ?? 0} caught in Santa drops</span>
                      <span>{p.setsDone ?? 0} words completed</span>
                      <Link href={`/admin/member/${p.uid}`} className="text-[#F5C66B] hover:underline">Open account</Link>
                    </div>
                    {log === "loading" && <Loader2 className="w-4 h-4 animate-spin text-text-subtle" />}
                    {log === "error" && <p className="text-[11px] text-red m-0">Couldn&apos;t load the history. Try again.</p>}
                    {Array.isArray(log) && log.length === 0 && <p className="text-[11px] text-text-subtle m-0">No history yet. Letters given before the history started (Nov 2026 update) aren&apos;t listed.</p>}
                    {Array.isArray(log) && log.length > 0 && (
                      <div className="grid grid-cols-[130px_70px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px]">
                        {log.map((e) => (
                          <div key={e.id} className="contents">
                            <span className="text-text-subtle tabular-nums">{when(e.at)}</span>
                            <span className="flex gap-[2px]">{e.letters.length ? e.letters.map((l, k) => <b key={k} className="w-[17px] h-[20px] rounded bg-[#F5C66B] text-[#3A2700] text-[10px] flex items-center justify-center">{l}</b>) : <span className="text-text-subtle">—</span>}</span>
                            <span className="text-text-muted">
                              {SOURCE[e.source]}{e.note && e.note !== SOURCE[e.source] ? ` · ${e.note}` : ""}
                              {e.spares ? ` · ${e.spares === e.letters.length ? "already had it, became a spare" : `${e.spares} became spare${e.spares > 1 ? "s" : ""}`}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + 200)} className="mt-3 text-[11px] text-[#F5C66B] hover:underline">Show more ({rows.length - limit} left)</button>
      )}
      <p className="text-[10px] text-text-subtle mt-2 m-0">Showing {Math.min(rows.length, limit)} of {rows.length}. Gold = has the letter, grey = missing. Only admins see this.</p>
    </Card>
  );
}
