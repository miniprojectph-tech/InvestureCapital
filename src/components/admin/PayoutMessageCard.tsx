"use client";

import { useCallback, useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { Modal } from "@/components/Modal";
import { cn, formatPHP } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings, DEFAULT_PAYOUT_MESSAGE } from "@/lib/settings";

type Row = { id: string; uid: string; name: string; amount: number; releasedAt: number; state: string; sentAt?: number };
type TodayResult = { enabled: boolean; day: number; rows: Row[]; sentNow?: number };

const fill = (text: string, name: string, amount: number) =>
  text.replace(/\{\{?\s*name\s*\}?\}/gi, name).replace(/\{\{?\s*amount\s*\}?\}/gi, formatPHP(amount));
const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" });
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric" });
const STATE_TEXT: Record<string, string> = { waiting: "Not sent", "old record": "Old record · skipped", "test account": "Test account · skipped", banned: "Banned · skipped", "no member record": "No member · skipped" };

async function callToday(send: boolean): Promise<TodayResult> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected.");
  const r = await httpsCallable<{ send: boolean }, TodayResult>(functions, "adminPayoutMessageToday", { timeout: 300_000 })({ send });
  return r.data;
}

/**
 * Admin › Withdrawals › Message: the "payout sent" message that goes from Admin
 * into the member's private chat when their withdrawal is marked released,
 * and a one-time send for payouts released earlier today.
 */
export function PayoutMessageCard({ uid }: { uid: string }) {
  const { settings } = useSettings();
  const saved = { enabled: settings.payoutMessage?.enabled !== false, text: settings.payoutMessage?.text || DEFAULT_PAYOUT_MESSAGE };
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const on = enabled ?? saved.enabled;
  const body = text ?? saved.text;
  const dirty = on !== saved.enabled || body !== saved.text;

  const [today, setToday] = useState<TodayResult | null>(null);
  const [loadingToday, setLoadingToday] = useState(true);
  const [todayErr, setTodayErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentNote, setSentNote] = useState<string | null>(null);

  const loadErr = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not load today's list.");
  const loadToday = useCallback(async () => {
    setLoadingToday(true); setTodayErr(null);
    try { setToday(await callToday(false)); } catch (e) { setTodayErr(loadErr(e)); } finally { setLoadingToday(false); }
  }, []);
  useEffect(() => {
    let live = true;
    callToday(false)
      .then((r) => { if (live) setToday(r); })
      .catch((e) => { if (live) setTodayErr(loadErr(e)); })
      .finally(() => { if (live) setLoadingToday(false); });
    return () => { live = false; };
  }, []);

  async function save() {
    const { db } = getFirebase();
    if (!db) return;
    if (on && body.trim().length < 10) return setMsg({ ok: false, text: "Write the message first." });
    setSaving(true); setMsg(null);
    try {
      await saveSettings(db, { payoutMessage: { enabled: on, text: body.trim().slice(0, 900) } }, uid);
      setEnabled(null); setText(null);
      setMsg({ ok: true, text: on ? "Saved. Every payout you mark released from now on gets this message." : "Saved. No message is sent until you switch it back on." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save. Try again." });
    } finally { setSaving(false); }
  }

  async function sendToday() {
    setSending(true); setTodayErr(null);
    try {
      const r = await callToday(true);
      setToday(r);
      setSentNote(`Sent to ${r.sentNow ?? 0} member${r.sentNow === 1 ? "" : "s"}.`);
      setConfirm(false);
    } catch (e) {
      setTodayErr(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not send. Try again.");
      setConfirm(false);
    } finally { setSending(false); }
  }

  const rows = today?.rows ?? [];
  const waiting = rows.filter((r) => r.state === "waiting");
  const waitingMembers = new Set(waiting.map((r) => r.uid)).size;

  return (
    <>
      <Card className="mb-3">
        <CardHeader
          title="Payout sent message"
          subtitle="Goes from Admin into the member's private chat when you mark their withdrawal released."
          right={
            <button type="button" onClick={() => setEnabled(!on)} aria-pressed={on} className={cn("px-3 py-1 rounded-full text-[10px] font-medium border transition", on ? "bg-green/15 border-green/40 text-green" : "bg-canvas border-border text-text-muted")}>
              {on ? "On" : "Off"}
            </button>
          }
        />
        <div className={cn("grid grid-cols-1 lg:grid-cols-2 gap-3", !on && "opacity-60")}>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-text">Message <span className="font-normal text-text-subtle">· optional: {"{name}"} for their first name, {"{amount}"} for the payout</span></span>
            <textarea value={body} maxLength={900} rows={6} disabled={!on} onChange={(e) => setText(e.target.value)} placeholder={DEFAULT_PAYOUT_MESSAGE} className="w-full bg-canvas border border-border rounded-lg px-3 py-2 text-[12px] text-text outline-none focus:border-gold/40 resize-y leading-relaxed" />
          </label>
          <div>
            <p className="text-[11px] font-medium text-text m-0 mb-1">How it reads</p>
            <div className="rounded-xl border border-border bg-canvas px-4 py-3 text-[12px] leading-relaxed text-text whitespace-pre-line">{fill(body || DEFAULT_PAYOUT_MESSAGE, "Maria", 2500)}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-3">
          <button onClick={save} disabled={!dirty || saving} className="px-4 py-2 bg-gold text-gold-dark rounded-lg text-[12px] font-medium disabled:opacity-40">{saving ? "Saving…" : "Save"}</button>
          {dirty && !saving && <button onClick={() => { setEnabled(null); setText(null); setMsg(null); }} className="text-[11px] text-text-muted hover:text-text">Discard</button>}
          {body !== DEFAULT_PAYOUT_MESSAGE && on && <button onClick={() => setText(DEFAULT_PAYOUT_MESSAGE)} className="text-[11px] text-text-muted hover:text-text">Use the original message</button>}
          {msg && <span className={cn("text-[11px]", msg.ok ? "text-green" : "text-red")}>{msg.text}</span>}
        </div>
        <p className="text-[10px] text-text-subtle m-0 mt-2">{"{name}"} becomes the member’s first name and {"{amount}"} the payout. A member with several payouts released together gets one message with the total. Not sent for test accounts or banned members. The member still gets the usual “Withdrawal released” notification.</p>
      </Card>

      <Card className="mb-3">
        <CardHeader
          title="Today's released"
          subtitle={`${today ? fmtDay(today.day) : "Today"} (Manila). Payouts released before this message existed, or while it was off, can get it here.`}
          right={
            <button type="button" onClick={() => void loadToday()} disabled={loadingToday} className="text-[11px] text-text-muted hover:text-text flex items-center gap-1">
              <RefreshCw className={cn("w-3 h-3", loadingToday && "animate-spin")} /> Refresh
            </button>
          }
        />
        {loadingToday && !today ? (
          <p className="text-[12px] text-text-muted m-0 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>
        ) : todayErr && !today ? null : rows.length === 0 ? (
          <p className="text-[12px] text-text-muted m-0">No payouts released yet today.</p>
        ) : (
          <div className="flex flex-col">
            {rows.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 py-2 border-b border-border last:border-b-0 text-[12px]">
                <span className={cn("truncate", r.state !== "waiting" && "text-text-muted")}>
                  {r.name} <span className="text-text-subtle">· {formatPHP(r.amount)} · released {fmtTime(r.releasedAt)}</span>
                </span>
                <span className={cn("shrink-0 text-[10px] px-2 py-0.5 rounded-full", r.state === "sent" ? "bg-green/15 text-green" : r.state === "waiting" ? "bg-gold/15 text-gold" : "bg-canvas text-text-subtle border border-border")}>
                  {r.state === "sent" ? `Sent${r.sentAt ? ` ${fmtTime(r.sentAt)}` : ""}` : STATE_TEXT[r.state] ?? r.state}
                </span>
              </div>
            ))}
          </div>
        )}
        {todayErr && <p className="text-[11px] text-red m-0 mt-2">{todayErr}</p>}
        {sentNote && <p className="text-[11px] text-green m-0 mt-2">{sentNote}</p>}
        {waiting.length > 0 && (
          <button type="button" onClick={() => { if (!saved.enabled) return setTodayErr("Switch the message on and save first."); setConfirm(true); }} className="mt-3 w-full py-2.5 rounded-lg border border-green/50 text-green text-[12px] font-medium hover:bg-green/10 flex items-center justify-center gap-1.5">
            <Send className="w-3.5 h-3.5" /> Send to today&apos;s released ({waitingMembers} member{waitingMembers === 1 ? "" : "s"})
          </button>
        )}
      </Card>

      <Modal open={confirm} onClose={() => !sending && setConfirm(false)} title={`Send to ${waitingMembers} member${waitingMembers === 1 ? "" : "s"}?`}>
        <div className="flex flex-col gap-3">
          <p className="text-[12px] m-0">The message goes from Admin into each member&apos;s private chat: {waiting.length} payout{waiting.length === 1 ? "" : "s"}, {waitingMembers} member{waitingMembers === 1 ? "" : "s"}. A member’s payouts released together are added up into one message.</p>
          <div className="max-h-[40vh] overflow-y-auto flex flex-col gap-1">
            {waiting.map((r) => <p key={r.id} className="m-0 text-[12px] flex justify-between gap-2"><span className="truncate">{r.name}</span><span className="font-mono shrink-0">{formatPHP(r.amount)}</span></p>)}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => setConfirm(false)} disabled={sending} className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted">Not yet</button>
            <button type="button" onClick={() => void sendToday()} disabled={sending} className="flex-1 py-2.5 rounded-lg bg-green/20 text-green text-[12px] font-medium disabled:opacity-60 flex items-center justify-center gap-1.5">
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Send
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
