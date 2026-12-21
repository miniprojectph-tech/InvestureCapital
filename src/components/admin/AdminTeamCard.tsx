"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Search, ShieldCheck, X } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { listInvestors, type InvestorRow } from "@/lib/adminQueries";
import { loadAdminTeam, setAdminAccess, type AdminTeam, type TeamAdmin } from "@/lib/adminTeam";

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Something went wrong. Please try again.");
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" });
function ago(ms: number | null): string {
  if (!ms) return "Never signed in";
  const m = Math.round((Date.now() - ms) / 60_000);
  if (m < 5) return "Active now";
  if (m < 60) return `Active ${m} min ago`;
  if (m < 60 * 24) return `Active ${Math.round(m / 60)} h ago`;
  return `Last active ${fmtDate(ms)}`;
}

/**
 * Admin › Settings › Admin team. Each person who runs the site has their own
 * login; the owner (the original admin) adds and removes admins. Changes go
 * through the owner-checked adminTeamSet function and into Admin activity.
 */
export function AdminTeamCard() {
  const [team, setTeam] = useState<AdminTeam | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<TeamAdmin | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => loadAdminTeam().then((t) => { setTeam(t); setError(null); }).catch((e) => setError(errText(e)));
  useEffect(() => { reload(); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t); }, [toast]);

  async function remove() {
    if (!removing) return;
    setBusy(true);
    try {
      await setAdminAccess(removing.uid, false);
      setToast(`${removing.name} is no longer an admin.`);
      setRemoving(null);
      await reload();
    } catch (e) { setError(errText(e)); setRemoving(null); }
    finally { setBusy(false); }
  }

  const owner = team?.me.owner === true;
  return (
    <Card className="mb-3 max-w-[820px]">
      <CardHeader
        title="Admin team"
        subtitle="People who can open the Admin pages. Each one signs in with their own email and password, which you never see. Every admin has the same access to the Admin pages; only the owner can add or remove admins."
        right={owner ? (
          <button onClick={() => setAdding(true)} className="px-3 py-2 bg-gold text-gold-dark rounded-lg text-[12px] font-medium flex items-center gap-1.5 hover:brightness-110"><Plus className="w-3.5 h-3.5" /> Add an admin</button>
        ) : undefined}
      />
      {error && <p className="text-[12px] text-red m-0 mb-2">{error}</p>}
      {!team ? (
        !error && <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-text-subtle" /></div>
      ) : (
        <>
          <div className="border border-border rounded-xl overflow-hidden">
            {team.admins.map((a, i) => (
              <div key={a.uid} className={cn("flex flex-wrap items-center gap-3 px-3.5 py-3", i > 0 && "border-t border-border")}>
                <Avatar name={a.name} src={a.photo} id={a.uid} size={38} />
                <div className="flex-1 min-w-[180px]">
                  <p className="text-[13px] font-semibold m-0 flex items-center gap-1.5 flex-wrap">
                    {a.name}
                    {a.owner && <span className="text-[9px] uppercase tracking-wide font-bold px-1.5 py-px rounded-full bg-gold/15 text-gold">Owner</span>}
                    {a.uid === team.me.uid && <span className="text-[9px] uppercase tracking-wide font-bold px-1.5 py-px rounded-full bg-blue/15 text-blue">You</span>}
                  </p>
                  <p className="text-[11.5px] text-text-muted m-0 truncate">{a.email}</p>
                  <p className="text-[11px] text-text-subtle m-0">{a.since ? `Admin since ${fmtDate(a.since)}` : "Admin"} · {ago(a.lastSignIn)}</p>
                </div>
                {a.owner ? (
                  <span className="text-[11px] text-text-subtle">Can&rsquo;t be removed</span>
                ) : owner ? (
                  <button onClick={() => setRemoving(a)} className="px-3 py-1.5 rounded-lg text-[12px] font-medium text-red border border-red/35 bg-red/[0.06] hover:bg-red/10">Remove</button>
                ) : null}
              </div>
            ))}
          </div>
          {!owner && <p className="text-[12px] text-text-muted m-0 mt-3">Only the owner can add or remove admins.</p>}
          {owner && (
            <div className="mt-3 px-3.5 py-3 rounded-xl bg-blue/[0.07] border border-blue/20 text-[12px] text-[#bcd0fb]">
              <b className="text-text">To add someone:</b> they sign up on the site with their own email (a separate account from the one they invest with is best), then you tap <b className="text-text">Add an admin</b>. They sign out and back in to see the Admin menu. If you shared your login before, change its password afterwards.
            </div>
          )}
          {team.former.length > 0 && (
            <p className="text-[11px] text-text-subtle m-0 mt-3">Former admins: {team.former.map((f) => `${f.name}${f.removedAt ? ` (removed ${fmtDate(f.removedAt)})` : ""}`).join(", ")}</p>
          )}
        </>
      )}

      {adding && team && <AddAdminModal team={team} onClose={() => setAdding(false)} onAdded={async (name) => { setAdding(false); setToast(`${name} is now an admin. They'll see the Admin menu after signing in again.`); await reload(); }} />}

      {removing && (
        <Modal onClose={() => !busy && setRemoving(null)} title="Remove admin access?">
          <p className="text-[12.5px] text-text-muted m-0">{removing.name} will lose the Admin pages right away and keep a normal member account. Their past actions stay in Admin activity.</p>
          <div className="flex justify-end gap-2 mt-4">
            <button onClick={() => setRemoving(null)} disabled={busy} className="px-3 py-1.5 rounded-lg text-[12px] border border-border text-text-muted">Cancel</button>
            <button onClick={remove} disabled={busy} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-red border border-red/35 bg-red/[0.08] flex items-center gap-1.5">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Remove admin</button>
          </div>
        </Modal>
      )}
      {toast && <div role="status" className="fixed left-1/2 -translate-x-1/2 bottom-6 z-[70] bg-card-elev border border-border rounded-xl px-4 py-2.5 text-[12.5px] shadow-xl max-w-[90vw]">{toast}</div>}
    </Card>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={title} className="w-full max-w-[440px] bg-card border border-border rounded-2xl p-4">
        <div className="flex items-center justify-between mb-2">
          <p className="text-[15px] font-semibold m-0">{title}</p>
          <button onClick={onClose} aria-label="Close" className="text-text-subtle hover:text-text"><X className="w-4 h-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function AddAdminModal({ team, onClose, onAdded }: { team: AdminTeam; onClose: () => void; onAdded: (name: string) => void }) {
  const [all, setAll] = useState<InvestorRow[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<InvestorRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (db) listInvestors(db).then(setAll).catch((e) => setError(errText(e)));
  }, []);
  const ids = useMemo(() => new Set(team.admins.map((a) => a.uid)), [team]);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!all || s.length < 2) return [];
    return all.filter((i) => !ids.has(i.uid) && !i.isAdmin && (i.name.toLowerCase().includes(s) || i.email.toLowerCase().includes(s))).slice(0, 8);
  }, [q, all, ids]);

  async function add() {
    if (!pick) return;
    setBusy(true); setError(null);
    try { await setAdminAccess(pick.uid, true); onAdded(pick.name); }
    catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="Add an admin" onClose={() => !busy && onClose()}>
      <p className="text-[12.5px] text-text-muted m-0 mb-3">Search the person&rsquo;s name or email. They must have signed up first.</p>
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-subtle" />
        <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setPick(null); }} placeholder={all ? "Name or email" : "Loading members…"} disabled={!all}
          className="w-full bg-canvas border border-border rounded-lg pl-8 pr-3 py-2 text-[13px] text-text outline-none focus:border-gold/40 placeholder:text-text-subtle disabled:opacity-60" />
      </div>
      {q.trim().length >= 2 && all && (
        <div className="mt-2 border border-border rounded-xl max-h-[230px] overflow-y-auto">
          {results.length === 0 ? (
            <p className="text-[12px] text-text-subtle m-0 px-3 py-3">No member found. Ask them to sign up first.</p>
          ) : results.map((r, i) => (
            <button key={r.uid} onClick={() => setPick(r)} className={cn("w-full text-left flex items-center gap-2.5 px-3 py-2", i > 0 && "border-t border-border", pick?.uid === r.uid ? "bg-gold/10" : "hover:bg-card-elev")}>
              <Avatar name={r.name} id={r.uid} size={30} />
              <span className="min-w-0"><span className="block text-[12.5px] font-medium truncate">{r.name}</span><span className="block text-[11px] text-text-muted truncate">{r.email}</span></span>
            </button>
          ))}
        </div>
      )}
      {pick && (
        <div className="mt-3 px-3 py-2.5 rounded-xl bg-[#F59E0B]/[0.08] border border-[#F59E0B]/25 text-[12px] text-[#f8d38a]">
          <p className="m-0 flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5" /><b>{pick.name}</b>&nbsp;will be able to:</p>
          <ul className="m-0 mt-1 pl-5">
            <li>approve placements and release withdrawals</li>
            <li>see every member&rsquo;s details and wallet</li>
            <li>reply in Admin chat as &ldquo;Admin&rdquo;</li>
            <li>change platform settings</li>
          </ul>
        </div>
      )}
      {error && <p className="text-[12px] text-red m-0 mt-2">{error}</p>}
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} disabled={busy} className="px-3 py-1.5 rounded-lg text-[12px] border border-border text-text-muted">Cancel</button>
        <button onClick={add} disabled={!pick || busy} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-gold text-gold-dark disabled:opacity-40 flex items-center gap-1.5">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Make admin</button>
      </div>
    </Modal>
  );
}
