"use client";

import { useEffect, useRef, useState } from "react";
import { collection, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { Card, CardHeader } from "@/components/Card";
import { cn, formatPHP } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings, DEFAULT_PLACEMENT_MESSAGE, type PlacementMessageSource } from "@/lib/settings";

const SOURCES: { key: PlacementMessageSource; label: string; hint: string }[] = [
  { key: "request", label: "Approved requests", hint: "When you approve a member's placement request" },
  { key: "manual", label: "Manual activations", hint: "When you activate a placement for a member yourself" },
  { key: "wallet", label: "Wallet reinvests", hint: "When a member reinvests from their own wallet" },
  { key: "event", label: "Event slots", hint: "When a member's event slot placement starts" },
];
const TAGS: { tag: string; label: string }[] = [
  { tag: "{name}", label: "first name" },
  { tag: "{amount}", label: "amount" },
  { tag: "{plan}", label: "plan ID" },
  { tag: "{term}", label: "term" },
];
const SAMPLE = { name: "Andreanne", plan: "IC-VA8L9", term: "3 months", amount: 1000 };
const fill = (text: string) =>
  text
    .replace(/\{\{?\s*name\s*\}?\}/gi, SAMPLE.name)
    .replace(/\{\{?\s*plan\s*\}?\}/gi, SAMPLE.plan)
    .replace(/\{\{?\s*term\s*\}?\}/gi, SAMPLE.term)
    .replace(/\{\{?\s*amount\s*\}?\}/gi, formatPHP(SAMPLE.amount))
    .replace(/\{\{?\s*payouts\s*\}?\}/gi, "18");

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" });
const STATE_TEXT: Record<string, string> = { sent: "Sent", off: "Message was off", "source off": "Switched off for this kind", "test account": "Test account · skipped", banned: "Banned · skipped", "no member record": "No member · skipped" };

type LogRow = { id: string; name: string; ids: string[]; amount: number; approvedAt: number; state: string };

/** Start of today, Manila time. */
function manilaDayStart(now = Date.now()): number {
  const MANILA = 8 * 3_600_000;
  return Math.floor((now + MANILA) / 86_400_000) * 86_400_000 - MANILA;
}

/**
 * Admin › Placement requests › Message: the congratulations message that goes
 * from Admin into the member's private chat when their placement becomes
 * active, and today's send log.
 */
export function PlacementMessageCard({ uid }: { uid: string }) {
  const { settings } = useSettings();
  const pm = settings.placementMessage;
  const savedSources = Object.fromEntries(SOURCES.map((s) => [s.key, pm?.sources?.[s.key] !== false])) as Record<PlacementMessageSource, boolean>;
  const saved = { enabled: pm?.enabled !== false, text: pm?.text || DEFAULT_PLACEMENT_MESSAGE };
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<PlacementMessageSource, boolean> | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const on = enabled ?? saved.enabled;
  const body = text ?? saved.text;
  const src = sources ?? savedSources;
  const dirty = on !== saved.enabled || body !== saved.text || SOURCES.some((s) => src[s.key] !== savedSources[s.key]);

  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [logErr, setLogErr] = useState<string | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    const q = query(collection(db, "placement_message_log"), where("at", ">=", manilaDayStart()), orderBy("at", "desc"));
    return onSnapshot(
      q,
      (s) => setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LogRow, "id">) }))),
      () => setLogErr("Could not load today's list."),
    );
  }, []);

  function addTag(tag: string) {
    const el = area.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    setText(body.slice(0, start) + tag + body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + tag.length, start + tag.length);
    });
  }

  async function save() {
    const { db } = getFirebase();
    if (!db) return;
    if (on && body.trim().length < 10) return setMsg({ ok: false, text: "Write the message first." });
    setSaving(true);
    setMsg(null);
    try {
      await saveSettings(db, { placementMessage: { enabled: on, text: body.trim().slice(0, 900), sources: src } }, uid);
      setEnabled(null);
      setText(null);
      setSources(null);
      setMsg({ ok: true, text: on ? "Saved. Every placement that becomes active from now on gets this message." : "Saved. No message is sent until you switch it back on." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save. Try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Card className="mb-3">
        <CardHeader
          title="Placement approved message"
          subtitle="Goes from Admin into the member's private chat when their placement becomes active."
          right={
            <button
              type="button"
              onClick={() => setEnabled(!on)}
              aria-pressed={on}
              className={cn("px-3 py-1 rounded-full text-[10px] font-medium border transition", on ? "bg-green/15 text-green border-green/40" : "bg-white/5 text-text-muted border-border")}
            >
              {on ? "On" : "Off"}
            </button>
          }
        />
        <div className={cn("grid grid-cols-1 lg:grid-cols-2 gap-3", !on && "opacity-60")}>
          <div className="flex flex-col gap-1">
            <label htmlFor="pm-text" className="text-[11px] font-medium text-text">
              Message <span className="font-normal text-text-subtle">· tap a tag to add it</span>
            </label>
            <textarea
              id="pm-text"
              ref={area}
              value={body}
              maxLength={900}
              rows={7}
              disabled={!on}
              onChange={(e) => setText(e.target.value)}
              placeholder={DEFAULT_PLACEMENT_MESSAGE}
              className="w-full bg-canvas border border-border rounded-xl px-3 py-2 text-[12px] leading-relaxed text-text focus:outline-none focus:border-gold resize-y"
            />
            <div className="flex flex-wrap gap-1.5 mt-1">
              {TAGS.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  disabled={!on}
                  onClick={() => addTag(t.tag)}
                  title={t.label}
                  className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/5 border border-border text-text-muted hover:border-gold hover:text-text"
                >
                  {t.tag}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[11px] font-medium text-text m-0 mb-1">How it reads</p>
            <div className="rounded-xl border border-border bg-canvas px-4 py-3 text-[12px] leading-relaxed text-text whitespace-pre-line">{fill(body || DEFAULT_PLACEMENT_MESSAGE)}</div>
          </div>
        </div>

        <div className={cn("mt-3 border-t border-border", !on && "opacity-60")}>
          {SOURCES.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-3 py-2.5 border-b border-border">
              <div>
                <p className="text-[12px] font-medium text-text m-0">{s.label}</p>
                <p className="text-[11px] text-text-muted m-0">{s.hint}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={src[s.key]}
                aria-label={s.label}
                disabled={!on}
                onClick={() => setSources({ ...src, [s.key]: !src[s.key] })}
                className={cn("relative w-10 h-6 rounded-full transition shrink-0", src[s.key] ? "bg-green" : "bg-white/15")}
              >
                <span className={cn("absolute top-1 left-1 w-4 h-4 rounded-full bg-white transition-transform", src[s.key] && "translate-x-4")} />
              </button>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 mt-3">
          <button onClick={save} disabled={!dirty || saving} className="px-4 py-2 bg-gold text-gold-dark rounded-lg text-[12px] font-medium disabled:opacity-40">
            {saving ? "Saving…" : "Save"}
          </button>
          {dirty && !saving && (
            <button onClick={() => { setEnabled(null); setText(null); setSources(null); setMsg(null); }} className="text-[11px] text-text-muted hover:text-text">
              Discard
            </button>
          )}
          {body !== DEFAULT_PLACEMENT_MESSAGE && on && (
            <button onClick={() => setText(DEFAULT_PLACEMENT_MESSAGE)} className="text-[11px] text-text-muted hover:text-text">
              Use the suggested text
            </button>
          )}
          {msg && <span className={cn("text-[11px]", msg.ok ? "text-green" : "text-red")}>{msg.text}</span>}
        </div>
        <p className="text-[10px] text-text-subtle m-0 mt-2">
          {"{name}"} becomes the member&rsquo;s first name, {"{plan}"} the plan ID, {"{term}"} the term (like 3 months) and {"{amount}"} the amount. If a member gets several placements approved within a few seconds, they get one message that lists them all. Test accounts and banned members are skipped.
        </p>
      </Card>

      <Card className="mb-3">
        <CardHeader title="Today's approved" subtitle="Who got the message today (Manila time)" />
        {logErr ? (
          <p className="text-[11px] text-red m-0">{logErr}</p>
        ) : rows === null ? (
          <p className="text-[11px] text-text-muted m-0">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-[11px] text-text-muted m-0">No placements approved yet today.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left text-text-muted text-[11px]">
                  <th className="font-medium py-1.5 pr-3">Member</th>
                  <th className="font-medium py-1.5 pr-3">Plan</th>
                  <th className="font-medium py-1.5 pr-3 text-right">Amount</th>
                  <th className="font-medium py-1.5 pr-3">Approved</th>
                  <th className="font-medium py-1.5">Message</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="py-2 pr-3 text-text">{r.name}</td>
                    <td className="py-2 pr-3 font-mono text-text-muted">{r.ids.join(", ")}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums text-right">{formatPHP(r.amount)}</td>
                    <td className="py-2 pr-3 text-text-muted">{fmtTime(r.approvedAt)}</td>
                    <td className="py-2">
                      <span className={cn("text-[10px] px-2 py-0.5 rounded-full", r.state === "sent" ? "bg-green/15 text-green" : "bg-white/5 text-text-muted")}>
                        {STATE_TEXT[r.state] ?? r.state}
                        {r.state === "sent" && r.ids.length > 1 ? " · 1 message" : ""}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
