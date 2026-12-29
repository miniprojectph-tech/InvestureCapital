"use client";

/**
 * Admin › New Year › Players: every Pop 2027 board — what each member has,
 * their spares, how close they are, and (click a row) their history of
 * fireworks, trades and spot picks.
 */
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/Card";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/compplan";
import { DIGITS, NEED, loadNyLog, loadNyPlayers, manilaDate, wordTiles, type Digit, type NyLog, type NyPlayer } from "@/lib/newyear";

type Filter = "all" | "close" | "done" | "trade" | "today";
type Sort = "close" | "recent" | "name" | "pops";
const missing = (p: NyPlayer) => DIGITS.flatMap((d) => Array.from({ length: Math.max(0, NEED[d] - (p.have?.[d] ?? 0)) }, () => d));
const DIGIT_COLOR: Record<Digit, string> = { "2": "#ff5d73", "0": "#5b8cff", "7": "#F5C66B" };
const when = (ms: number) => new Date(ms).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const nth = (n: number) => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

/** One line per round (all its fireworks together), one per trade or spot pick. */
function historyLines(log: NyLog[]) {
  const out: { key: string; at: number; node: React.ReactNode }[] = [];
  const rounds = new Map<string, NyLog[]>();
  for (const e of log) {
    if ((e.kind === "pop" || e.kind === "miss" || e.kind === "taken") && e.roundId) {
      const r = rounds.get(e.roundId);
      if (r) r.push(e); else { rounds.set(e.roundId, [e]); out.push({ key: e.roundId, at: e.at, node: null }); }
    } else if (e.kind === "trade") {
      out.push({ key: e.id, at: e.at, node: <>Traded {e.cost ?? 3} spares for a <b style={{ color: DIGIT_COLOR[e.d ?? "7"] }}>{e.d}</b>{e.completed ? " · finished 2027" : ""}</> });
    } else if (e.kind === "spot") {
      out.push({ key: e.id, at: e.at, node: e.rush ? <>Got <b className="text-[#F5C66B]">spot {e.spot}</b> at random in the rush</> : <>Picked <b className="text-[#F5C66B]">spot {e.spot}</b></> });
    }
  }
  for (const line of out) {
    const shots = rounds.get(line.key);
    if (!shots) continue;
    shots.sort((a, b) => a.at - b.at);
    const pop = shots.find((s) => s.kind === "pop");
    const taken = shots.filter((s) => s.kind === "taken").length;
    const missed = shots.filter((s) => s.kind === "miss").length;
    line.at = shots[0].at;
    if (pop) {
      line.node = <>Popped a <b style={{ color: DIGIT_COLOR[pop.d ?? "7"] }}>{pop.d}</b>{pop.spare ? " (spare)" : ""} · {nth(pop.shot ?? 1)} firework{pop.completed ? " · finished 2027" : ""}</>;
    } else {
      const parts = [missed ? `missed ${missed}` : "", taken ? `${taken} popped by someone first` : ""].filter(Boolean).join(", ");
      const all = shots.length >= (shots[0].of ?? 3);
      line.node = <span className="text-text-muted">{all && !taken ? `Missed all ${shots.length} fireworks` : `No pop: ${parts}`}{!all ? ` (${shots.length} of ${shots[0].of ?? 3} used)` : ""}</span>;
    }
  }
  return out;
}

export function NyPlayersTab({ spareCost }: { spareCost: number }) {
  const [players, setPlayers] = useState<NyPlayer[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("close");
  const [open, setOpen] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, NyLog[] | "loading" | "error">>({});

  useEffect(() => {
    let off = false;
    loadNyPlayers().then((p) => { if (!off) { setPlayers(p); setErr(null); } }).catch(() => { if (!off) setErr("Couldn't load the players. Try again."); });
    return () => { off = true; };
  }, [reload]);

  const today = manilaDate(useNow(60_000));
  const FILTERS: { id: Filter; label: string; test: (p: NyPlayer) => boolean }[] = useMemo(() => [
    { id: "all", label: "All", test: () => true },
    { id: "close", label: "1 number away", test: (p) => !p.completedAt && missing(p).length === 1 },
    { id: "done", label: "Finished", test: (p) => !!p.completedAt },
    { id: "trade", label: "Can trade", test: (p) => !p.completedAt && (p.spares ?? 0) >= spareCost },
    { id: "today", label: "Played today", test: (p) => !!p.updatedAt && manilaDate(p.updatedAt) === today },
  ], [spareCost, today]);

  const counts = useMemo(() => {
    const ps = players ?? [];
    return {
      all: ps.length,
      today: ps.filter((p) => p.updatedAt && manilaDate(p.updatedAt) === today).length,
      close: ps.filter((p) => !p.completedAt && missing(p).length === 1).length,
      done: ps.filter((p) => !!p.completedAt).length,
      trade: ps.filter((p) => !p.completedAt && (p.spares ?? 0) >= spareCost).length,
    };
  }, [players, today, spareCost]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = FILTERS.find((x) => x.id === filter)!;
    const list = (players ?? []).filter((p) => f.test(p) && (!needle || (p.name ?? "").toLowerCase().includes(needle) || p.uid.toLowerCase().startsWith(needle)));
    const rank = (p: NyPlayer) => (p.completedAt ? -1 : missing(p).length);
    const by: Record<Sort, (a: NyPlayer, b: NyPlayer) => number> = {
      close: (a, b) => rank(a) - rank(b) || (b.spares ?? 0) - (a.spares ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      recent: (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      name: (a, b) => (a.name ?? "").localeCompare(b.name ?? ""),
      pops: (a, b) => (b.pops ?? 0) - (a.pops ?? 0),
    };
    return list.sort(by[sort]);
  }, [players, q, filter, sort, FILTERS]);

  const toggle = (uid: string) => {
    setOpen((o) => (o === uid ? null : uid));
    if (logs[uid] && logs[uid] !== "error") return;
    setLogs((l) => ({ ...l, [uid]: "loading" }));
    loadNyLog(uid).then((x) => setLogs((l) => ({ ...l, [uid]: x }))).catch(() => setLogs((l) => ({ ...l, [uid]: "error" })));
  };

  const tile = (label: string, value: number, tone?: string) => (
    <div className="rounded-lg border border-border bg-canvas px-3 py-2">
      <small className="block text-[11px] text-text-muted">{label}</small>
      <b className={cn("text-[18px] tabular-nums", tone ?? "text-text")}>{value.toLocaleString("en-PH")}</b>
    </div>
  );

  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[14px] font-semibold text-text">Players</p>
          <p className="m-0 text-[11px] text-text-muted">Everyone who has fired at least one firework. Click a member to see their history. Spares trade {spareCost} for 1 missing number.</p>
        </div>
        <button type="button" onClick={() => { setPlayers(null); setLogs({}); setReload((n) => n + 1); }} aria-label="Refresh" className="h-8 w-8 rounded-lg border border-border text-text-muted hover:text-text flex items-center justify-center"><RefreshCw className="w-3.5 h-3.5" /></button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-3">
        {tile("Players", counts.all)}
        {tile("Played today", counts.today)}
        {tile("1 number away", counts.close, "text-[#F5C66B]")}
        {tile("Finished 2027", counts.done, "text-green")}
        {tile("Can trade now", counts.trade)}
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <div className="relative w-full sm:w-[200px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-subtle" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name" className="w-full bg-canvas border border-border rounded-lg pl-8 pr-3 py-2 text-[12px] text-text outline-none focus:border-[#F5C66B]/50" />
        </div>
        {FILTERS.map((f) => (
          <button key={f.id} type="button" onClick={() => setFilter(f.id)} className={cn("text-[11px] px-2.5 py-1.5 rounded-full border transition", filter === f.id ? "border-[#F5C66B]/50 bg-[#F5C66B]/10 text-[#F5C66B]" : "border-border text-text-muted hover:text-text")}>
            {f.label}{f.id !== "all" ? ` · ${counts[f.id]}` : ""}
          </button>
        ))}
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort players" className="ml-auto bg-canvas border border-border rounded-lg px-2 py-1.5 text-[11px] text-text">
          <option value="close">Closest to finishing</option>
          <option value="recent">Played most recently</option>
          <option value="pops">Most pops</option>
          <option value="name">Name A–Z</option>
        </select>
      </div>

      {err && <p className="m-0 mt-3 text-[12px] text-red">{err}</p>}
      {!players && !err && <Loader2 className="w-4 h-4 animate-spin text-text-muted mt-4" />}
      {players && (
        <div className="overflow-x-auto mt-3">
          <div className="min-w-[640px]">
            <div className="grid grid-cols-[1.5fr_1fr_1.1fr_.6fr_1fr_20px] gap-2 px-2 pb-1.5 text-[11px] text-text-muted">
              <span>Member</span><span>Board</span><span>Spares</span><span>Pops</span><span>Last played</span><span />
            </div>
            {rows.length === 0 && <p className="m-0 px-2 py-3 text-[12px] text-text-subtle border-t border-border">{players.length ? "No players match." : "Nobody has played yet."}</p>}
            {rows.map((p) => {
              const miss = missing(p);
              const log = logs[p.uid];
              const isOpen = open === p.uid;
              const spareText = DIGITS.filter((d) => p.spareBy?.[d]).map((d) => `${p.spareBy[d]}×${d}`).join(", ");
              return (
                <div key={p.uid} className="border-t border-border">
                  <button type="button" onClick={() => toggle(p.uid)} aria-expanded={isOpen}
                    className={cn("w-full grid grid-cols-[1.5fr_1fr_1.1fr_.6fr_1fr_20px] gap-2 items-center px-2 py-2.5 text-left text-[12.5px] hover:bg-white/[0.02]", miss.length === 1 && !p.completedAt && "bg-[#F5C66B]/[0.04]")}>
                    <span className="min-w-0">
                      <span className="block truncate text-text font-medium">{p.name || "Member"}</span>
                      <span className="block text-[11px] text-text-muted">
                        {p.completedAt ? (p.spot ? `Spot ${p.spot} · finished ${when(p.completedAt)}` : `Finished ${when(p.completedAt)} · no spot yet`) : `needs ${miss.join(", ")}`}
                      </span>
                    </span>
                    <span className="flex">{wordTiles(p.have).map((t, k) => <b key={k} className={cn("w-[19px] h-[22px] mr-[2px] rounded text-[11px] flex items-center justify-center", t.on ? "bg-[#F5C66B] text-[#3A2700]" : "bg-white/[0.06] text-text-subtle")}>{t.d}</b>)}</span>
                    <span className="text-text tabular-nums">
                      {p.spares ?? 0}{spareText ? <span className="text-text-muted"> ({spareText})</span> : null}
                      {!p.completedAt && (p.spares ?? 0) >= spareCost && <span className="ml-1.5 text-[11px] text-green">can trade</span>}
                    </span>
                    <span className="tabular-nums text-text">{p.pops ?? 0}<span className="text-text-muted text-[11px]"> / {p.shots ?? 0}</span></span>
                    <span className="text-[11px] text-text-muted">{p.updatedAt ? when(p.updatedAt) : "—"}</span>
                    <ChevronDown className={cn("w-3.5 h-3.5 text-text-subtle transition", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && (
                    <div className="mx-2 mb-2.5 rounded-lg border border-border bg-canvas px-3 py-2.5">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-[11px] text-text-muted flex-1">History · {p.rounds ?? 0} round{p.rounds === 1 ? "" : "s"} played · {p.trades ?? 0} trade{p.trades === 1 ? "" : "s"}</span>
                        <Link href={`/admin/investors?member=${encodeURIComponent(p.uid)}&from=newyear-players#joined`} className="text-[11px] text-green hover:underline">Open in Investors</Link>
                      </div>
                      {log === "loading" && <Loader2 className="w-4 h-4 animate-spin text-text-subtle" />}
                      {log === "error" && <p className="text-[11px] text-red m-0">Couldn&apos;t load the history. Try again.</p>}
                      {Array.isArray(log) && log.length === 0 && <p className="text-[11px] text-text-subtle m-0">No history yet. Fireworks fired before the history started (Dec 26 update) aren&apos;t listed.</p>}
                      {Array.isArray(log) && log.length > 0 && (
                        <div className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-[11.5px]">
                          {historyLines(log).map((l) => (
                            <div key={l.key} className="contents"><span className="text-text-muted whitespace-nowrap">{when(l.at)}</span><span className="text-text">{l.node}</span></div>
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
      )}
    </Card>
  );
}
