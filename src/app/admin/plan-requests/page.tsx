"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, X, Clock, AlertCircle, Loader2, Coins, Receipt, ExternalLink, ImageOff, UserPlus, Search, Plus, MessageCircle } from "lucide-react";
import { TopHeader } from "@/components/TopHeader";
import { Card, CardHeader } from "@/components/Card";
import { Modal } from "@/components/Modal";
import { AdminTabs, useHashTab } from "@/components/admin/AdminTabs";
import { PlacedPanel } from "@/components/admin/PlacedPanel";
import { PlacementMessageCard } from "@/components/admin/PlacementMessageCard";
import { formatPHP, cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { usePlanRequests, approvePlanRequest, rejectPlanRequest, listAllUsers, type PlanRequestStatus, type PlanRequest } from "@/lib/planRequests";
import { uploadManualProof, deleteManualProofs, MANUAL_METHOD_LABEL, MAX_PROOF_PICTURES, type ManualMethod } from "@/lib/manualProofs";
import { useCompPlan, activatePlacement, projectPlacement, validatePlacementAmount, toDateInput, fromDateInput, peso } from "@/lib/compplan";

/** A date-input value → start timestamp, or undefined when it's today (= start now). */
function startFromInput(dateStr: string): number | undefined {
  if (!dateStr || dateStr === toDateInput(Date.now())) return undefined;
  return fromDateInput(dateStr);
}

const statusMeta = {
  pending: { label: "Pending", icon: Clock, color: "text-vault", bg: "bg-vault/15" },
  approved: { label: "Approved", icon: Check, color: "text-green", bg: "bg-green/15" },
  rejected: { label: "Rejected", icon: X, color: "text-red", bg: "bg-red/15" },
  cancelled: { label: "Cancelled", icon: X, color: "text-text-muted", bg: "bg-white/5" },
};
const STATUS_TABS: PlanRequestStatus[] = ["pending", "approved", "rejected"];
type Tab = PlanRequestStatus | "message";
const TABS: Tab[] = [...STATUS_TABS, "message"];

function describe(r: PlanRequest) {
  return r.termMonths ? `${r.termMonths}-month placement` : (r.planName ?? "legacy plan");
}

export default function AdminPlanRequestsPage() {
  const { user } = useAuth();
  const { rows, loading } = usePlanRequests("all");
  const [tab, setTab] = useHashTab<Tab>(TABS, "pending");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewReceipt, setViewReceipt] = useState<PlanRequest | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [approving, setApproving] = useState<PlanRequest | null>(null);
  const [approveDate, setApproveDate] = useState("");

  const counts = useMemo(
    () => ({
      pending: rows.filter((r) => r.status === "pending").length,
      approved: rows.filter((r) => r.status === "approved").length,
      rejected: rows.filter((r) => r.status === "rejected").length,
      cancelled: rows.filter((r) => r.status === "cancelled").length,
    }),
    [rows],
  );
  const filtered = rows.filter((r) => r.status === tab);

  async function approve(r: PlanRequest) {
    if (!user?.isAdmin) return;
    if (!r.termMonths) {
      setError("This is a legacy request without a term — reject it and ask the member to re-submit.");
      return;
    }
    setBusyId(r.id);
    setError(null);
    setNotice(null);
    setApproving(null);
    try {
      const res = await approvePlanRequest(r.id, undefined, startFromInput(approveDate));
      setNotice(
        `Activated ${res.placementId} for ${r.userName}: ${res.cycles} payouts of ${peso(res.perCycle)}` +
          (res.lockedBonus > 0 ? `, Locked-In ${peso(res.lockedBonus)}` : "") +
          ` · ${res.commissionsPaid} upline commission${res.commissionsPaid === 1 ? "" : "s"} paid` +
          (res.fastStartPaid.length ? ` · Fast-Start paid (${res.fastStartPaid.join(", ")})` : ""),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approve failed");
    } finally {
      setBusyId(null);
    }
  }

  async function reject(id: string) {
    const { db } = getFirebase();
    if (!db || !user?.isAdmin) return;
    const note = prompt("Reason for rejection (optional):") ?? undefined;
    setBusyId(id);
    setError(null);
    try {
      await rejectPlanRequest(db, id, user.uid, note);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reject failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <TopHeader title="Placement requests" subtitle={`${counts.pending} pending · ${counts.approved} approved · ${counts.rejected} rejected · live from Firestore`} />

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
          ...STATUS_TABS.map((k) => ({ id: k as Tab, label: statusMeta[k].label, icon: statusMeta[k].icon, count: counts[k], attention: k === "pending" && counts.pending > 0 })),
          { id: "message" as Tab, label: "Message", icon: MessageCircle },
        ]}
        value={tab}
        onChange={setTab}
        right={
          <button onClick={() => setManualOpen(true)} className="flex items-center gap-1.5 px-3 py-1.5 bg-gold text-gold-dark rounded-lg text-[11px] font-medium hover:brightness-110 transition shrink-0">
            <UserPlus className="w-3.5 h-3.5" />
            Manual activate
          </button>
        }
      />

      {/* Approved: every placement that went live — paid in or reinvested from the wallet */}
      {tab === "approved" && (
        <PlacedPanel approved={rows.filter((r) => r.status === "approved" || r.status === "cancelled")} requestsLoading={loading} onViewReceipt={setViewReceipt} />
      )}

      {tab === "message" && user && <PlacementMessageCard uid={user.uid} />}

      {tab !== "approved" && tab !== "message" && (
      <Card>
        <CardHeader
          title={`${statusMeta[tab].label} requests`}
          right={tab === "pending" && counts.pending > 0 ? (<span className="text-[10px] text-vault flex items-center gap-1"><AlertCircle className="w-3 h-3" /> Action needed</span>) : undefined}
        />

        {loading && (
          <div className="py-8 flex justify-center">
            <Loader2 className="w-5 h-5 text-vault animate-spin" />
          </div>
        )}
        {!loading && filtered.length === 0 && <p className="text-[11px] text-text-subtle text-center py-8 m-0">Nothing in this tab.</p>}

        {filtered.map((r, i) => {
          const isBusy = busyId === r.id;
          return (
            <div key={r.id} className={cn("flex flex-wrap items-center gap-3 py-3", i < filtered.length - 1 && "border-b border-border")}>
              <div className="w-9 h-9 rounded-full bg-green/15 flex items-center justify-center shrink-0">
                <Coins className="w-4 h-4 text-green" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[12px] m-0">{r.userName}</p>
                <p className="text-[10px] text-text-subtle mt-0.5 m-0 truncate">
                  {r.userEmail} · {r.methodLabel}
                  {r.referenceNumber && <span className="text-vault-muted ml-1">· ref {r.referenceNumber}</span>}
                  {r.placementId && <span className="text-green ml-1 font-mono">· {r.placementId}</span>}
                  {r.note && <span className="text-vault-muted ml-1">· {r.note}</span>}
                </p>
              </div>

              <button
                onClick={() => r.receiptUrl && setViewReceipt(r)}
                disabled={!r.receiptUrl}
                className={cn("w-11 h-11 rounded-md overflow-hidden border flex items-center justify-center shrink-0 transition", r.receiptUrl ? "border-border-strong hover:border-border-gold cursor-zoom-in" : "border-border cursor-not-allowed")}
                aria-label={r.receiptUrl ? "View receipt" : "No receipt"}
              >
                {r.receiptUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={r.receiptUrl} alt="Receipt" className="w-full h-full object-cover bg-white" />
                ) : (
                  <ImageOff className="w-4 h-4 text-text-dim" />
                )}
              </button>

              <div className="text-right shrink-0">
                <p className="text-[13px] font-medium font-mono m-0 text-green">{formatPHP(r.amount)}</p>
                <p className="text-[9px] text-text-subtle m-0 mt-0.5">{describe(r)} · {timeAgo(r.createdAt)}</p>
                {r.event && (
                  <p className={cn("text-[9px] m-0 mt-0.5 font-medium", r.event.reservationStatus === "reserved" ? "text-gold" : "text-red")}>
                    {r.event.name} · {r.event.slots} slot{r.event.slots === 1 ? "" : "s"} ×{r.event.payoutMultiplier}
                    {r.status === "pending"
                      ? r.event.reservationStatus === "reserved"
                        ? ` · held ${r.event.expiresAt > Date.now() ? `${Math.max(1, Math.round((r.event.expiresAt - Date.now()) / 3_600_000))} h more` : "— expiring"}`
                        : " · reservation expired — approve now only if slots are still free"
                      : r.event.outcome === "lost"
                        ? " · activated WITHOUT event slots"
                        : r.event.outcome
                          ? " · event slots activated"
                          : ""}
                  </p>
                )}
              </div>
              {tab === "pending" ? (
                <div className="flex gap-1.5 ml-auto sm:ml-0 w-full sm:w-auto">
                  <button onClick={() => { setApproveDate(toDateInput(Date.now())); setApproving(r); }} disabled={isBusy} className="flex-1 sm:flex-none text-[11px] px-3 py-1.5 bg-green/15 text-green rounded-md flex items-center justify-center gap-1.5 hover:bg-green/25 transition disabled:opacity-60">
                    {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                    Approve
                  </button>
                  <button onClick={() => reject(r.id)} disabled={isBusy} className="flex-1 sm:flex-none text-[11px] px-3 py-1.5 bg-card-elev border border-border-strong text-text-muted rounded-md hover:text-red hover:border-red/30 transition flex items-center justify-center gap-1.5 disabled:opacity-60">
                    <X className="w-3 h-3" /> Reject
                  </button>
                </div>
              ) : (
                <span className={cn("text-[10px] px-2 py-0.5 rounded-md font-medium", statusMeta[r.status].bg, statusMeta[r.status].color)}>{statusMeta[r.status].label}</span>
              )}
            </div>
          );
        })}
      </Card>
      )}

      <Modal open={viewReceipt !== null} onClose={() => setViewReceipt(null)} title="Payment receipt" maxWidth="max-w-2xl">
        {viewReceipt && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between text-[11px] text-text-muted">
              <span>{viewReceipt.userName} · {describe(viewReceipt)} · {viewReceipt.methodLabel}</span>
              <span className="font-mono text-green">{formatPHP(viewReceipt.amount)}</span>
            </div>
            {viewReceipt.referenceNumber && (
              <p className="text-[11px] m-0 px-3 py-2 bg-canvas border border-border rounded-md flex items-center gap-2">
                <Receipt className="w-3.5 h-3.5 text-text-subtle" />
                Reference: <span className="font-mono">{viewReceipt.referenceNumber}</span>
              </p>
            )}
            <div className="bg-white rounded-lg overflow-hidden flex items-center justify-center max-h-[70vh]">
              {viewReceipt.receiptUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={viewReceipt.receiptUrl} alt="Receipt" className="max-w-full max-h-[70vh] object-contain" />
              ) : (
                <div className="py-20 text-text-dim">No receipt attached</div>
              )}
            </div>
            {viewReceipt.receiptUrl && (
              <a href={viewReceipt.receiptUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-gold hover:underline flex items-center justify-center gap-1.5">
                <ExternalLink className="w-3 h-3" /> Open original in new tab
              </a>
            )}
          </div>
        )}
      </Modal>

      {/* Approve — optionally backdate the start to the payment date */}
      <Modal open={approving !== null} onClose={() => setApproving(null)} title="Approve placement" maxWidth="max-w-sm">
        {approving && (
          <div className="flex flex-col gap-4">
            <div className="bg-canvas border border-border rounded-lg p-3 text-[11px]">
              <p className="m-0 text-text">{approving.userName}</p>
              <p className="m-0 text-text-subtle mt-0.5">{formatPHP(approving.amount)} · {describe(approving)} · {approving.methodLabel}</p>
            </div>
            <div>
              <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">Start date</label>
              <input
                type="date"
                value={approveDate}
                max={toDateInput(Date.now() + 366 * 86_400_000)}
                onChange={(e) => setApproveDate(e.target.value)}
                className="w-full bg-canvas border border-border rounded-lg px-3 py-2.5 text-[12px] text-text outline-none focus:border-gold/40 [color-scheme:dark]"
              />
              <p className="text-[10px] text-text-subtle m-0 mt-1.5 leading-relaxed">
                Leave as today to start now. Set it to the payment date if this was approved late — the payout schedule and history are dated from it, and any payouts already due are credited immediately.
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setApproving(null)} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted hover:bg-card-elev transition">Cancel</button>
              <button onClick={() => approve(approving)} className="flex-1 py-2.5 rounded-lg text-[12px] font-medium bg-gold text-gold-dark hover:brightness-110 flex items-center justify-center gap-2">
                Approve &amp; activate <Check className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ManualActivateModal open={manualOpen} onClose={() => setManualOpen(false)} onError={setError} />
    </div>
  );
}

function ManualActivateModal({ open, onClose, onError }: { open: boolean; onClose: () => void; onError: (msg: string | null) => void }) {
  const { user } = useAuth();
  const { cfg } = useCompPlan();
  const [users, setUsers] = useState<Array<{ uid: string; name: string; email: string }>>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [selectedUid, setSelectedUid] = useState("");
  const [months, setMonths] = useState<number | null>(null);
  const [amount, setAmount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [startDate, setStartDate] = useState(() => toDateInput(Date.now()));
  // optional proof of payment (admin-only)
  const [pics, setPics] = useState<{ file: File; url: string }[]>([]);
  const [method, setMethod] = useState<ManualMethod | "">("");
  const [proofRef, setProofRef] = useState("");
  const [proofNote, setProofNote] = useState("");
  const [picErr, setPicErr] = useState<string | null>(null);
  const [proofDone, setProofDone] = useState(0);

  function addPics(list: FileList | null) {
    setPicErr(null);
    const room = MAX_PROOF_PICTURES - pics.length;
    const files = Array.from(list ?? []);
    const ok = files.filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type) && f.size < 10 * 1024 * 1024);
    if (ok.length < files.length) setPicErr("Use PNG, JPG or WebP pictures under 10 MB.");
    if (ok.length > room) setPicErr(`Up to ${MAX_PROOF_PICTURES} pictures.`);
    setPics([...pics, ...ok.slice(0, Math.max(0, room)).map((file) => ({ file, url: URL.createObjectURL(file) }))]);
  }
  function removePic(i: number) {
    URL.revokeObjectURL(pics[i].url);
    setPics(pics.filter((_, k) => k !== i));
  }

  useEffect(() => {
    if (!open) return;
    setLoadingUsers(true);
    const { db } = getFirebase();
    if (!db) { setLoadingUsers(false); return; }
    listAllUsers(db).then(setUsers).catch(() => setUsers([])).finally(() => setLoadingUsers(false));
  }, [open]);

  useEffect(() => {
    if (open && amount === 0) setAmount(cfg.minPlacement);
  }, [open, cfg.minPlacement, amount]);

  const term = cfg.terms.find((t) => t.months === months) ?? cfg.terms[0];
  const amountError = validatePlacementAmount(cfg, amount);
  const proj = projectPlacement(cfg, amountError ? cfg.minPlacement : amount, term.months);

  function close() {
    onClose();
    setTimeout(() => {
      setSelectedUid(""); setMonths(null); setAmount(0); setDone(null); setSearch("");
      setPics((cur) => { cur.forEach((p) => URL.revokeObjectURL(p.url)); return []; });
      setMethod(""); setProofRef(""); setProofNote(""); setPicErr(null); setProofDone(0);
    }, 250);
  }

  const filteredUsers = useMemo(() => {
    const q = search.toLowerCase();
    if (!q) return users;
    return users.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));
  }, [users, search]);

  async function activate() {
    if (!user?.isAdmin || !selectedUid || amountError) return;
    setBusy(true);
    onError(null);
    const uploaded: string[] = [];
    try {
      for (const p of pics) uploaded.push(await uploadManualProof(selectedUid, p.file));
      const hasProof = uploaded.length > 0 || !!method || !!proofRef.trim() || !!proofNote.trim();
      const startedAt = startFromInput(startDate);
      const r = await activatePlacement({
        userId: selectedUid, amount, termMonths: term.months, ...(startedAt !== undefined ? { startedAt } : {}),
        ...(hasProof ? { proof: { paths: uploaded, method, ref: proofRef.trim(), note: proofNote.trim() } } : {}),
      });
      setProofDone(uploaded.length);
      setDone(`${r.placementId} · ${r.cycles} payouts of ${peso(r.perCycle)}${r.lockedBonus > 0 ? ` · Locked-In ${peso(r.lockedBonus)}` : ""} · ${r.commissionsPaid} commission${r.commissionsPaid === 1 ? "" : "s"} paid`);
    } catch (e) {
      if (uploaded.length) void deleteManualProofs(uploaded);
      onError(e instanceof Error ? e.message : "Activation failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={close} title="Manual placement" maxWidth="max-w-md">
      {done ? (
        <div className="py-6 flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-full bg-green/15 flex items-center justify-center">
            <Check className="w-6 h-6 text-green" />
          </div>
          <p className="text-[14px] font-medium m-0">Placement activated</p>
          <p className="text-[11px] text-text-muted m-0">{formatPHP(amount)} · {term.months}-month · {users.find((u) => u.uid === selectedUid)?.name ?? selectedUid}</p>
          <p className="text-[10px] text-text-subtle m-0">{done}</p>
          {proofDone > 0 && <p className="text-[10px] text-green m-0">Proof saved · {proofDone} picture{proofDone === 1 ? "" : "s"} (admins only)</p>}
          <button onClick={close} className="mt-2 px-5 py-2 bg-gold text-gold-dark rounded-lg text-[12px] font-medium">Done</button>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">Select member</label>
            {loadingUsers ? (
              <div className="flex justify-center py-4"><Loader2 className="w-4 h-4 text-gold animate-spin" /></div>
            ) : (
              <>
                <div className="flex items-center gap-2 px-3 py-2 bg-canvas border border-border rounded-lg mb-2">
                  <Search className="w-3 h-3 text-text-subtle" />
                  <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or email…" className="bg-transparent text-[12px] outline-none w-full text-text placeholder:text-text-subtle" />
                </div>
                <div className="max-h-[160px] overflow-y-auto border border-border rounded-lg">
                  {filteredUsers.map((u) => (
                    <button key={u.uid} onClick={() => setSelectedUid(u.uid)} className={cn("w-full text-left px-3 py-2 text-[11px] flex items-center gap-2 transition border-b border-border last:border-0", selectedUid === u.uid ? "bg-gold/10 text-gold" : "hover:bg-card-elev text-text-muted")}>
                      <div className="w-6 h-6 rounded-full bg-blue/15 text-blue text-[9px] font-medium flex items-center justify-center shrink-0">{(u.name?.[0] ?? "?").toUpperCase()}</div>
                      <div className="min-w-0 flex-1">
                        <p className="m-0 truncate">{u.name}</p>
                        <p className="m-0 text-[9px] text-text-subtle truncate">{u.email}</p>
                      </div>
                      {selectedUid === u.uid && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  ))}
                  {filteredUsers.length === 0 && <p className="text-[11px] text-text-subtle text-center py-4 m-0">No members found.</p>}
                </div>
              </>
            )}
          </div>

          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">Term</label>
            <div className="flex flex-wrap gap-1.5">
              {cfg.terms.map((t) => (
                <button key={t.months} onClick={() => setMonths(t.months)} className={cn("text-[11px] px-3 py-1.5 rounded-full border transition", term.months === t.months ? "bg-gold/10 border-border-gold text-gold font-medium" : "bg-card-elev border-border text-text-muted hover:text-text")}>
                  {t.months} month{t.months > 1 ? "s" : ""}{t.lockedBonusPerUnit > 0 ? ` · +${peso(t.lockedBonusPerUnit)}/unit` : ""}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">Amount</label>
            <div className="flex items-center gap-2.5 px-3 py-2.5 bg-canvas border border-border rounded-lg focus-within:border-gold/40">
              <span className="text-[16px] text-text-subtle">₱</span>
              <input type="number" step={cfg.increment} min={cfg.minPlacement} value={amount || ""} onChange={(e) => setAmount(Math.max(0, parseInt(e.target.value) || 0))} placeholder="1,000" className="flex-1 bg-transparent text-[18px] font-medium font-mono text-text outline-none tabular-nums" />
            </div>
            {amountError ? (
              <p className="text-[10px] text-red mt-1 m-0">{amountError}</p>
            ) : (
              <p className="text-[10px] text-text-subtle mt-1 m-0">
                {proj.cycles} payouts of {peso(proj.perCycle)}{proj.lockedBonus > 0 ? ` · Locked-In ${formatPHP(proj.lockedBonus, { short: true })}` : ""} · total return {formatPHP(proj.total, { short: true })}
              </p>
            )}
          </div>

          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">Start date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full bg-canvas border border-border rounded-lg px-3 py-2.5 text-[12px] text-text outline-none focus:border-gold/40 [color-scheme:dark]"
            />
            <p className="text-[10px] text-text-subtle m-0 mt-1">Today = starts now. An earlier date credits any payouts already due.</p>
          </div>

          <div className="border border-border rounded-lg px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <p className="text-[12px] m-0 flex items-center gap-1.5"><Receipt className="w-3.5 h-3.5 text-gold" /> Proof of payment</p>
              <span className="text-[10px] text-text-subtle">Optional</span>
            </div>
            <p className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5 m-0">Pictures, up to {MAX_PROOF_PICTURES}</p>
            <div className="flex flex-wrap gap-2 mb-3">
              {pics.map((p, i) => (
                <div key={p.url} className="relative w-16 h-16 rounded-md border border-border-strong overflow-hidden bg-white">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.url} alt={`Proof ${i + 1}`} className="w-full h-full object-cover" />
                  <button type="button" onClick={() => removePic(i)} disabled={busy} aria-label={`Remove picture ${i + 1}`} className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-canvas/90 border border-border flex items-center justify-center text-text-muted hover:text-red"><X className="w-3 h-3" /></button>
                </div>
              ))}
              {pics.length < MAX_PROOF_PICTURES && (
                <label className={cn("w-16 h-16 rounded-md border border-dashed border-border-strong flex flex-col items-center justify-center gap-0.5 text-[10px] text-text-muted", busy ? "opacity-50" : "cursor-pointer hover:border-gold/50 hover:text-text")}>
                  <Plus className="w-4 h-4" /> Add
                  <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} className="hidden" onChange={(e) => { addPics(e.target.files); e.target.value = ""; }} />
                </label>
              )}
            </div>
            {picErr && <p className="text-[10px] text-red m-0 -mt-2 mb-2">{picErr}</p>}
            <p className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5 m-0">Paid through</p>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {(Object.keys(MANUAL_METHOD_LABEL) as ManualMethod[]).map((m) => (
                <button key={m} type="button" onClick={() => setMethod(method === m ? "" : m)} className={cn("text-[11px] px-3 py-1 rounded-full border transition", method === m ? "bg-gold/10 border-border-gold text-gold font-medium" : "bg-card-elev border-border text-text-muted hover:text-text")}>{MANUAL_METHOD_LABEL[m]}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input value={proofRef} maxLength={60} onChange={(e) => setProofRef(e.target.value)} placeholder="Reference no." className="w-full bg-canvas border border-border rounded-lg px-3 py-2 text-[12px] text-text outline-none focus:border-gold/40" />
              <input value={proofNote} maxLength={200} onChange={(e) => setProofNote(e.target.value)} placeholder="Note" className="w-full bg-canvas border border-border rounded-lg px-3 py-2 text-[12px] text-text outline-none focus:border-gold/40" />
            </div>
            <p className="text-[10px] text-text-subtle m-0 mt-2">Only admins can see this. It shows in Placement requests › Approved and in the Excel download.</p>
          </div>

          <div className="flex gap-2 mt-1">
            <button onClick={close} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted hover:bg-card-elev transition">Cancel</button>
            <button
              onClick={activate}
              disabled={busy || !selectedUid || !!amountError}
              className={cn("flex-1 py-2.5 rounded-lg text-[12px] font-medium flex items-center justify-center gap-2 transition", selectedUid && !amountError ? "bg-gold text-gold-dark hover:brightness-110" : "bg-card-elev text-text-subtle cursor-not-allowed")}
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : (<>Activate placement <Check className="w-3.5 h-3.5" /></>)}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function timeAgo(ts: number) {
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}
