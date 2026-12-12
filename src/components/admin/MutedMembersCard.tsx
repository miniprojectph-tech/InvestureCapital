"use client";

import { useMemo, useState } from "react";
import { Loader2, Search, VolumeX } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { getFirebase } from "@/lib/firebase";
import { listInvestors, type InvestorRow } from "@/lib/adminQueries";
import { adminSetMuted, formatRelative, type MutedUser } from "@/lib/community";

/**
 * Admin › Community › Room: who is muted, and a search to mute any account,
 * including people who never posted. The member list loads on first use only.
 */
export function MutedMembersCard({ muted, modUids, adminUid, enabled }: { muted: MutedUser[]; modUids: ReadonlySet<string>; adminUid: string; enabled: boolean }) {
  const [members, setMembers] = useState<InvestorRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    const { db } = getFirebase();
    if (!db || members || loading) return;
    setLoading(true);
    listInvestors(db)
      .then(setMembers)
      .catch(() => setError("Could not load the members. Click the search box to try again."))
      .finally(() => setLoading(false));
  }

  const mutedIds = useMemo(() => new Set(muted.map((m) => m.uid)), [muted]);
  const q = search.trim().toLowerCase();
  const matches = useMemo(
    () => (q.length < 2 ? [] : (members ?? []).filter((i) => !i.isAdmin && (i.name.toLowerCase().includes(q) || i.email.toLowerCase().includes(q)))),
    [q, members],
  );

  async function setMuted(member: { uid: string; name: string }, on: boolean) {
    setBusy(member.uid); setError(null);
    try { await adminSetMuted(member, on, adminUid); }
    catch { setError(`Could not ${on ? "mute" : "unmute"} ${member.name}. Please try again.`); }
    finally { setBusy(null); }
  }

  return (
    <Card>
      <CardHeader title="Muted members" subtitle={`${muted.length} muted. They can read the rooms but not post.`} right={<VolumeX className="w-4 h-4 text-red" />} />
      <div className="relative mb-2">
        <Search className="w-3.5 h-3.5 text-text-subtle absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          value={search}
          onFocus={load}
          onChange={(e) => { load(); setSearch(e.target.value); }}
          placeholder="Search any investor by name or email…"
          aria-label="Search any investor to mute"
          disabled={!enabled}
          className="w-full bg-canvas border border-border rounded-lg pl-8 pr-3 py-2 text-[11px] text-text outline-none focus:border-gold/40 placeholder:text-text-subtle disabled:opacity-50"
        />
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-text-subtle absolute right-2.5 top-1/2 -translate-y-1/2" />}
      </div>
      {error && <p className="text-[10px] text-red m-0 mb-2">{error}</p>}
      {q.length >= 2 && members && (
        <div className="mb-3 flex flex-col gap-1">
          {matches.length === 0 && <p className="text-[11px] text-text-subtle m-0">No investor matches that.</p>}
          {matches.slice(0, 6).map((r) => (
            <div key={r.uid} className="flex items-center gap-2 border border-border rounded-lg px-3 py-2">
              <div className="flex-1 min-w-0">
                <p className="text-[11px] text-text m-0 truncate">{r.name}</p>
                <p className="text-[9px] text-text-subtle m-0 truncate">{r.email}</p>
              </div>
              {mutedIds.has(r.uid) ? (
                <span className="text-[10px] text-red shrink-0">Already muted</span>
              ) : modUids.has(r.uid) ? (
                <span className="text-[10px] text-text-subtle shrink-0">Chat moderator</span>
              ) : (
                <button type="button" onClick={() => void setMuted(r, true)} disabled={busy === r.uid} className="text-[10px] px-2 py-1 rounded-md border border-red/45 text-red hover:bg-red/10 shrink-0 disabled:opacity-50">
                  {busy === r.uid ? "Muting…" : "Mute"}
                </button>
              )}
            </div>
          ))}
          {matches.length > 6 && <p className="text-[10px] text-text-subtle m-0">{matches.length - 6} more. Type more of the name or email.</p>}
        </div>
      )}
      {muted.length === 0 ? (
        <p className="text-[11px] text-text-subtle m-0">No one is muted.</p>
      ) : (
        <div className="flex flex-col gap-1">
          {muted.map((m) => (
            <div key={m.uid} className="flex items-center gap-2 bg-canvas border border-border rounded-lg px-3 py-2">
              <VolumeX className="w-3.5 h-3.5 text-red shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[11px] text-text m-0 truncate">{m.name}</p>
                <p className="text-[9px] text-text-subtle m-0">muted {formatRelative(m.at) === "now" ? "just now" : `${formatRelative(m.at)} ago`}{m.ban ? " · banned account" : ""}</p>
              </div>
              <button type="button" onClick={() => void setMuted(m, false)} disabled={busy === m.uid} className="text-[10px] px-2 py-1 rounded-md bg-card-elev text-text hover:bg-gold/15 hover:text-gold transition disabled:opacity-50">
                {busy === m.uid ? "Unmuting…" : "Unmute"}
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
