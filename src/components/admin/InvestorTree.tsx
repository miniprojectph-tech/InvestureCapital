"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { httpsCallable } from "firebase/functions";
import { Download, Loader2, Maximize2, Minus, Plus, RefreshCw, Search } from "lucide-react";
import { getFirebase } from "@/lib/firebase";
import { cn, formatPHP } from "@/lib/utils";

/** One member as sent by adminInvestorTree (admins only). */
export type InvestorTreeMember = Raw;
type Raw = { u: string; n: string; e: string; up: string | null; j: number | null; a: number; p: string[]; tl?: 1; b?: 1; ad?: 1 };
type Member = Raw & { kids: string[] };
type Team = { size: number; active: number; placed: number; deep: number; perLevel: number[] };

const PAGE = 12; // children shown per branch before "Show more"
const W = 172, H = 66, GX = 18, GY = 56; // card size and gaps in the chart
const MAX_UPS_IN_CHART = 3;

const peso = (n: number) => formatPHP(n).replace(/\.00$/, "");
const initials = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
const fmtDate = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" }) : "—");

async function loadTree(): Promise<{ generatedAt: number; members: Raw[] }> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected.");
  const r = await httpsCallable<unknown, { generatedAt: number; members: Raw[] }>(functions, "adminInvestorTree", { timeout: 120_000 })({});
  return r.data;
}

/** Build the member map, children lists, and per-member team stats (one pass, loop-safe). */
function buildTree(rows: Raw[]) {
  const by = new Map<string, Member>();
  for (const r of rows) by.set(r.u, { ...r, kids: [] });
  for (const m of by.values()) {
    if (m.up && !by.has(m.up)) m.up = null; // inviter's account is gone → treat as top
    if (m.up) by.get(m.up)!.kids.push(m.u);
  }
  // Break any invite loop (A invited B invited A): the member seen again becomes a top.
  for (const m of by.values()) {
    const seen = new Set<string>([m.u]);
    let c = m.up;
    while (c) {
      if (seen.has(c)) {
        const loopAt = by.get(c)!;
        if (loopAt.up) by.get(loopAt.up)!.kids = by.get(loopAt.up)!.kids.filter((k) => k !== c);
        loopAt.up = null;
        break;
      }
      seen.add(c);
      c = by.get(c)!.up;
    }
  }
  const byJoin = (a: string, b: string) => (by.get(a)!.j ?? 0) - (by.get(b)!.j ?? 0);
  for (const m of by.values()) m.kids.sort(byJoin);

  const teams = new Map<string, Team>();
  const teamOf = (id: string): Team => {
    const hit = teams.get(id);
    if (hit) return hit;
    const t: Team = { size: 0, active: 0, placed: 0, deep: 0, perLevel: [] };
    const stack: [string, number][] = by.get(id)!.kids.map((k) => [k, 1]);
    while (stack.length) {
      const [k, l] = stack.pop()!;
      const m = by.get(k)!;
      t.size++;
      if (m.a > 0) t.active++;
      t.placed += m.a;
      t.deep = Math.max(t.deep, l);
      t.perLevel[l] = (t.perLevel[l] ?? 0) + 1;
      for (const c of m.kids) stack.push([c, l + 1]);
    }
    teams.set(id, t);
    return t;
  };
  return { by, teamOf };
}

/**
 * Admin › Investors › Tree: search an investor, see their upline chain and their
 * whole team below, as a chart (pan/zoom, branches open on demand) or a list.
 */
export function InvestorTree() {
  const [data, setData] = useState<{ generatedAt: number; members: Raw[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const fetchTree = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      setData(await loadTree());
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not load the tree.");
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    let live = true;
    loadTree()
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not load the tree."); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, []);

  if (!data) {
    return (
      <div className="bg-card border border-border rounded-2xl p-6 text-[12px] text-text-muted flex items-center gap-2">
        {err ? <span className="text-red">{err}</span> : <><Loader2 className="w-4 h-4 animate-spin" /> Loading every investor…</>}
        {err && <button onClick={fetchTree} className="ml-2 underline">Try again</button>}
      </div>
    );
  }
  return <InvestorTreeView members={data.members} generatedAt={data.generatedAt} reloading={busy} onReload={fetchTree} />;
}

/** The tree screen for a given member list (the tab loads it from adminInvestorTree). */
export function InvestorTreeView({ members, generatedAt, reloading = false, onReload }: { members: Raw[]; generatedAt: number; reloading?: boolean; onReload?: () => void }) {
  const tree = useMemo(() => buildTree(members), [members]);
  return <TreeView tree={tree} generatedAt={generatedAt} reloading={reloading} onReload={onReload ?? (() => {})} />;
}

type TreeData = ReturnType<typeof buildTree>;

function TreeView({ tree, generatedAt, reloading, onReload }: { tree: TreeData; generatedAt: number; reloading: boolean; onReload: () => void }) {
  const { by, teamOf } = tree;
  const firstPick = useMemo(() => {
    let best: Member | null = null;
    for (const m of by.values()) if (!m.up && (!best || teamOf(m.u).size > teamOf(best.u).size)) best = m;
    return best?.u ?? null;
  }, [by, teamOf]);

  const [center, setCenter] = useState<string | null>(firstPick);
  const [selected, setSelected] = useState<string | null>(firstPick);
  const [depth, setDepth] = useState(2);
  const [showUps, setShowUps] = useState(true);
  const [view, setView] = useState<"chart" | "list">("chart");
  const [open, setOpen] = useState<Set<string>>(() => {
    // Start with the first member's first 2 levels open.
    const s = new Set<string>();
    const walk = (x: string, l: number) => { if (l >= 2) return; s.add(x); for (const k of by.get(x)!.kids) walk(k, l + 1); };
    if (firstPick) walk(firstPick, 0);
    return s;
  });
  const [shown, setShown] = useState<Record<string, number>>({});
  const [fitKey, setFitKey] = useState(0);

  // A reload can drop a member; fall back to the biggest tree.
  const c = center && by.has(center) ? center : firstPick;
  const sel = selected && by.has(selected) ? selected : c;

  const openTo = useCallback((id: string, d: number) => {
    const s = new Set<string>();
    const walk = (x: string, l: number) => {
      if (l >= d) return;
      s.add(x);
      for (const k of by.get(x)!.kids) walk(k, l + 1);
    };
    walk(id, 0);
    return s;
  }, [by]);

  const go = useCallback((id: string) => {
    setCenter(id);
    setSelected(id);
    setOpen(openTo(id, depth));
    setShown({});
    setFitKey((k) => k + 1);
  }, [depth, openTo]);

  const uplines = useCallback((id: string) => {
    const out: string[] = [];
    let u = by.get(id)?.up ?? null;
    while (u && out.length < 200) { out.unshift(u); u = by.get(u)?.up ?? null; }
    return out;
  }, [by]);

  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const more = (id: string) => setShown((s) => ({ ...s, [id]: (s[id] ?? PAGE) + PAGE }));

  if (!c || !sel) return <div className="bg-card border border-border rounded-2xl p-6 text-[12px] text-text-muted">No investors yet.</div>;
  const cm = by.get(c)!, ct = teamOf(c), ups = uplines(c);

  return (
    <div>
      {/* Search + view controls */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <TreeSearch by={by} onPick={go} />
        <div className="flex bg-card border border-border rounded-lg p-0.5" role="tablist" aria-label="View">
          {(["chart", "list"] as const).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => { setView(v); if (v === "chart") setFitKey((k) => k + 1); }} className={cn("px-3 py-1.5 rounded-md text-[11px] capitalize", view === v ? "bg-white/10 text-text" : "text-text-muted")}>{v}</button>
          ))}
        </div>
        <select value={depth} onChange={(e) => { const d = +e.target.value; setDepth(d); setOpen(openTo(c, d)); setShown({}); setFitKey((k) => k + 1); }} aria-label="Levels to open" className="text-[11px] px-3 py-1.5 bg-card border border-border rounded-lg text-text [color-scheme:dark]">
          {[1, 2, 3, 6].map((d) => <option key={d} value={d}>Open {d} level{d === 1 ? "" : "s"}</option>)}
          <option value={99}>Open all levels</option>
        </select>
        <button onClick={() => { setShowUps(!showUps); setFitKey((k) => k + 1); }} aria-pressed={showUps} className={cn("text-[11px] px-3 py-1.5 rounded-lg border", showUps ? "bg-white/10 border-border text-text" : "bg-card border-border text-text-muted")}>
          {showUps ? "Uplines shown" : "Uplines hidden"}
        </button>
        <button onClick={onReload} disabled={reloading} className="ml-auto text-[11px] px-3 py-1.5 rounded-lg border border-border bg-card text-text-muted hover:text-text flex items-center gap-1.5" title={`Loaded ${new Date(generatedAt).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" })}`}>
          <RefreshCw className={cn("w-3 h-3", reloading && "animate-spin")} /> Refresh
        </button>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-2 mb-3">
        {[
          ["Investor", cm.n],
          ["Direct invites", cm.kids.length.toLocaleString()],
          ["Whole team", ct.size.toLocaleString()],
          ["Active in team", ct.active.toLocaleString()],
          ["Team placed", peso(ct.placed)],
          ["Levels deep", String(ct.deep)],
        ].map(([k, v]) => (
          <div key={k} className="bg-card border border-border rounded-xl px-3 py-2 min-w-0">
            <p className="text-[9.5px] uppercase tracking-wider text-text-muted m-0">{k}</p>
            <p className="text-[15px] font-semibold text-text m-0 truncate tabular-nums">{v}</p>
          </div>
        ))}
      </div>

      {/* Upline path */}
      <div className="flex flex-wrap items-center gap-1 bg-card border border-border rounded-xl px-3 py-2 mb-3 text-[11.5px]">
        <span className="text-[10px] font-bold uppercase tracking-wider text-vault mr-1.5">Upline</span>
        {ups.length === 0 ? <span className="text-text-muted">Top of the tree (no inviter)</span> : ups.map((u) => (
          <span key={u} className="flex items-center gap-1">
            <button onClick={() => go(u)} className="px-2 py-0.5 rounded-md bg-white/5 hover:bg-white/10 text-text">{by.get(u)!.n}</button>
            <span className="text-text-subtle">›</span>
          </span>
        ))}
        {ups.length > 0 && null}
        <span className={cn("px-2 py-0.5 rounded-md bg-green/15 text-green font-medium", ups.length === 0 && "ml-1")}>{cm.n}</span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_290px] gap-3">
        {view === "chart" ? (
          <Chart by={by} teamOf={teamOf} center={c} selected={sel} ups={showUps ? ups.slice(-MAX_UPS_IN_CHART) : []} open={open} shown={shown} fitKey={fitKey}
            onSelect={setSelected} onCenter={go} onToggle={toggle} onMore={more} />
        ) : (
          <ListView by={by} teamOf={teamOf} center={c} selected={sel} open={open} onSelect={setSelected} onCenter={go} onToggle={toggle} />
        )}
        <Side by={by} teamOf={teamOf} id={sel} isCenter={sel === c} uplineCount={uplines(sel).length} onCenter={go} />
      </div>
      <p className="text-[10px] text-text-subtle mt-2">
        Click a card for details, double-click to show that member&rsquo;s tree. Drag to move, scroll to zoom. Big branches open {PAGE} at a time. Admins only.
      </p>
    </div>
  );
}

function TreeSearch({ by, onPick }: { by: Map<string, Member>; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [openList, setOpenList] = useState(false);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    const out: Member[] = [];
    for (const m of by.values()) {
      if (m.n.toLowerCase().includes(t) || m.e.toLowerCase().includes(t) || m.p.some((p) => p.toLowerCase().includes(t))) out.push(m);
      if (out.length >= 10) break;
    }
    return out;
  }, [q, by]);
  useEffect(() => {
    const f = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpenList(false); };
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, []);
  const pick = (m: Member) => { setQ(m.n); setOpenList(false); onPick(m.u); };
  return (
    <div ref={box} className="relative flex-1 min-w-[220px] max-w-[440px]">
      <Search className="w-3.5 h-3.5 text-text-subtle absolute left-3 top-1/2 -translate-y-1/2" />
      <input
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpenList(true); setHi(0); }}
        onFocus={() => setOpenList(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          if (e.key === "Enter" && hits[hi]) pick(hits[hi]);
          if (e.key === "Escape") setOpenList(false);
        }}
        placeholder="Search investor: name, email or plan ID"
        aria-label="Search investor"
        className="w-full bg-card border border-border rounded-lg pl-8 pr-3 py-2 text-[12px] text-text placeholder:text-text-subtle outline-none focus:border-gold"
      />
      {openList && q.trim().length >= 2 && (
        <div className="absolute z-30 left-0 right-0 mt-1 bg-card border border-border rounded-lg shadow-2xl max-h-[300px] overflow-auto" role="listbox">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-[11px] text-text-muted m-0">No investor found</p>
          ) : hits.map((m, i) => (
            <button key={m.u} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onClick={() => pick(m)} className={cn("w-full text-left px-3 py-2 flex justify-between gap-3 text-[12px]", i === hi ? "bg-white/10" : "")}>
              <span className="text-text truncate">{m.n}</span>
              <span className="text-text-muted text-[11px] truncate">{m.p[0] ?? m.e}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const avatarBg = (m: Member) => (!m.up ? "bg-[linear-gradient(135deg,#F5C66B,#c98b1e)]" : m.a > 0 ? "bg-[linear-gradient(135deg,#3DD68C,#1a8f5a)]" : "bg-[linear-gradient(135deg,#5b6888,#3b4562)]");

type Box = { kind: "node"; id: string; x: number; y: number; lvl: number; up?: boolean } | { kind: "more"; parent: string; rest: number; x: number; y: number };

function Chart(props: {
  by: Map<string, Member>; teamOf: (id: string) => Team; center: string; selected: string; ups: string[];
  open: Set<string>; shown: Record<string, number>; fitKey: number;
  onSelect: (id: string) => void; onCenter: (id: string) => void; onToggle: (id: string) => void; onMore: (id: string) => void;
}) {
  const { by, teamOf, center, selected, ups, open, shown, fitKey, onSelect, onCenter, onToggle, onMore } = props;
  const vp = useRef<HTMLDivElement>(null);
  const [t, setT] = useState({ x: 0, y: 0, s: 0.9 });
  const drag = useRef<{ x: number; y: number } | null>(null);

  const { boxes, links } = useMemo(() => {
    const boxes: Box[] = [], links: [number, number, number, number][] = [];
    const vis = (id: string) => (open.has(id) ? by.get(id)!.kids.slice(0, shown[id] ?? PAGE) : []);
    const hasMore = (id: string) => open.has(id) && by.get(id)!.kids.length > (shown[id] ?? PAGE);
    const memo = new Map<string, number>();
    const width = (id: string): number => {
      const hit = memo.get(id);
      if (hit !== undefined) return hit;
      const ks = vis(id);
      let w = ks.reduce((s, k) => s + width(k) + GX, -GX);
      if (hasMore(id)) w += (ks.length ? GX : 0) + W;
      w = Math.max(W, w);
      memo.set(id, w);
      return w;
    };
    const place = (id: string, x: number, y: number, lvl: number) => {
      const w = width(id), cx = x + w / 2;
      boxes.push({ kind: "node", id, x: cx - W / 2, y, lvl });
      const ks = vis(id);
      const kidsW = ks.reduce((s, k) => s + width(k) + GX, -GX) + (hasMore(id) ? (ks.length ? GX : 0) + W : 0);
      let kx = cx - kidsW / 2;
      for (const k of ks) {
        const ww = width(k);
        links.push([cx, y + H, kx + ww / 2, y + H + GY]);
        place(k, kx, y + H + GY, lvl + 1);
        kx += ww + GX;
      }
      if (hasMore(id)) {
        const rest = by.get(id)!.kids.length - (shown[id] ?? PAGE);
        boxes.push({ kind: "more", parent: id, rest, x: kx, y: y + H + GY });
        links.push([cx, y + H, kx + W / 2, y + H + GY]);
      }
    };
    const startY = ups.length * (H + GY);
    const tw = width(center);
    place(center, 0, startY, 0);
    ups.forEach((u, i) => {
      const y = i * (H + GY);
      boxes.push({ kind: "node", id: u, x: tw / 2 - W / 2, y, lvl: -(ups.length - i), up: true });
      links.push([tw / 2, y + H, tw / 2, y + H + GY]);
    });
    return { boxes, links };
  }, [by, center, ups, open, shown]);

  const fit = useCallback(() => {
    const el = vp.current;
    if (!el || !boxes.length) return;
    const minX = Math.min(...boxes.map((b) => b.x)), maxX = Math.max(...boxes.map((b) => b.x)) + W;
    const minY = Math.min(...boxes.map((b) => b.y)), maxY = Math.max(...boxes.map((b) => b.y)) + H + 20;
    const s = Math.max(0.2, Math.min(1, (el.clientWidth - 40) / (maxX - minX), (el.clientHeight - 50) / (maxY - minY)));
    setT({ s, x: (el.clientWidth - (maxX - minX) * s) / 2 - minX * s, y: 20 - minY * s });
  }, [boxes]);
  // Re-fit when the admin picks a new member / changes levels (not on every branch toggle).
  const lastFit = useRef(-1);
  useLayoutEffect(() => {
    if (lastFit.current === fitKey) return;
    lastFit.current = fitKey;
    fit();
  }, [fitKey, fit]);

  useEffect(() => {
    const el = vp.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      setT((o) => {
        const s = Math.min(1.6, Math.max(0.2, o.s * (e.deltaY < 0 ? 1.1 : 0.9)));
        return { s, x: mx - (mx - o.x) * (s / o.s), y: my - (my - o.y) * (s / o.s) };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const zoom = (f: number) => setT((o) => {
    const el = vp.current!;
    const mx = el.clientWidth / 2, my = el.clientHeight / 2, s = Math.min(1.6, Math.max(0.2, o.s * f));
    return { s, x: mx - (mx - o.x) * (s / o.s), y: my - (my - o.y) * (s / o.s) };
  });

  return (
    <div
      ref={vp}
      className="relative h-[640px] rounded-2xl border border-border overflow-hidden bg-canvas cursor-grab active:cursor-grabbing select-none touch-none"
      style={{ backgroundImage: "radial-gradient(circle at 1px 1px, rgba(255,255,255,.06) 1px, transparent 0)", backgroundSize: "22px 22px" }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("[data-card]")) return;
        drag.current = { x: e.clientX - t.x, y: e.clientY - t.y };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => { const d = drag.current; if (d) setT((o) => ({ ...o, x: e.clientX - d.x, y: e.clientY - d.y })); }}
      onPointerUp={() => { drag.current = null; }}
    >
      <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${t.x}px,${t.y}px) scale(${t.s})` }}>
        <svg className="absolute left-0 top-0 overflow-visible pointer-events-none" width={1} height={1}>
          {links.map(([x1, y1, x2, y2], i) => {
            const my = (y1 + y2) / 2;
            return <path key={i} d={`M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`} stroke="rgba(120,140,190,.35)" strokeWidth={1.5} fill="none" />;
          })}
        </svg>
        {boxes.map((b) => {
          if (b.kind === "more") {
            return (
              <button key={"more-" + b.parent} data-card onClick={() => onMore(b.parent)} style={{ left: b.x, top: b.y, width: W, height: H }}
                className="absolute rounded-xl border border-dashed border-white/20 bg-white/[.03] text-[11.5px] text-text-muted hover:text-text hover:border-gold">
                Show {Math.min(PAGE, b.rest)} more of {b.rest}
              </button>
            );
          }
          const m = by.get(b.id)!;
          const team = m.kids.length ? teamOf(b.id).size : 0;
          return (
            <div
              key={(b.up ? "up-" : "") + b.id}
              data-card
              role="button"
              tabIndex={0}
              onClick={() => onSelect(b.id)}
              onDoubleClick={() => onCenter(b.id)}
              onKeyDown={(e) => { if (e.key === "Enter") onSelect(b.id); }}
              style={{ left: b.x, top: b.y, width: W }}
              className={cn(
                "absolute rounded-xl bg-card border px-2.5 py-2 cursor-pointer transition",
                b.id === selected ? "border-gold ring-2 ring-gold/25" : !m.up ? "border-[#F5C66B]/60" : "border-border hover:border-white/25",
                b.up && "border-dashed opacity-85",
              )}
            >
              <div className="flex items-center gap-2">
                <span className={cn("w-[26px] h-[26px] rounded-full grid place-items-center text-[10px] font-extrabold text-[#06132a] shrink-0", avatarBg(m))}>{initials(m.n)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-semibold text-text m-0 truncate">{m.n}</p>
                  <p className="text-[10px] text-text-muted m-0">{b.up ? "Upline" : b.lvl === 0 ? "Selected" : `Level ${b.lvl}`}</p>
                </div>
                {m.tl && <span className="text-[9px] font-bold px-1.5 rounded-full bg-[#2DD4BF]/15 text-[#2DD4BF]">TL</span>}
              </div>
              <div className="flex justify-between mt-1.5 text-[11px] text-text-muted tabular-nums">
                <span><i className={cn("inline-block w-[7px] h-[7px] rounded-full mr-1", m.a > 0 ? "bg-green" : "bg-white/25")} /><b className="text-text font-semibold">{m.a > 0 ? peso(m.a) : "—"}</b></span>
                <span>Team <b className="text-text font-semibold">{team.toLocaleString()}</b></span>
              </div>
              {!b.up && m.kids.length > 0 && (
                <button
                  onClick={(e) => { e.stopPropagation(); onToggle(b.id); }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className="absolute left-1/2 -bottom-[11px] -translate-x-1/2 whitespace-nowrap rounded-full border border-white/20 bg-[#1d2a48] hover:bg-[#27396a] px-2 text-[10.5px] font-semibold text-text"
                >
                  {open.has(b.id) ? `− Hide ${m.kids.length}` : `+ ${m.kids.length} invite${m.kids.length === 1 ? "" : "s"}`}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="absolute right-2.5 bottom-2.5 flex flex-col gap-1 z-10">
        <button onClick={() => zoom(1.2)} aria-label="Zoom in" className="w-8 h-8 grid place-items-center rounded-lg bg-card border border-border text-text"><Plus className="w-3.5 h-3.5" /></button>
        <button onClick={() => zoom(1 / 1.2)} aria-label="Zoom out" className="w-8 h-8 grid place-items-center rounded-lg bg-card border border-border text-text"><Minus className="w-3.5 h-3.5" /></button>
        <button onClick={fit} aria-label="Fit to screen" className="w-8 h-8 grid place-items-center rounded-lg bg-card border border-border text-text"><Maximize2 className="w-3.5 h-3.5" /></button>
      </div>
      <div className="absolute left-2.5 bottom-2.5 flex flex-wrap gap-3 text-[10.5px] text-text-muted bg-canvas/85 px-2.5 py-1.5 rounded-lg z-10">
        <span><i className="inline-block w-[7px] h-[7px] rounded-full bg-green mr-1" />Has an active plan</span>
        <span><i className="inline-block w-[7px] h-[7px] rounded-full bg-white/25 mr-1" />No active plan</span>
        <span><i className="inline-block w-[7px] h-[7px] rounded-full bg-[#F5C66B] mr-1" />Top of the tree</span>
      </div>
    </div>
  );
}

function ListView(props: {
  by: Map<string, Member>; teamOf: (id: string) => Team; center: string; selected: string; open: Set<string>;
  onSelect: (id: string) => void; onCenter: (id: string) => void; onToggle: (id: string) => void;
}) {
  const { by, teamOf, center, selected, open, onSelect, onCenter, onToggle } = props;
  const rows: { id: string; lvl: number }[] = [];
  const walk = (id: string, lvl: number) => {
    rows.push({ id, lvl });
    if (open.has(id) && rows.length < 3000) for (const k of by.get(id)!.kids) walk(k, lvl + 1);
  };
  walk(center, 0);
  return (
    <div className="h-[640px] overflow-auto rounded-2xl border border-border bg-canvas py-1.5">
      <div className="grid grid-cols-[minmax(0,1fr)_56px_110px_70px] gap-2 px-3 py-1.5 text-[10px] uppercase tracking-wider text-text-subtle sticky top-0 bg-canvas z-10">
        <span>Member</span><span className="text-right">Level</span><span className="text-right">Placed</span><span className="text-right">Team</span>
      </div>
      {rows.map(({ id, lvl }) => {
        const m = by.get(id)!;
        return (
          <div key={id} onClick={() => onSelect(id)} onDoubleClick={() => onCenter(id)}
            className={cn("grid grid-cols-[minmax(0,1fr)_56px_110px_70px] gap-2 items-center px-3 py-1.5 rounded-md mx-1 text-[12px] cursor-pointer", id === selected ? "bg-green/10" : "hover:bg-white/5")}>
            <span className="flex items-center gap-1.5 min-w-0" style={{ paddingLeft: lvl * 18 }}>
              <button onClick={(e) => { e.stopPropagation(); if (m.kids.length) onToggle(id); }} aria-label={m.kids.length ? (open.has(id) ? "Close branch" : "Open branch") : undefined}
                className={cn("w-4 text-center shrink-0", m.kids.length ? "text-text-muted hover:text-text" : "text-text-subtle cursor-default")}>
                {m.kids.length ? (open.has(id) ? "▾" : "▸") : "·"}
              </button>
              <i className={cn("inline-block w-[7px] h-[7px] rounded-full shrink-0", m.a > 0 ? "bg-green" : "bg-white/25")} />
              <span className="truncate text-text">{m.n}</span>
              {m.tl && <span className="text-[9px] font-bold px-1.5 rounded-full bg-[#2DD4BF]/15 text-[#2DD4BF] shrink-0">TL</span>}
            </span>
            <span className="text-right text-text-muted tabular-nums">{lvl === 0 ? "—" : `L${lvl}`}</span>
            <span className="text-right text-text-muted tabular-nums">{m.a > 0 ? peso(m.a) : "—"}</span>
            <span className="text-right text-text-muted tabular-nums">{m.kids.length ? teamOf(id).size.toLocaleString() : 0}</span>
          </div>
        );
      })}
    </div>
  );
}

function Side({ by, teamOf, id, isCenter, uplineCount, onCenter }: { by: Map<string, Member>; teamOf: (id: string) => Team; id: string; isCenter: boolean; uplineCount: number; onCenter: (id: string) => void }) {
  const m = by.get(id)!, t = teamOf(id);
  const maxL = Math.max(1, ...t.perLevel.filter(Boolean));
  const [dl, setDl] = useState(false);

  async function downloadTeam() {
    setDl(true);
    try {
      const rows: (string | number)[][] = [];
      const walk = (x: string, lvl: number, inviter: string) => {
        const k = by.get(x)!;
        rows.push([lvl, k.n, k.e, inviter, k.j ? fmtDate(k.j) : "", k.a, k.p.join(", "), k.kids.length, k.kids.length ? teamOf(x).size : 0]);
        for (const c of k.kids) walk(c, lvl + 1, k.n);
      };
      for (const c of m.kids) walk(c, 1, m.n);
      const { default: writeExcelFile } = await import("write-excel-file/browser");
      const heads = ["Level", "Name", "Email", "Invited by", "Joined", "Active placed", "Active plans", "Direct invites", "Whole team"];
      const header = heads.map((h) => ({ value: h, fontWeight: "bold" as const, backgroundColor: "#E8F5EE" }));
      const body = rows.map((r) => r.map((v, i) => (i === 5 ? { value: Number(v) || 0, type: Number, format: "#,##0.00" } : typeof v === "number" ? { value: v, type: Number } : { value: String(v), type: String })));
      const blob = await writeExcelFile([header, ...body], { sheet: "Team", columns: [8, 28, 32, 28, 14, 14, 30, 13, 12].map((width) => ({ width })), stickyRowsCount: 1 }).toBlob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `team-${m.n.replace(/[^\w]+/g, "-").toLowerCase()}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } finally {
      setDl(false);
    }
  }

  return (
    <aside className="bg-card border border-border rounded-2xl p-4 xl:h-[640px] overflow-auto">
      <span className={cn("w-11 h-11 rounded-full grid place-items-center text-[14px] font-extrabold text-[#06132a]", avatarBg(m))}>{initials(m.n)}</span>
      <h3 className="text-[15px] font-semibold text-text mt-2 mb-0 flex items-center gap-2 flex-wrap">
        {m.n}
        {m.tl && <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-[#2DD4BF]/15 text-[#2DD4BF]">Team Leader</span>}
        {m.b && <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-red/15 text-red">Banned</span>}
        {m.ad && <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-white/10 text-text-muted">Admin</span>}
      </h3>
      <p className="text-[11px] text-text-muted m-0 break-all">{m.e}</p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 my-3 text-[12px]">
        {([
          ["Joined", fmtDate(m.j)],
          ["Status", m.a > 0 ? "Active plan" : "No active plan"],
          ["Placed now", m.a > 0 ? peso(m.a) : "—"],
          ["Active plans", m.p.length ? m.p.join(", ") : "—"],
          ["Invited by", m.up ? by.get(m.up)!.n : "— (top)"],
          ["Uplines above", String(uplineCount)],
          ["Direct invites", m.kids.length.toLocaleString()],
          ["Whole team", t.size.toLocaleString()],
          ["Active in team", t.active.toLocaleString()],
          ["Team placed", peso(t.placed)],
        ] as const).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted">{k}</dt>
            <dd className={cn("m-0 text-right font-semibold tabular-nums break-words", k === "Status" && (m.a > 0 ? "text-green" : "text-text-muted"))}>{v}</dd>
          </div>
        ))}
      </dl>
      {t.size > 0 && (
        <>
          <p className="text-[10px] font-bold uppercase tracking-wider text-text-muted mt-3 mb-1">Team by level</p>
          <div className="mb-3">
            {t.perLevel.map((n, l) => (n ? (
              <div key={l} className="grid grid-cols-[52px_1fr_40px] gap-2 items-center text-[11px] text-text-muted my-1">
                <span>Level {l}</span>
                <span className="block h-1.5 rounded-full bg-green" style={{ width: `${Math.max(4, (n / maxL) * 100)}%` }} />
                <b className="text-right text-text tabular-nums">{n}</b>
              </div>
            ) : null))}
          </div>
        </>
      )}
      <div className="grid gap-1.5">
        {!isCenter && <button onClick={() => onCenter(id)} className="px-3 py-2 rounded-lg bg-gold text-gold-dark text-[12px] font-semibold">Show this member&rsquo;s tree</button>}
        <Link href={`/admin/member/${id}`} className="px-3 py-2 rounded-lg border border-border bg-white/5 text-text text-[12px] font-semibold text-center hover:bg-white/10">Open member page</Link>
        {t.size > 0 && (
          <button onClick={downloadTeam} disabled={dl} className="px-3 py-2 rounded-lg border border-border bg-white/5 text-text text-[12px] font-semibold flex items-center justify-center gap-1.5 hover:bg-white/10 disabled:opacity-50">
            {dl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Download team (Excel)
          </button>
        )}
      </div>
    </aside>
  );
}
