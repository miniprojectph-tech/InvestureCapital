"use client";

import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { cn } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings } from "@/lib/settings";
import { useNow } from "@/lib/compplan";
import {
  officeHoursOf, officeStatus, opensPhrase, hoursSummary, minutesOf, DAY_KEYS, DAY_LABEL, DEFAULT_OFFICE_HOURS_TEXT,
  type OfficeHoursConfig, type DayKey,
} from "@/lib/officeHours";

function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className={cn("relative w-10 h-[22px] rounded-full shrink-0 transition", on ? "bg-green" : "bg-[#2a3557]")}>
      <span className={cn("absolute top-[3px] w-4 h-4 rounded-full bg-white transition-all", on ? "left-[21px]" : "left-[3px]")} />
    </button>
  );
}

const timeInput = "bg-canvas border border-border rounded-lg px-1.5 sm:px-2 py-1 text-[12px] text-text [color-scheme:dark] w-full min-w-0";
const fmtDate = (d: string) => new Date(`${d}T12:00:00+08:00`).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" });

/**
 * Admin › Community › Office hours. Outside these hours (Manila time) a member
 * who writes to Admin gets one friendly automatic reply per closed period, and
 * the Admin chat shows when we're back. Threads stay in "Needs reply".
 */
export function OfficeHoursCard({ uid }: { uid: string }) {
  const { settings } = useSettings();
  const saved = officeHoursOf(settings.officeHours);
  const [draft, setDraft] = useState<OfficeHoursConfig | null>(null);
  const cfg = draft ?? saved;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [newDate, setNewDate] = useState("");
  const now = useNow(60_000);

  const edit = (p: Partial<OfficeHoursConfig>) => { setDraft({ ...cfg, ...p }); setMsg(null); };
  const editDay = (k: DayKey, p: Partial<OfficeHoursConfig["days"][DayKey]>) => edit({ days: { ...cfg.days, [k]: { ...cfg.days[k], ...p } } });

  const badDay = DAY_KEYS.find((k) => cfg.days[k].open && minutesOf(cfg.days[k].end) <= minutesOf(cfg.days[k].start));
  const status = officeStatus(cfg, now);
  const sample = cfg.text.replace(/\{name\}/g, "Andreanne").replace(/\{opens\}/g, opensPhrase(status.open ? officeStatus(cfg, status.closesAt) : status)).replace(/\{hours\}/g, hoursSummary(cfg));

  async function save() {
    if (!draft) return;
    if (badDay) { setMsg({ ok: false, text: `${DAY_LABEL[badDay]}: the closing time must be after the opening time.` }); return; }
    const { db } = getFirebase();
    if (!db) return;
    setBusy(true);
    setMsg(null);
    try {
      const clean: OfficeHoursConfig = { ...draft, text: draft.text.trim().slice(0, 800) || DEFAULT_OFFICE_HOURS_TEXT, closed: [...new Set(draft.closed)].sort() };
      await saveSettings(db, { officeHours: clean }, uid);
      setDraft(null);
      setMsg({ ok: true, text: clean.enabled ? "Saved. Automatic replies are on." : "Saved. Automatic replies are off." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const row = "flex items-center justify-between gap-3 py-3 border-t border-border";
  return (
    <Card className="mb-3 max-w-[720px]">
      <CardHeader
        title="Office hours"
        subtitle="Philippine time. When a member writes to Admin outside these hours, they get one friendly automatic reply saying when you'll answer. Their chat stays in Needs reply with a 🌙 After hours tag until you reply."
        right={<span className={cn("text-[11px] font-semibold px-2 py-0.5 rounded-full", status.open ? "bg-green/15 text-green" : "bg-[#F59E0B]/15 text-[#F5C66B]")}>{status.open ? `Open now · until ${status.closesLabel}` : "Closed now"}</span>}
      />

      <div className={row}>
        <div><p className="text-[13px] font-medium m-0">Automatic reply outside office hours</p><p className="text-[11px] text-text-subtle m-0">Once per closed period per member, not for every message. Skipped if an admin wrote in that chat in the last 30 minutes.</p></div>
        <Switch on={cfg.enabled} onClick={() => edit({ enabled: !cfg.enabled })} label="Automatic reply outside office hours" />
      </div>
      <div className={row}>
        <div><p className="text-[13px] font-medium m-0">Show hours in the Admin chat</p><p className="text-[11px] text-text-subtle m-0">&ldquo;Online now · until 6:00 PM&rdquo; or &ldquo;Back tomorrow at 9:00 AM&rdquo; under Message Admin (while the automatic reply is on)</p></div>
        <Switch on={cfg.showHours} onClick={() => edit({ showHours: !cfg.showHours })} label="Show hours in the Admin chat" />
      </div>

      <div className="py-3 border-t border-border">
        <p className="text-[13px] font-medium m-0">Weekly hours</p>
        <div className="grid grid-cols-[34px_minmax(0,1fr)_minmax(0,1fr)_58px] sm:grid-cols-[86px_1fr_1fr_76px] gap-x-1.5 sm:gap-x-2 gap-y-1.5 items-center mt-2 max-w-[520px]">
          <span /><span className="text-[10px] uppercase tracking-wider text-text-subtle">Opens</span><span className="text-[10px] uppercase tracking-wider text-text-subtle">Closes</span><span />
          {DAY_KEYS.map((k) => {
            const d = cfg.days[k];
            const bad = d.open && minutesOf(d.end) <= minutesOf(d.start);
            return (
              <div key={k} className="contents">
                <span className="text-[12.5px]"><span className="sm:hidden">{DAY_LABEL[k].slice(0, 3)}</span><span className="hidden sm:inline">{DAY_LABEL[k]}</span></span>
                {d.open ? (
                  <>
                    <input type="time" value={d.start} onChange={(e) => editDay(k, { start: e.target.value })} className={timeInput} aria-label={`${DAY_LABEL[k]} opens`} />
                    <input type="time" value={d.end} onChange={(e) => editDay(k, { end: e.target.value })} className={cn(timeInput, bad && "border-red")} aria-label={`${DAY_LABEL[k]} closes`} />
                  </>
                ) : (
                  <span className="col-span-2 text-[12px] text-text-subtle">Closed all day</span>
                )}
                <button type="button" onClick={() => editDay(k, { open: !d.open })} aria-pressed={d.open}
                  className={cn("text-[11px] rounded-full px-2 py-1 border", d.open ? "text-green border-green/40 bg-green/10" : "text-text-muted border-border bg-canvas")}>
                  {d.open ? "Open" : "Closed"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="py-3 border-t border-border">
        <p className="text-[13px] font-medium m-0">Closed dates</p>
        <p className="text-[11px] text-text-subtle m-0">Optional, only for a day you close completely. The reply then names the next open day.</p>
        <div className="flex flex-wrap items-center gap-1.5 mt-2">
          {cfg.closed.length === 0 && <span className="text-[12px] text-text-subtle">None</span>}
          {cfg.closed.map((d) => (
            <span key={d} className="text-[11.5px] bg-canvas border border-border rounded-full pl-2.5 pr-1 py-0.5 flex items-center gap-1">
              {fmtDate(d)}
              <button type="button" onClick={() => edit({ closed: cfg.closed.filter((x) => x !== d) })} aria-label={`Remove ${fmtDate(d)}`} className="text-text-subtle hover:text-red"><X className="w-3 h-3" /></button>
            </span>
          ))}
          <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className={cn(timeInput, "w-auto")} aria-label="Closed date" />
          <button type="button" disabled={!newDate} onClick={() => { edit({ closed: [...cfg.closed, newDate] }); setNewDate(""); }} className="text-[11px] text-gold disabled:opacity-40 flex items-center gap-1"><Plus className="w-3 h-3" /> Add date</button>
        </div>
      </div>

      <div className="py-3 border-t border-border">
        <p className="text-[13px] font-medium m-0">Automatic reply text</p>
        <textarea value={cfg.text} onChange={(e) => edit({ text: e.target.value.slice(0, 800) })} rows={6}
          className="w-full mt-2 bg-canvas border border-border rounded-lg px-3 py-2 text-[13px] text-text outline-none focus:border-gold/40 resize-y" aria-label="Automatic reply text" />
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          {["{name}", "{opens}", "{hours}"].map((t) => <span key={t} className="text-[11px] bg-canvas border border-border rounded-full px-2 py-0.5 text-text-muted">{t}</span>)}
          <button type="button" onClick={() => edit({ text: DEFAULT_OFFICE_HOURS_TEXT })} className="ml-auto text-[11px] text-gold hover:underline">Use the suggested text</button>
        </div>
        <p className="text-[11px] text-text-subtle m-0 mt-1">{"{opens}"} becomes &ldquo;later today from 9:00 AM&rdquo;, &ldquo;tomorrow from 9:00 AM&rdquo; or &ldquo;on Monday from 9:00 AM&rdquo;. {"{hours}"} becomes &ldquo;{hoursSummary(cfg) || "—"}&rdquo;.</p>
        <p className="text-[10px] uppercase tracking-wider text-text-subtle m-0 mt-3 mb-1">Preview</p>
        <div className="bg-[#232B45] rounded-2xl px-3.5 py-2.5 text-[13px] whitespace-pre-line max-w-[420px]">{sample}</div>
      </div>

      <div className="flex items-center gap-2 pt-3 border-t border-border">
        {msg && <span className={cn("text-[11px]", msg.ok ? "text-green" : "text-red")}>{msg.text}</span>}
        <button type="button" onClick={() => { setDraft(null); setMsg(null); }} disabled={!draft || busy} className="ml-auto px-3 py-1.5 rounded-lg text-[12px] border border-border text-text-muted disabled:opacity-40">Discard</button>
        <button type="button" onClick={save} disabled={!draft || busy} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-gold text-gold-dark disabled:opacity-40 flex items-center gap-1.5">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save</button>
      </div>
    </Card>
  );
}
