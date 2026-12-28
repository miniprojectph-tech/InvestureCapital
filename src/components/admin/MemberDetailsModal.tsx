"use client";

import { useEffect, useState } from "react";
import { Loader2, Smartphone, Monitor, Tablet, StickyNote, Pencil } from "lucide-react";
import { Modal } from "@/components/Modal";
import { cn } from "@/lib/utils";
import { editBanNote, memberLinks, type LinkStatus, type MemberLinks } from "@/lib/moderation";
import { ReasonFields } from "./BanMemberModal";

type Member = { uid: string; name: string; email: string };

const day = (t: number | null | undefined) => (t ? new Date(t).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" }) : "—");
const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Something went wrong. Please try again.");

export function StatusChip({ status, className }: { status: LinkStatus; className?: string }) {
  const map: Record<LinkStatus, [string, string]> = {
    banned: ["Banned", "bg-red/15 text-red"],
    auto: ["Banned · auto", "bg-red/15 text-red"],
    flagged: ["Flagged", "bg-[#F5A524]/15 text-[#F5A524]"],
    active: ["Active", "bg-white/5 text-text-muted"],
  };
  const [label, cls] = map[status];
  return <span className={cn("inline-block text-[10px] px-2 py-px rounded-full whitespace-nowrap", cls, className)}>{label}</span>;
}

function DeviceIcon({ label }: { label: string }) {
  if (/iPad|Tablet/.test(label)) return <Tablet className="w-3.5 h-3.5 shrink-0" />;
  if (/Android|iPhone/.test(label)) return <Smartphone className="w-3.5 h-3.5 shrink-0" />;
  return <Monitor className="w-3.5 h-3.5 shrink-0" />;
}

/**
 * Admin › Investors › Details (admin-only, read on the server): why they're banned,
 * the devices and IPs they used, and other accounts on the same device or IP.
 */
export function MemberDetailsModal({ member, onClose, onOpenMember }: { member: Member | null; onClose: () => void; onOpenMember: (m: { uid: string; email: string }) => void }) {
  return (
    <Modal open={!!member} onClose={onClose} title={member ? member.name || member.email : "Details"} maxWidth="max-w-lg">
      {member && <Details key={member.uid} member={member} onOpenMember={onOpenMember} />}
    </Modal>
  );
}

function Details({ member, onOpenMember }: { member: Member; onOpenMember: (m: { uid: string; email: string }) => void }) {
  const [data, setData] = useState<MemberLinks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [tag, setTag] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  function load() {
    memberLinks(member.uid).then(setData, (e) => setError(errText(e)));
  }
  useEffect(load, [member.uid]);

  async function saveNote() {
    setSaving(true); setError(null);
    try {
      await editBanNote(member.uid, tag, note);
      setEditing(false); setSaved(true);
      load();
    } catch (e) { setError(errText(e)); } finally { setSaving(false); }
  }

  if (!data) {
    return error ? <p className="text-[12px] text-red m-0">{error}</p> : (
      <div className="flex items-center gap-2 text-[12px] text-text-muted py-6 justify-center"><Loader2 className="w-4 h-4 animate-spin" /> Checking devices and linked accounts…</div>
    );
  }

  const ban = data.ban?.status === "active" ? data.ban : null;
  const deviceLinks = data.linked.filter((l) => l.via === "device").length;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 -mt-1">
        <span className="text-[11px] text-text-subtle truncate">{member.email}</span>
        {ban ? <StatusChip status={ban.auto ? "auto" : "banned"} /> : data.flag ? <StatusChip status="flagged" /> : <StatusChip status="active" />}
      </div>

      {ban && (
        <div className="rounded-xl border border-red/25 bg-red/[0.06] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-text flex items-center gap-1.5">
              <StickyNote className="w-3.5 h-3.5 text-red" /> Why banned
              {ban.reasonTag && !editing && <span className="text-[10px] px-2 py-px rounded-full bg-red/15 text-red font-normal">{ban.reasonTag}</span>}
            </span>
            {!editing && (
              <button type="button" onClick={() => { setTag(ban.reasonTag); setNote(ban.reason); setEditing(true); setSaved(false); }} className="text-[10px] px-2 py-1 rounded-md border border-border-strong text-text-muted hover:text-text inline-flex items-center gap-1">
                <Pencil className="w-3 h-3" /> {ban.reasonTag || ban.reason ? "Edit note" : "Add note"}
              </button>
            )}
          </div>
          {editing ? (
            <div className="mt-2 flex flex-col gap-2">
              <ReasonFields tag={tag} setTag={setTag} note={note} setNote={setNote} />
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setEditing(false)} disabled={saving} className="text-[11px] px-3 py-1.5 rounded-lg border border-border-strong text-text-muted">Cancel</button>
                <button type="button" onClick={saveNote} disabled={saving} className="text-[11px] px-3 py-1.5 rounded-lg bg-gold text-gold-dark font-medium inline-flex items-center gap-1 disabled:opacity-50">
                  {saving && <Loader2 className="w-3 h-3 animate-spin" />} Save note
                </button>
              </div>
            </div>
          ) : (
            <p className="m-0 mt-1.5 text-[12px] text-text">{ban.reason || (ban.reasonTag ? "" : <span className="text-text-subtle">No reason was written. Tap Add note.</span>)}</p>
          )}
          <p className="m-0 mt-1.5 text-[10px] text-text-subtle">
            {ban.until ? `Banned until ${day(ban.until)}` : "Permanent"} · {ban.money === "hold" ? "withdrawals held" : "money frozen"} · {day(ban.at)} by {ban.by}
            {ban.editedAt ? ` · note edited ${day(ban.editedAt)} by ${ban.editedBy}` : ""} · only admins see this
          </p>
          {saved && <p className="m-0 mt-1 text-[10px] text-green">Note saved.</p>}
        </div>
      )}
      {!ban && data.flag && (
        <p className="m-0 text-[11px] text-[#F5A524] rounded-lg border border-[#F5A524]/30 bg-[#F5A524]/5 px-3 py-2">
          Flagged: {data.flag.reasons.join(", ")}{data.flag.linkedName ? ` as banned ${data.flag.linkedName}` : ""}
        </p>
      )}
      {error && <p className="text-[11px] text-red m-0">{error}</p>}

      <section>
        <h3 className="text-[10px] uppercase tracking-wider text-text-subtle font-medium m-0 mb-1.5">Devices used ({data.devices.length})</h3>
        {data.devices.length === 0 ? <p className="m-0 text-[11px] text-text-subtle">No device recorded yet. It&apos;s saved the first time they open the app each day.</p> : (
          <div className="flex flex-col divide-y divide-border">
            {data.devices.map((d) => (
              <div key={d.n} className="py-1.5 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="m-0 text-[12px] text-text-muted flex items-center gap-1.5">
                    <DeviceIcon label={d.label} /> #{d.n} · {d.label || "Phone or browser"}
                    {d.blocked && <span className="text-[10px] px-2 py-px rounded-full bg-red/15 text-red">Blocked</span>}
                  </p>
                  {d.ip && <p className="m-0 text-[11px] font-mono text-text">{d.ip}</p>}
                </div>
                <span className="text-[10px] text-text-subtle text-right shrink-0">last seen {day(d.at)}{d.first && d.first !== d.at ? <><br />first {day(d.first)}</> : null}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className="text-[10px] uppercase tracking-wider text-text-subtle font-medium m-0 mb-1.5">IPs used ({data.ips.length})</h3>
        {data.ips.length === 0 ? <p className="m-0 text-[11px] text-text-subtle">No IP recorded yet.</p> : (
          <div className="flex flex-col divide-y divide-border">
            {data.ips.map((x) => (
              <div key={x.ip} className="py-1.5 flex items-center justify-between gap-2">
                <p className="m-0 text-[12px] font-mono text-text min-w-0">
                  {x.ip} <span className="font-sans text-[11px] text-text-subtle">{[x.provider, x.location].filter(Boolean).join(" · ")}</span>
                  {x.blocked && <span className="ml-1.5 font-sans text-[10px] px-2 py-px rounded-full bg-red/15 text-red">Blocked</span>}
                </p>
                <span className="text-[10px] text-text-subtle shrink-0">{day(x.at)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="m-0 mt-1 text-[10px] text-text-subtle">An IP belongs to the internet connection, not the phone. Mobile data and shared wifi can give strangers the same IP. Locations are approximate: home internet is usually right to the city, but mobile data often shows Metro Manila wherever the person is.</p>
      </section>

      <section>
        <h3 className="text-[10px] uppercase tracking-wider text-text-subtle font-medium m-0 mb-1.5">
          Linked accounts ({data.linked.length}){data.linked.length ? ` · ${deviceLinks} on the same device` : ""}
        </h3>
        {data.linked.length === 0 ? <p className="m-0 text-[11px] text-text-subtle">No other account has used these devices or IPs.</p> : (
          <div className="flex flex-col divide-y divide-border">
            {data.linked.map((l) => (
              <div key={l.uid} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="m-0 text-[12px] text-text flex flex-wrap items-center gap-1.5">
                    <span className={cn("text-[10px] px-2 py-px rounded-full", l.via === "device" ? "bg-blue/15 text-blue" : "bg-white/5 text-text-muted")}>{l.via === "device" ? "Device" : "IP only"}</span>
                    <span className="truncate">{l.name}</span>
                    <StatusChip status={l.status} />
                  </p>
                  <p className="m-0 mt-0.5 text-[10px] text-text-subtle">
                    {l.via === "device" ? `Same ${l.sharedDevices.length > 1 ? "devices" : "device"} #${l.sharedDevices.join(", #")}` : "Same IP"}
                    {l.sharedIps.length ? ` · IP ${l.sharedIps.slice(0, 2).join(", ")}` : ""} · last seen {day(l.lastAt)}
                    {l.via === "ip" && l.status === "active" ? " · could be family or shared wifi" : ""}
                  </p>
                  {l.reason && <p className="m-0 text-[10px] text-red/90">{l.reason}</p>}
                </div>
                <button type="button" onClick={() => onOpenMember({ uid: l.uid, email: l.email })} className="text-[10px] px-2 py-1 rounded-md border border-border-strong text-text-muted hover:text-text shrink-0">Open</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
