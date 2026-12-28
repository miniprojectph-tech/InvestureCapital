"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Check, X, Clock, AlertCircle, Loader2, CalendarClock, CalendarCog, Pencil, Search, Trash2, AlertTriangle, Send, ImageIcon, Wallet, MessageCircle, FileSpreadsheet, Undo2 } from "lucide-react";
import { WithdrawalsExcelModal } from "@/components/admin/WithdrawalsExcelModal";
import { PayoutDetails } from "@/components/admin/PayoutDetails";
import { PayoutMessageCard } from "@/components/admin/PayoutMessageCard";
import { TopHeader } from "@/components/TopHeader";
import { AdminTabs, useHashTab } from "@/components/admin/AdminTabs";
import { Card, CardHeader } from "@/components/Card";
import { Modal } from "@/components/Modal";
import { formatPHP, cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { useSettings } from "@/lib/settings";
import { useAdminNames, firstWord } from "@/lib/adminTeam";
import { mergeWithdrawalSchedule, releaseDateFor, describeSchedule, formatReleaseDate, relativeReleaseLabel } from "@/lib/withdrawalSchedule";
import {
  useWithdrawals,
  approveWithdrawal,
  rejectWithdrawal,
  setWithdrawalReleaseDate,
  setWithdrawalReleasedAt,
  setWithdrawalRequestedAt,
  releaseWithdrawals,
  uploadReleaseProof,
  releaseProofUrl,
  releasedAtOf,
  deleteRejectedWithdrawal,
  undoRelease,
  manilaDayStart,
  manilaDateTime,
  toManilaInput,
  type WithdrawalStatus,
  type WithdrawalRequest,
} from "@/lib/withdrawals";

const statusMeta = {
  pending: { label: "Pending", icon: Clock, color: "text-vault", bg: "bg-vault/15" },
  approved: { label: "Approved, to send", icon: Send, color: "text-blue", bg: "bg-blue/15" },
  released: { label: "Released", icon: Check, color: "text-green", bg: "bg-green/15" },
  rejected: { label: "Rejected", icon: X, color: "text-red", bg: "bg-red/15" },
};
const STATUS_TABS: WithdrawalStatus[] = ["pending", "approved", "released", "rejected"];
/** The status tabs plus the "payout sent" message settings. */
type Tab = WithdrawalStatus | "message";
const TAB_IDS: Tab[] = [...STATUS_TABS, "message"];
/** Pending and approved wait for a release day; released and rejected are done. */
const inQueue = (s: WithdrawalStatus) => s === "pending" || s === "approved";
/** Colors for the payout-method split bar, biggest method first. */
const METHOD_COLORS = ["bg-green", "bg-blue", "bg-vault", "bg-pink"];
/** Totals per payout method (GCash, GoTyme, a bank…); past three, the rest become "Other". */
function methodSplit(list: WithdrawalRequest[]): { label: string; total: number }[] {
  const by = new Map<string, { label: string; total: number }>();
  for (const r of list) {
    const raw = (r.payout?.provider || r.destination?.split(/[\s·:]/)[0] || "Other").trim() || "Other";
    const key = raw.toLowerCase().replace(/\s+/g, ""); // "Mari Bank" = "MariBank"
    const cur = by.get(key) ?? { label: raw, total: 0 };
    cur.total += r.amount;
    by.set(key, cur);
  }
  const sorted = [...by.values()].sort((a, b) => b.total - a.total);
  if (sorted.length <= 4) return sorted;
  const rest = sorted.slice(3).reduce((n, m) => n + m.total, 0);
  return [...sorted.slice(0, 3), { label: "Other", total: rest }];
}
const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" });

export default function AdminWithdrawalsPage() {
  const { user } = useAuth();
  const adminNames = useAdminNames();
  const { rows, loading } = useWithdrawals("all");
  const [pageTab, setTab] = useHashTab<Tab>(TAB_IDS, "pending");
  const messageTab = pageTab === "message";
  // the lists below keep working off a status; the message tab shows its own card instead
  const tab: WithdrawalStatus = messageTab ? "released" : pageTab;
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the row whose release / released date is being edited, and the typed value
  // field: the release / released date ("release") or the date the member asked ("requested")
  const [editing, setEditing] = useState<{ id: string; value: string; field?: "release" | "requested" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function saveDate(r: WithdrawalRequest) {
    const { db } = getFirebase();
    if (!db || !user?.isAdmin || !editing) return;
    if (editing.field === "requested") {
      const at = manilaDateTime(editing.value);
      if (at == null) return setError("Pick a date and time first.");
      if (at > Date.now() + 60_000) return setError("A request date can’t be in the future.");
      setBusyId(r.id); setError(null); setNotice(null);
      try {
        await setWithdrawalRequestedAt(db, r, user.uid, at);
        setNotice(`${r.userName}’s request date now reads ${new Date(at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}.${r.status === "pending" ? " Change the release date too if it should move." : ""}`);
        setEditing(null);
      } catch (e) { setError(e instanceof Error ? e.message : "Could not change the date"); }
      finally { setBusyId(null); }
      return;
    }
    const ms = inQueue(r.status) ? manilaDayStart(editing.value) : manilaDateTime(editing.value);
    if (ms == null) return setError("Pick a date first.");
    if (r.status === "released" && ms > Date.now() + 60_000) return setError("A released date can't be in the future.");
    setBusyId(r.id); setError(null); setNotice(null);
    try {
      if (inQueue(r.status)) { await setWithdrawalReleaseDate(db, r, user.uid, ms); setNotice(`${r.userName}'s release date is now ${formatReleaseDate(ms, { withYear: true })}. They've been told.`); }
      else { await setWithdrawalReleasedAt(db, r, user.uid, ms); setNotice(`${r.userName}'s released date now reads ${new Date(ms).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}.`); }
      setEditing(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not change the date"); }
    finally { setBusyId(null); }
  }

  const counts = useMemo(
    () => ({
      pending: rows.filter((r) => r.status === "pending").length,
      approved: rows.filter((r) => r.status === "approved").length,
      released: rows.filter((r) => r.status === "released").length,
      rejected: rows.filter((r) => r.status === "rejected").length,
    }),
    [rows]
  );

  const { settings } = useSettings();
  const schedule = mergeWithdrawalSchedule(settings.withdrawalSchedule);
  const todayStart = (() => { const d = new Date(Date.now() + 8 * 3_600_000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 8 * 3_600_000; })();
  const releaseOf = (r: { createdAt: number; scheduledReleaseAt?: number | null }) => r.scheduledReleaseAt ?? releaseDateFor(r.createdAt, schedule);

  // Search: name, email, payout account name or number, amount
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/[^0-9]/g, "");
  const matches = (r: WithdrawalRequest) => {
    if (!needle) return true;
    const text = [r.userName, r.userEmail, r.payout?.accountName, r.payout?.provider, r.destination].filter(Boolean).join(" ").toLowerCase();
    if (text.includes(needle)) return true;
    if (digits.length >= 3 && (r.payout?.accountNumber ?? "").includes(digits)) return true;
    return digits.length > 0 && digits === needle.replace(/[₱,.\s]/g, "") && String(Math.round(r.amount)).startsWith(digits);
  };
  const found = needle ? rows.filter(matches) : rows;

  // Pending and Approved are split by release day: Overdue, then each upcoming day, then "No release day" (schedule off).
  const manilaDayOf = (ms: number) => { const d = new Date(ms + 8 * 3_600_000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 8 * 3_600_000; };
  const dayKeyOf = (r: WithdrawalRequest): string => {
    const at = releaseOf(r);
    if (at == null) return "none";
    const d = manilaDayOf(at);
    return d < todayStart ? "overdue" : String(d);
  };
  const queueTab = inQueue(tab);
  const pendingAll = rows.filter((r) => r.status === tab && queueTab);
  const pendingShown = found.filter((r) => r.status === tab && queueTab);
  const dayKeys = Array.from(new Set(pendingAll.map(dayKeyOf))).sort((a, b) => {
    const rank = (k: string) => (k === "overdue" ? -Infinity : k === "none" ? Infinity : Number(k));
    return rank(a) - rank(b);
  });
  const shownTotal = pendingShown.reduce((n, r) => n + r.amount, 0);
  const split = methodSplit(pendingShown);
  const dayStats = (k: string) => {
    const list = pendingShown.filter((r) => dayKeyOf(r) === k);
    return { count: list.length, total: list.reduce((sum, r) => sum + r.amount, 0) };
  };
  const [daySel, setDaySel] = useState<string | null>(null);
  const defaultDay = dayKeys.includes("overdue") ? "overdue" : dayKeys.includes(String(todayStart)) ? String(todayStart) : dayKeys[0] ?? null;
  let activeDay = daySel && dayKeys.includes(daySel) ? daySel : defaultDay;
  // searching: open the first day that holds a match
  if (needle && activeDay && dayStats(activeDay).count === 0) activeDay = dayKeys.find((k) => dayStats(k).count > 0) ?? activeDay;
  const dayLabel = (k: string) => (k === "overdue" ? "Overdue" : k === "none" ? "No release day" : `${Number(k) === todayStart ? "Today · " : ""}${formatReleaseDate(Number(k))}`);
  // Excel download (Pending / Approved): the release day as text for each row
  const [excelOpen, setExcelOpen] = useState(false);
  const releaseLabelOf = (r: WithdrawalRequest) => {
    const k = dayKeyOf(r);
    return k === "overdue" ? `Overdue (${formatReleaseDate(releaseOf(r) ?? r.createdAt)})` : k === "none" ? "No release day" : formatReleaseDate(Number(k));
  };
  const isFutureDay = (r: WithdrawalRequest) => { const k = dayKeyOf(r); return k !== "overdue" && k !== "none" && Number(k) > todayStart; };

  const filtered = (queueTab ? pendingShown.filter((r) => dayKeyOf(r) === activeDay) : found.filter((r) => r.status === tab))
    .sort((a, b) => (queueTab ? (releaseOf(a) ?? a.createdAt) - (releaseOf(b) ?? b.createdAt) || a.createdAt - b.createdAt : tab === "released" ? (releasedAtOf(b) ?? 0) - (releasedAtOf(a) ?? 0) : 0));
  const dueNow = rows.filter((r) => inQueue(r.status) && (releaseOf(r) ?? 0) <= todayStart);
  const dueTotal = dueNow.reduce((s, r) => s + r.amount, 0);
  const dueToSend = dueNow.filter((r) => r.status === "approved").length;

  // Approved, to send: tick the ones you have sent, then mark them released together.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const pickedRows = rows.filter((r) => r.status === "approved" && picked.has(r.id));
  const pickedTotal = pickedRows.reduce((s, r) => s + r.amount, 0);
  const togglePick = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShownPicked = tab === "approved" && filtered.length > 0 && filtered.every((r) => picked.has(r.id));
  const pickShown = () => setPicked((p) => { const n = new Set(p); for (const r of filtered) { if (allShownPicked) n.delete(r.id); else n.add(r.id); } return n; });
  const [releasing, setReleasing] = useState<WithdrawalRequest[] | null>(null);

  async function openProof(path: string) {
    try { window.open(await releaseProofUrl(path), "_blank", "noopener"); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not open the screenshot"); }
  }

  async function approve(id: string) {
    const { db } = getFirebase();
    if (!db || !user?.isAdmin) return;
    setBusyId(id);
    setError(null);
    try {
      await approveWithdrawal(db, id, user.uid);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approve failed");
    } finally {
      setBusyId(null);
    }
  }

  // Rejected withdrawals: delete (with the member's notices about it), after a confirm
  const [confirmDel, setConfirmDel] = useState<WithdrawalRequest | null>(null);
  const [undoing, setUndoing] = useState<WithdrawalRequest | null>(null);
  async function removeRejected() {
    if (!confirmDel) return;
    const r = confirmDel;
    setBusyId(r.id); setError(null); setNotice(null);
    try {
      await deleteRejectedWithdrawal(r.id);
      setNotice(`${r.userName}’s rejected ${formatPHP(r.amount)} withdrawal is deleted. It no longer shows for them either.`);
      setConfirmDel(null);
    } catch (e) { setError(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not delete it"); }
    finally { setBusyId(null); }
  }

  async function reject(id: string) {
    const { db } = getFirebase();
    if (!db || !user?.isAdmin) return;
    const note = prompt("Reason for rejection (optional). The amount goes back to their wallet:") ?? undefined;
    if (note === undefined && !confirm("Reject this withdrawal and return the money to their wallet?")) return;
    setBusyId(id);
    setError(null);
    try {
      await rejectWithdrawal(db, id, user.uid, note);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reject failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <TopHeader
        title="Withdrawal queue"
        subtitle={`${counts.pending} pending · ${counts.approved} to send · ${counts.released} released · ${counts.rejected} rejected · live from Firestore`}
      />

      {error && (
        <div className="mb-3 flex items-start gap-2 px-3 py-2 bg-red/10 border border-red/30 rounded-lg text-[11px] text-red">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="mb-3 flex items-start gap-2 px-3 py-2 bg-green/10 border border-green/30 rounded-lg text-[11px] text-green">
          <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      <AdminTabs
        tabs={[
          ...STATUS_TABS.map((k) => ({ id: k as Tab, label: statusMeta[k].label, icon: statusMeta[k].icon, count: counts[k], attention: (k === "pending" && counts.pending > 0) || (k === "approved" && dueToSend > 0) })),
          { id: "message" as Tab, label: "Message", icon: MessageCircle },
        ]}
        value={pageTab}
        onChange={setTab}
        right={
          dueNow.length === 0 ? (
            <span className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-[10px] text-text-muted">
              <CalendarClock className="w-3.5 h-3.5 text-gold shrink-0" />
              <span>Nothing due today</span>
              <span className="text-text-dim hidden sm:inline">·</span>
              <span className="hidden sm:inline">{describeSchedule(schedule)}</span>
              <Link href="/admin/settings#withdrawal-schedule" className="text-gold hover:underline">Edit</Link>
            </span>
          ) : undefined
        }
      />

      {/* What is due today (only when something is; otherwise a small pill beside the tabs) */}
      {messageTab && user && <PayoutMessageCard uid={user.uid} />}

      {!messageTab && dueNow.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-3 px-3 py-2.5 rounded-lg border bg-gold/[0.06] border-gold/30">
        <CalendarClock className={cn("w-4 h-4 shrink-0", dueNow.length ? "text-gold" : "text-text-subtle")} />
        <div className="flex-1 min-w-[200px]">
          <p className="text-[12px] m-0 text-text">
            {dueNow.length
              ? <><span className="font-medium text-gold">{dueNow.length} withdrawal{dueNow.length === 1 ? "" : "s"} due for release today</span> · {formatPHP(dueTotal)}{dueNow.length > dueToSend ? ` · ${dueNow.length - dueToSend} still to approve` : ""}</>
              : "Nothing due for release today."}
          </p>
          <p className="text-[10px] text-text-subtle m-0 mt-0.5">{describeSchedule(schedule)}</p>
        </div>
        <Link href="/admin/settings#withdrawal-schedule" className="text-[10px] text-gold hover:underline shrink-0">Edit schedule</Link>
      </div>}

      {!messageTab && <Card>
        {queueTab ? (
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 -mx-4 -mt-1 px-4 pb-3 mb-3 border-b border-border">
            <div className="flex flex-wrap items-center gap-3.5">
              <div>
                <p className="text-[12px] font-medium text-text m-0">{statusMeta[tab].label} withdrawals</p>
                <p className="text-[10px] text-text-subtle m-0 mt-0.5">
                  {needle ? `${pendingShown.length} of ${pendingAll.length} shown` : `${pendingAll.length} request${pendingAll.length === 1 ? "" : "s"} ${tab === "approved" ? "approved, not sent yet" : "waiting for review"}`}
                </p>
              </div>
              <div className={cn("flex items-center gap-2.5 rounded-xl border px-3.5 py-1.5", tab === "approved" ? "bg-blue/10 border-blue/30" : "bg-gold/10 border-gold/30")}>
                <Wallet className={cn("w-4 h-4 shrink-0", tab === "approved" ? "text-blue" : "text-gold")} />
                <div>
                  <p className={cn("text-[9px] uppercase tracking-wider m-0", tab === "approved" ? "text-blue/80" : "text-gold/80")}>{needle ? "Total shown" : tab === "approved" ? "Total to send" : "Total to pay out"}</p>
                  <p className={cn("text-[16px] font-mono font-semibold tabular-nums leading-tight m-0", tab === "approved" ? "text-blue" : "text-gold")}>{formatPHP(shownTotal)}</p>
                </div>
              </div>
            </div>
            {split.length > 0 && shownTotal > 0 && (
              <div className="flex flex-col gap-1.5 flex-1 min-w-[220px] max-w-sm">
                <div className="flex h-1.5 rounded-full overflow-hidden bg-card-elev" aria-hidden="true">
                  {split.map((m, k) => <span key={m.label} className={METHOD_COLORS[k]} style={{ width: `${(m.total / shownTotal) * 100}%` }} />)}
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                  {split.map((m, k) => (
                    <span key={m.label} className="flex items-center gap-1.5 text-[10px] text-text-muted">
                      <span className={cn("w-2 h-2 rounded-sm", METHOD_COLORS[k])} />
                      {m.label} <span className="font-mono tabular-nums text-text">{formatPHP(m.total)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <CardHeader title={`${statusMeta[tab].label} withdrawals`} />
        )}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-subtle" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, email, GCash / account number, amount…"
              className="w-full bg-canvas border border-border rounded-lg pl-8 pr-3 py-2 text-[12px] text-text outline-none focus:border-gold/40"
              aria-label="Search withdrawals"
            />
          </div>
          {needle && (
            <p className="text-[11px] text-text-muted m-0">
              {filtered.length} in {statusMeta[tab].label.toLowerCase()}
              {STATUS_TABS.filter((k) => k !== tab && found.some((r) => r.status === k)).map((k) => (
                <button key={k} type="button" onClick={() => setTab(k)} className="ml-2 text-gold hover:underline">
                  {found.filter((r) => r.status === k).length} in {statusMeta[k].label.toLowerCase()}
                </button>
              ))}
              <button type="button" onClick={() => setQ("")} className="ml-2 text-text-subtle hover:text-text">Clear</button>
            </p>
          )}
          {queueTab && dayKeys.length > 0 && (
              <div className="flex gap-2 overflow-x-auto max-w-full [scrollbar-width:thin]" role="tablist" aria-label="Release day">
                {dayKeys.map((k) => {
                  const st = dayStats(k);
                  const on = k === activeDay;
                  const late = k === "overdue";
                  return (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      onClick={() => setDaySel(k)}
                      className={cn(
                        "shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-lg border text-left transition",
                        on ? (late ? "bg-red/10 border-red/50" : "bg-gold/10 border-gold/50") : late ? "border-red/30 hover:bg-red/5" : "border-border hover:bg-card-elev",
                        needle && st.count === 0 && "opacity-40",
                      )}
                    >
                      <span className={cn("text-[12px] flex items-center gap-1", on ? (late ? "text-red" : "text-gold") : late ? "text-red/80" : "text-text")}>
                        {late && <AlertTriangle className="w-3 h-3" />}
                        {dayLabel(k)} · {st.count}
                      </span>
                      <span className={cn("text-[11px] font-mono tabular-nums", on ? (late ? "text-red" : "text-gold") : "text-text-subtle")}>{st.count ? formatPHP(st.total) : "—"}</span>
                    </button>
                  );
                })}
              </div>
          )}
          {queueTab && counts[tab] > 0 && (
            <span className={cn("ml-auto text-[10px] flex items-center gap-1", tab === "approved" ? "text-blue" : "text-vault")}>
              {tab === "approved" ? <><Send className="w-3 h-3" /> Send, then mark released</> : <><AlertCircle className="w-3 h-3" /> Action needed</>}
            </span>
          )}
          {queueTab && pendingShown.length > 0 && (
            <button type="button" onClick={() => setExcelOpen(true)} className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-strong text-[11px] text-text hover:bg-card-elev shrink-0", counts[tab] > 0 ? "" : "ml-auto")}>
              <FileSpreadsheet className="w-3.5 h-3.5 text-green" /> Download Excel
            </button>
          )}
        </div>

        {queueTab && dayKeys.length > 0 && (
          <>
            {activeDay && (
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
                <p className={cn("text-[13px] font-medium m-0", activeDay === "overdue" ? "text-red" : "text-text")}>
                  {activeDay === "overdue" ? (tab === "approved" ? "Approved, past their release day, not sent yet" : "Past their release day, not yet approved") : activeDay === "none" ? "No release day set" : `Release ${Number(activeDay) === todayStart ? "today · " : "on "}${formatReleaseDate(Number(activeDay), { withYear: true })}`}
                </p>
                <p className="text-[11px] text-text-muted m-0">{dayStats(activeDay).count} request{dayStats(activeDay).count === 1 ? "" : "s"} · {formatPHP(dayStats(activeDay).total)} {tab === "approved" ? "to send" : "to review"}</p>
              </div>
            )}
            {tab === "approved" && filtered.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1 px-3 py-2 rounded-lg bg-canvas border border-border">
                <button type="button" onClick={pickShown} className="text-[11px] text-text-muted hover:text-text flex items-center gap-1.5">
                  <span className={cn("w-3.5 h-3.5 rounded border-2 flex items-center justify-center", allShownPicked ? "border-green bg-green" : "border-border-strong")}>{allShownPicked && <Check className="w-2.5 h-2.5 text-canvas" />}</span>
                  {allShownPicked ? "Untick all on this day" : "Tick all on this day"}
                </button>
                <span className="text-[11px] text-text-muted">{pickedRows.length} ticked · {formatPHP(pickedTotal)}</span>
                <button type="button" disabled={pickedRows.length === 0} onClick={() => { setError(null); setReleasing(pickedRows); }} className="text-[11px] px-3 py-1.5 rounded-md bg-green/15 text-green font-medium flex items-center gap-1.5 hover:bg-green/25 disabled:opacity-50">
                  <Check className="w-3 h-3" /> Mark {pickedRows.length || ""} released
                </button>
              </div>
            )}
          </>
        )}

        {loading && (
          <div className="py-8 flex justify-center">
            <Loader2 className="w-5 h-5 text-vault animate-spin" />
          </div>
        )}

        {!loading && filtered.length === 0 && (
          <p className="text-[11px] text-text-subtle text-center py-8 m-0">
            {needle ? "No withdrawal in this tab matches your search." : tab === "pending" ? "Nothing pending." : "Nothing in this tab."}
          </p>
        )}

        {filtered.map((r, i) => {
          const isBusy = busyId === r.id;
          const releaseAt = inQueue(r.status) ? releaseOf(r) : null;
          const due = releaseAt != null && releaseAt <= todayStart;
          const lateToSend = r.status === "approved" && releaseAt != null && releaseAt < todayStart;
          const sentAt = r.status === "released" ? releasedAtOf(r) : undefined;
          const earlyDue = sentAt != null && r.scheduledReleaseAt != null && r.scheduledReleaseAt > sentAt + 3_600_000 ? r.scheduledReleaseAt : null;
          const initials =
            (r.userName?.[0] ?? "?").toUpperCase() +
            (r.userName?.split(" ")?.[1]?.[0] ?? "").toUpperCase();
          return (
            <div
              key={r.id}
              className={cn(
                "flex flex-wrap items-center gap-3 py-3",
                i < filtered.length - 1 && "border-b border-border",
                lateToSend && "bg-[#F5A524]/[0.06] -mx-2 px-2 rounded-lg",
              )}
            >
              {r.status === "approved" && (
                <button type="button" onClick={() => togglePick(r.id)} aria-pressed={picked.has(r.id)} aria-label={`Tick ${r.userName}’s withdrawal`} className={cn("w-4 h-4 rounded border-2 shrink-0 flex items-center justify-center", picked.has(r.id) ? "border-green bg-green" : "border-border-strong")}>
                  {picked.has(r.id) && <Check className="w-3 h-3 text-canvas" />}
                </button>
              )}
              <div className="w-9 h-9 rounded-full bg-card-elev text-[10px] font-medium flex items-center justify-center shrink-0">
                {initials}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[12px] m-0">{r.userName}</p>
                <p className="text-[10px] text-text-subtle mt-0.5 m-0 truncate">
                  {r.userEmail}
                  {r.note && <span className="text-vault-muted ml-1">· {r.note}</span>}
                </p>
                <PayoutDetails r={r} />
              </div>
              <div className="text-right shrink-0">
                <p className="text-[13px] font-medium font-mono m-0">{formatPHP(r.amount)}</p>
                <p className="text-[9px] text-text-subtle m-0 mt-0.5 flex items-center justify-end gap-1">
                  Asked {formatReleaseDate(r.createdAt)} · {new Date(r.createdAt).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" })}
                  {r.status !== "rejected" && (
                    <button
                      onClick={() => { setError(null); setEditing(editing?.id === r.id && editing.field === "requested" ? null : { id: r.id, field: "requested", value: toManilaInput(r.createdAt, true) }); }}
                      disabled={isBusy}
                      className={cn("p-0.5 rounded transition", editing?.id === r.id && editing.field === "requested" ? "text-gold" : "text-text-subtle hover:text-gold")}
                      aria-label={`Edit ${r.userName}’s request date`}
                      title="Edit request date"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>
                  )}
                </p>
                {releaseAt != null && (
                  <p className={cn("text-[9px] m-0 mt-0.5 font-medium", lateToSend ? "text-[#F5A524]" : due ? "text-gold" : "text-text-muted")}>
                    {lateToSend ? "Overdue · was due" : due ? "Due" : "Releases"} {formatReleaseDate(releaseAt)} · {relativeReleaseLabel(releaseAt)}
                  </p>
                )}
                {r.status === "approved" && r.approvedAt && (
                  <p className="text-[9px] m-0 mt-0.5 text-blue">Approved {formatReleaseDate(r.approvedAt)} · {fmtTime(r.approvedAt)}{r.approvedBy && adminNames.get(r.approvedBy) ? ` · by ${firstWord(adminNames.get(r.approvedBy))}` : ""}</p>
                )}
                {earlyDue != null && (
                  <p className="text-[9px] m-0 mt-0.5 font-medium text-[#F5A524]">Released early · was due {formatReleaseDate(earlyDue)}</p>
                )}
                {sentAt != null && (
                  <p className="text-[9px] m-0 mt-0.5 font-medium text-green">
                    Released {formatReleaseDate(sentAt)} · {fmtTime(sentAt)}{r.releasedBy && adminNames.get(r.releasedBy) ? ` · by ${firstWord(adminNames.get(r.releasedBy))}` : ""}{r.releaseRef ? ` · Ref ${r.releaseRef}` : ""}
                  </p>
                )}
                {r.releaseProofPath && (
                  <button type="button" onClick={() => openProof(r.releaseProofPath!)} className="text-[9px] mt-0.5 text-gold hover:underline inline-flex items-center gap-1"><ImageIcon className="w-2.5 h-2.5" /> Transfer screenshot</button>
                )}
              </div>
              {tab === "pending" ? (
                <div className="flex gap-1.5 ml-auto sm:ml-0">
                  <button
                    onClick={() => approve(r.id)}
                    disabled={isBusy}
                    className="text-[11px] px-3 py-1.5 bg-green/15 text-green rounded-md flex items-center gap-1.5 hover:bg-green/25 transition disabled:opacity-60"
                  >
                    {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                    Approve{releaseAt != null ? ` · release ${formatReleaseDate(releaseAt).split(",")[0]}` : ""}
                  </button>
                  <button
                    onClick={() => reject(r.id)}
                    disabled={isBusy}
                    className="text-[11px] px-3 py-1.5 bg-card-elev border border-border-strong text-text-muted rounded-md hover:text-red hover:border-red/30 transition flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <X className="w-3 h-3" /> Reject
                  </button>
                  <button
                    onClick={() => { setError(null); setEditing(editing?.id === r.id && editing.field !== "requested" ? null : { id: r.id, field: "release", value: releaseAt != null ? toManilaInput(releaseAt) : toManilaInput(Date.now()) }); }}
                    disabled={isBusy}
                    className={cn("text-[11px] px-3 py-1.5 rounded-md border transition flex items-center gap-1.5 disabled:opacity-60", editing?.id === r.id && editing.field !== "requested" ? "bg-gold/15 border-gold/40 text-gold" : "bg-card-elev border-gold/30 text-gold hover:bg-gold/10")}
                  >
                    <CalendarCog className="w-3 h-3" /> Change date
                  </button>
                </div>
              ) : tab === "approved" ? (
                <div className="flex gap-1.5 ml-auto sm:ml-0 flex-wrap">
                  <button onClick={() => { setError(null); setReleasing([r]); }} disabled={isBusy} className="text-[11px] px-3 py-1.5 bg-green/15 text-green rounded-md flex items-center gap-1.5 hover:bg-green/25 transition disabled:opacity-60">
                    {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} Mark released
                  </button>
                  <button onClick={() => reject(r.id)} disabled={isBusy} className="text-[11px] px-3 py-1.5 bg-card-elev border border-border-strong text-text-muted rounded-md hover:text-red hover:border-red/30 transition flex items-center gap-1.5 disabled:opacity-60">
                    <X className="w-3 h-3" /> Reject
                  </button>
                  <button
                    onClick={() => { setError(null); setEditing(editing?.id === r.id && editing.field !== "requested" ? null : { id: r.id, field: "release", value: releaseAt != null ? toManilaInput(releaseAt) : toManilaInput(Date.now()) }); }}
                    disabled={isBusy}
                    className={cn("text-[11px] px-3 py-1.5 rounded-md border transition flex items-center gap-1.5 disabled:opacity-60", editing?.id === r.id && editing.field !== "requested" ? "bg-gold/15 border-gold/40 text-gold" : "bg-card-elev border-gold/30 text-gold hover:bg-gold/10")}
                  >
                    <CalendarCog className="w-3 h-3" /> Change date
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 ml-auto sm:ml-0">
                  <span
                    className={cn(
                      "text-[10px] px-2 py-0.5 rounded-md font-medium",
                      statusMeta[r.status].bg,
                      statusMeta[r.status].color
                    )}
                  >
                    {statusMeta[r.status].label}
                  </span>
                  {r.status === "released" && (sentAt ?? 0) > todayStart - 6 * 86_400_000 && (
                    <button
                      onClick={() => { setError(null); setNotice(null); setUndoing(r); }}
                      disabled={isBusy}
                      title="The money was not sent: move it back to pending or approved"
                      className={cn("text-[10px] px-2 py-1 rounded-md border transition flex items-center gap-1 disabled:opacity-60", earlyDue != null ? "border-[#F5A524]/45 text-[#F5A524] hover:bg-[#F5A524]/10" : "bg-card-elev border-border-strong text-text-muted hover:text-text")}
                    >
                      <Undo2 className="w-3 h-3" /> Undo release
                    </button>
                  )}
                  {r.status === "released" && (
                    <button
                      onClick={() => { setError(null); setEditing(editing?.id === r.id && editing.field !== "requested" ? null : { id: r.id, field: "release", value: toManilaInput(releasedAtOf(r) ?? Date.now(), true) }); }}
                      disabled={isBusy}
                      className={cn("text-[10px] px-2 py-1 rounded-md border transition flex items-center gap-1 disabled:opacity-60", editing?.id === r.id && editing.field !== "requested" ? "bg-gold/15 border-gold/40 text-gold" : "bg-card-elev border-border-strong text-text-muted hover:text-text")}
                    >
                      <CalendarCog className="w-3 h-3" /> Edit date
                    </button>
                  )}
                  {r.status === "rejected" && (
                    <button
                      onClick={() => { setError(null); setConfirmDel(r); }}
                      disabled={isBusy}
                      className="text-[10px] px-2 py-1 rounded-md border bg-card-elev border-border-strong text-text-muted hover:text-red hover:border-red/30 transition flex items-center gap-1 disabled:opacity-60"
                      aria-label={`Delete ${r.userName}’s rejected withdrawal`}
                    >
                      {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />} Delete
                    </button>
                  )}
                </div>
              )}
              {editing?.id === r.id && editing.field === "requested" && (
                <div className="basis-full flex flex-wrap items-center gap-2 bg-canvas border border-gold/30 rounded-lg px-3 py-2">
                  <span className="text-[11px] text-text-muted">Asked on</span>
                  <input
                    type="datetime-local"
                    value={editing.value}
                    onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                    className="bg-card border border-border rounded-md px-2 py-1 text-[12px] text-text font-mono outline-none focus:border-gold/40"
                  />
                  {(() => { const ms = manilaDateTime(editing.value); return ms != null ? <span className="text-[11px] text-text-subtle">{formatReleaseDate(ms, { withYear: true })}</span> : null; })()}
                  <button onClick={() => saveDate(r)} disabled={isBusy} className="text-[11px] px-3 py-1 rounded-md bg-gold text-gold-dark font-medium disabled:opacity-60 flex items-center gap-1">{isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : null} Save</button>
                  <button onClick={() => setEditing(null)} className="text-[11px] text-text-muted hover:text-text">Cancel</button>
                  <span className="basis-full text-[9px] text-text-subtle">
                    Manila time. Changes the request date the member sees; no notification.{r.createdAtOriginal != null ? ` Originally asked ${new Date(r.createdAtOriginal).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}.` : ""}
                  </span>
                </div>
              )}
              {editing?.id === r.id && editing.field !== "requested" && (
                <div className="basis-full flex flex-wrap items-center gap-2 bg-canvas border border-gold/30 rounded-lg px-3 py-2">
                  <span className="text-[11px] text-text-muted">{inQueue(r.status) ? "New release date" : "Released on"}</span>
                  <input
                    type={inQueue(r.status) ? "date" : "datetime-local"}
                    value={editing.value}
                    onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                    className="bg-card border border-border rounded-md px-2 py-1 text-[12px] text-text font-mono outline-none focus:border-gold/40"
                  />
                  {(() => { const ms = inQueue(r.status) ? manilaDayStart(editing.value) : manilaDateTime(editing.value); return ms != null ? <span className="text-[11px] text-text-subtle">{formatReleaseDate(ms, { withYear: true })}{inQueue(r.status) ? ` · ${relativeReleaseLabel(ms)}` : ""}</span> : null; })()}
                  <button onClick={() => saveDate(r)} disabled={isBusy} className="text-[11px] px-3 py-1 rounded-md bg-gold text-gold-dark font-medium disabled:opacity-60 flex items-center gap-1">{isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : null} Save</button>
                  <button onClick={() => setEditing(null)} className="text-[11px] text-text-muted hover:text-text">Cancel</button>
                  <span className="basis-full text-[9px] text-text-subtle">{inQueue(r.status) ? "Manila time. The member gets a notification with the new date." : "Manila time. Changes the “Released …” date the member sees; no notification."}</span>
                </div>
              )}
            </div>
          );
        })}
      </Card>}

      <ReleaseModal
        items={releasing}
        isFuture={isFutureDay}
        releaseOf={releaseOf}
        onClose={() => setReleasing(null)}
        onDone={(text, ids) => { setReleasing(null); setNotice(text); setPicked((p) => { const n = new Set(p); ids.forEach((id) => n.delete(id)); return n; }); }}
      />

      {queueTab && (
        <WithdrawalsExcelModal
          open={excelOpen}
          onClose={() => setExcelOpen(false)}
          tabLabel={tab === "approved" ? "Approved" : "Pending"}
          dayTitle={activeDay ? dayLabel(activeDay) : null}
          dayRows={pendingShown.filter((r) => dayKeyOf(r) === activeDay)}
          allRows={pendingShown}
          searching={!!needle}
          releaseAt={releaseOf}
          releaseLabel={releaseLabelOf}
        />
      )}
      <UndoReleaseModal w={undoing} dueAt={undoing ? undoing.scheduledReleaseAt ?? releaseOf(undoing) : null} onClose={() => setUndoing(null)} onDone={(text) => { setUndoing(null); setNotice(text); }} />
      <Modal open={!!confirmDel} onClose={() => !busyId && setConfirmDel(null)} title="Delete this rejected withdrawal?">
        {confirmDel && (
          <div className="flex flex-col gap-3">
            <p className="text-[12px] m-0">{confirmDel.userName} · {formatPHP(confirmDel.amount)} · asked {formatReleaseDate(confirmDel.createdAt, { withYear: true })}</p>
            <p className="text-[11px] text-text-muted m-0 leading-relaxed">It disappears from this list and from {confirmDel.userName?.split(" ")[0] ?? "the member"}’s withdrawal history, together with the notifications about it. Their wallet is not touched; it was refunded when the request was rejected. A copy is kept in the admin audit. This can’t be undone.</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setConfirmDel(null)} disabled={!!busyId} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted">Keep it</button>
              <button type="button" onClick={removeRejected} disabled={!!busyId} className="flex-1 py-2.5 rounded-lg bg-red text-white text-[12px] font-medium disabled:opacity-60 flex items-center justify-center gap-1.5">{busyId ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Delete</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/**
 * Mark released: you have sent the money. One row per withdrawal with an
 * optional transfer reference (the member sees it) and an optional screenshot
 * (admins only). Requests due on a later day are pointed out first.
 */
function ReleaseModal({ items, isFuture, releaseOf, onClose, onDone }: {
  items: WithdrawalRequest[] | null;
  isFuture: (r: WithdrawalRequest) => boolean;
  releaseOf: (r: WithdrawalRequest) => number | null | undefined;
  onClose: () => void;
  onDone: (text: string, ids: string[]) => void;
}) {
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = items ?? [];
  const total = list.reduce((s, r) => s + r.amount, 0);
  const early = list.filter(isFuture);

  async function submit() {
    setBusy(true); setError(null);
    try {
      const payload: { id: string; ref?: string; proofPath?: string }[] = [];
      for (const r of list) {
        const f = files[r.id];
        const proofPath = f ? await uploadReleaseProof(r.id, f) : undefined;
        const ref = refs[r.id]?.trim();
        payload.push({ id: r.id, ...(ref ? { ref } : {}), ...(proofPath ? { proofPath } : {}) });
      }
      const res = await releaseWithdrawals(payload);
      const name = (id: string) => list.find((r) => r.id === id)?.userName ?? "a member";
      const skipped = res.skipped.map((x) => `${name(x.id)} (${x.reason})`).join(", ");
      onDone(`${res.released.length} withdrawal${res.released.length === 1 ? "" : "s"} marked released. ${res.released.length === 1 ? "The member was" : "Each member was"} told${res.skipped.length ? `. Not released: ${skipped}` : ""}.`, res.released);
      setRefs({}); setFiles({});
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not mark them released.");
    } finally { setBusy(false); }
  }

  return (
    <Modal open={list.length > 0} onClose={() => !busy && onClose()} title={list.length === 1 ? "Mark released" : `Mark ${list.length} released`} maxWidth="max-w-lg">
      <div className="flex flex-col gap-3">
        <p className="text-[12px] m-0">Only do this once the money has been sent. {list.length === 1 ? "The member is" : "Each member is"} told it was released{list.length > 1 ? ` · ${formatPHP(total)} in all` : ""}.</p>
        {early.length > 0 && (
          <p className="text-[11px] m-0 flex items-start gap-1.5 text-[#F5A524]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            {early.length === list.length && list.length === 1 ? "This one is" : `${early.length} of these are`} due on a later day ({[...new Set(early.map((r) => formatReleaseDate(releaseOf(r) ?? r.createdAt)))].join(", ")}). Releasing now sends {early.length === 1 ? "it" : "them"} early.
          </p>
        )}
        <div className="flex flex-col gap-1.5 max-h-[50vh] overflow-y-auto">
          {list.map((r) => (
            <div key={r.id} className="bg-canvas border border-border rounded-lg px-3 py-2 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate">{r.userName} <span className="text-text-subtle text-[10px]">· {r.payout?.provider ?? r.destination}</span></span>
                <span className="font-mono shrink-0">{formatPHP(r.amount)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input value={refs[r.id] ?? ""} maxLength={60} onChange={(e) => setRefs({ ...refs, [r.id]: e.target.value })} placeholder="Reference no. (optional)" aria-label={`Reference number for ${r.userName}`} className="flex-1 min-w-[150px] bg-card border border-border rounded-md px-2 py-1.5 text-[11px] font-mono text-text outline-none focus:border-green/50" />
                <label className="text-[10px] text-text-muted hover:text-text cursor-pointer inline-flex items-center gap-1 shrink-0">
                  <ImageIcon className="w-3 h-3" /> {files[r.id] ? files[r.id]!.name.slice(0, 18) : "Screenshot (optional)"}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => setFiles({ ...files, [r.id]: e.target.files?.[0] ?? null })} />
                </label>
              </div>
            </div>
          ))}
        </div>
        <p className="text-[10px] text-text-subtle m-0">The member sees the reference number. Screenshots are for admins only.</p>
        {error && <p className="text-[11px] text-red m-0">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted">Not yet</button>
          <button type="button" onClick={submit} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-green/20 text-green text-[12px] font-medium disabled:opacity-60 flex items-center justify-center gap-1.5">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Mark {list.length === 1 ? "" : `${list.length} `}released
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Undo a release made by mistake (the money was not sent). */
function UndoReleaseModal({ w, dueAt, onClose, onDone }: { w: WithdrawalRequest | null; dueAt: number | null; onClose: () => void; onDone: (text: string) => void }) {
  return (
    <Modal open={!!w} onClose={onClose} title={w ? `Undo release: ${w.userName ?? "member"} · ${formatPHP(w.amount)}?` : "Undo release"} maxWidth="max-w-md">
      {w && <UndoReleaseForm key={w.id} w={w} dueAt={dueAt} onClose={onClose} onDone={onDone} />}
    </Modal>
  );
}

function UndoReleaseForm({ w, dueAt, onClose, onDone }: { w: WithdrawalRequest; dueAt: number | null; onClose: () => void; onDone: (text: string) => void }) {
  const [to, setTo] = useState<"pending" | "approved">("pending");
  const [removeNotice, setRemoveNotice] = useState(true);
  const [removeChat, setRemoveChat] = useState(true);
  const [notifyMember, setNotifyMember] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = w.userName?.split(" ")[0] || "the member";
  const due = dueAt != null ? formatReleaseDate(dueAt) : null;

  async function submit() {
    setBusy(true); setError(null);
    try {
      const r = await undoRelease({ id: w.id, to, removeNotice, removeChat, notifyMember, reason });
      onDone(`${w.userName}'s ${formatPHP(w.amount)} is back in ${to === "pending" ? "Pending" : "Approved"}.${r.done.length ? ` ${r.done.join(" · ")}.` : ""}`);
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not undo the release.");
    } finally { setBusy(false); }
  }

  const radio = (v: "pending" | "approved", title: string, sub: string) => (
    <button type="button" onClick={() => setTo(v)} aria-pressed={to === v} className={cn("w-full flex items-start gap-2.5 text-left px-3 py-2 rounded-lg border transition", to === v ? "border-gold/50 bg-gold/5" : "border-border hover:bg-card-elev")}>
      <span className={cn("mt-0.5 w-3.5 h-3.5 shrink-0 rounded-full border-2", to === v ? "border-gold bg-gold" : "border-border-strong")} />
      <span className="min-w-0"><span className="block text-[12px] text-text">{title}</span><span className="block text-[10px] text-text-subtle mt-0.5">{sub}</span></span>
    </button>
  );
  const check = (on: boolean, set: (v: boolean) => void, label: string) => (
    <button type="button" onClick={() => set(!on)} aria-pressed={on} className="flex items-start gap-2 text-left">
      <span className={cn("mt-0.5 w-3.5 h-3.5 shrink-0 rounded border-2 flex items-center justify-center", on ? "border-gold bg-gold" : "border-border-strong")}>{on && <Check className="w-2.5 h-2.5 text-canvas" />}</span>
      <span className="text-[11px] text-text-muted">{label}</span>
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12px] m-0">Only do this if the money was <b>not</b> sent. {first}&apos;s wallet doesn&apos;t change; the {formatPHP(w.amount)} stays set aside for this withdrawal.</p>
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] text-text-muted">Move it back to</span>
        {radio("pending", "For approval (pending)", `It goes back to the Pending list. Approve and release it again${due ? ` on ${due}` : ""}.`)}
        {radio("approved", "Approved", `Skips approval. It waits in Approved and goes out with the next release${due ? ` (${due})` : ""}.`)}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] text-text-muted">{first}&apos;s side</span>
        {check(removeNotice, setRemoveNotice, "Remove the “Withdrawal released” notice from their bell (and the event bonus spin it gave, if unused)")}
        {check(removeChat, setRemoveChat, "Delete the automatic “payout sent” message from their Admin chat")}
        {check(notifyMember, setNotifyMember, `Tell them: “Your withdrawal is scheduled for release on ${due ?? "its release day"}. The earlier released notice was sent by mistake.”`)}
      </div>
      <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Reason (only admins see it), e.g. released by mistake, due Friday" className="w-full bg-canvas border border-border rounded-lg px-3 py-2 text-[12px] text-text outline-none focus:border-gold/40" />
      {error && <p className="text-[11px] text-red m-0">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onClose} disabled={busy} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted">Keep released</button>
        <button type="button" onClick={submit} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-[#F5A524] text-[#2a1a00] text-[12px] font-medium disabled:opacity-50 flex items-center justify-center gap-1.5">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />} Undo release
        </button>
      </div>
      <p className="text-[10px] text-text-subtle m-0">Saved to the Admin activity log with your name.</p>
    </div>
  );
}
