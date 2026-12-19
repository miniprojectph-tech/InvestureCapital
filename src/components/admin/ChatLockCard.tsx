"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { cn } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings, chatLockOf, DEFAULT_COMMUNITY, DEFAULT_CHAT_LOCK_TEXT, type ChatLockConfig, type CommunityConfig } from "@/lib/settings";
import { adminChatLockStats, useTeamLeaders, type ChatLockStats } from "@/lib/community";

function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className={cn("relative w-10 h-[22px] rounded-full shrink-0 transition", on ? "bg-green" : "bg-[#2a3557]")}>
      <span className={cn("absolute top-[3px] w-4 h-4 rounded-full bg-white transition-all", on ? "left-[21px]" : "left-[3px]")} />
    </button>
  );
}

/**
 * Admin › Community › Chat lock. Members with no plan can read and react but
 * can't post in the Community Room or the other rooms; tapping the message box
 * shows a pop-up with Chat with Admin and (optionally) chosen Team Leaders.
 * Saved to settings/platform.community.chatLock; the server mirrors on/mode/
 * reactions to the chat rules.
 */
export function ChatLockCard({ uid, enabled }: { uid: string; enabled: boolean }) {
  const { settings } = useSettings();
  const community: CommunityConfig = { ...DEFAULT_COMMUNITY, ...(settings.community ?? {}) };
  const saved = chatLockOf(community);
  const [draft, setDraft] = useState<ChatLockConfig | null>(null);
  const cfg = draft ?? saved;
  const dirty = draft !== null;
  const leaders = useTeamLeaders(enabled);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [stats, setStats] = useState<ChatLockStats | null>(null);
  const [counting, setCounting] = useState(false);
  const [countErr, setCountErr] = useState<string | null>(null);

  const edit = (p: Partial<ChatLockConfig>) => { setDraft({ ...cfg, ...p }); setMsg(null); };

  const count = useCallback(async () => {
    setCounting(true);
    setCountErr(null);
    try { setStats(await adminChatLockStats()); }
    catch (e) { setCountErr(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not count members."); }
    finally { setCounting(false); }
  }, []);
  useEffect(() => {
    let live = true;
    adminChatLockStats().then((s) => { if (live) setStats(s); }).catch((e) => { if (live) setCountErr(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not count members."); });
    return () => { live = false; };
  }, []);

  async function save() {
    const { db } = getFirebase();
    if (!db || !draft) return;
    setBusy(true);
    setMsg(null);
    try {
      const clean: ChatLockConfig = { ...draft, text: draft.text.trim().slice(0, 400) || DEFAULT_CHAT_LOCK_TEXT, tls: draft.tls.filter((t) => leaders.some((l) => l.uid === t)) };
      await saveSettings(db, { community: { ...community, chatLock: clean } }, uid);
      setDraft(null);
      setMsg({ ok: true, text: clean.on ? "Saved. The chat lock is on." : "Saved. The chat lock is off." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const canChat = stats ? (cfg.mode === "active" ? stats.active : stats.ever) : null;
  const row = "flex items-center justify-between gap-3 py-3 border-t border-border";

  return (
    <Card className="mb-3 max-w-[720px]">
      <CardHeader title="Chat lock for members with no plan yet" subtitle="Stops new accounts from posting until they activate a plan. They can still read the community and message Admin. Admins, moderators and Team Leaders are never locked." />

      <div className={row}>
        <div><p className="text-[13px] font-medium m-0">Lock the chat</p><p className="text-[11px] text-text-subtle m-0">Turn off anytime, for example during a promo</p></div>
        <Switch on={cfg.on} onClick={() => edit({ on: !cfg.on })} label="Lock the chat" />
      </div>

      <div className="py-3 border-t border-border">
        <p className="text-[13px] font-medium m-0">Who can chat</p>
        <div className="flex bg-canvas border border-border rounded-lg p-0.5 gap-0.5 mt-2 max-w-[440px]" role="radiogroup" aria-label="Who can chat">
          {([["ever", "Ever had a plan (recommended)"], ["active", "Active plan now"]] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={cfg.mode === v} onClick={() => edit({ mode: v })}
              className={cn("flex-1 px-2 py-1.5 rounded-md text-[12px]", cfg.mode === v ? "bg-white/10 text-text" : "text-text-muted")}>{l}</button>
          ))}
        </div>
        <p className="text-[11px] text-text-subtle m-0 mt-1.5">
          {cfg.mode === "ever"
            ? "Members whose plans have finished can still chat. Payments still waiting for approval don't count."
            : "Only members with a plan running right now can chat. Members whose plans finished are locked too."}
        </p>
      </div>

      <div className={row}>
        <div><p className="text-[13px] font-medium m-0">Allow reactions</p><p className="text-[11px] text-text-subtle m-0">❤️ 👍 on messages, even while locked</p></div>
        <Switch on={cfg.reactions} onClick={() => edit({ reactions: !cfg.reactions })} label="Allow reactions" />
      </div>

      <div className={row}>
        <div><p className="text-[13px] font-medium m-0">Let them chat with Team Leaders</p><p className="text-[11px] text-text-subtle m-0">{cfg.tlOn ? "On: the pop-up lists the Team Leaders ticked below" : "Off: the pop-up shows Chat with Admin only"}</p></div>
        <Switch on={cfg.tlOn} onClick={() => edit({ tlOn: !cfg.tlOn })} label="Let them chat with Team Leaders" />
      </div>

      <div className={cn("py-3 border-t border-border", !cfg.tlOn && "opacity-40 pointer-events-none")}>
        <p className="text-[13px] font-medium m-0">Team Leaders shown in the pop-up</p>
        <p className="text-[11px] text-text-subtle m-0">Members can start a private chat with these. Their own Team Leader is listed first when they have one.</p>
        {leaders.length === 0 ? (
          <p className="text-[12px] text-text-muted m-0 mt-2">No Team Leaders yet. Add them in Moderators &amp; leaders.</p>
        ) : (
          <div className="grid sm:grid-cols-2 gap-x-4 mt-1.5">
            {leaders.map((l) => (
              <label key={l.uid} className="flex items-center gap-2.5 py-1.5 text-[13px] cursor-pointer">
                <input type="checkbox" className="w-4 h-4 accent-[#2DD4BF]" checked={cfg.tls.includes(l.uid)}
                  onChange={(e) => edit({ tls: e.target.checked ? [...cfg.tls, l.uid] : cfg.tls.filter((t) => t !== l.uid) })} />
                {l.name}
              </label>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2.5 py-1.5 text-[13px] cursor-pointer mt-1">
          <input type="checkbox" className="w-4 h-4 accent-[#2DD4BF]" checked={cfg.ownTl} onChange={(e) => edit({ ownTl: e.target.checked })} />
          Also show the member&rsquo;s own Team Leader <span className="text-[11px] text-text-subtle">(nearest Team Leader above them, even if not ticked)</span>
        </label>
      </div>

      <div className="py-3 border-t border-border">
        <p className="text-[13px] font-medium m-0">Pop-up text</p>
        <textarea value={cfg.text} onChange={(e) => edit({ text: e.target.value.slice(0, 400) })} rows={3}
          className="w-full mt-2 bg-canvas border border-border rounded-lg px-3 py-2 text-[13px] text-text outline-none focus:border-gold/40 resize-y" aria-label="Pop-up text" />
        <button type="button" onClick={() => edit({ text: DEFAULT_CHAT_LOCK_TEXT })} className="text-[11px] text-gold hover:underline">Use the suggested text</button>
      </div>

      <div className="py-3 border-t border-border">
        <div className="flex items-center gap-2">
          <p className="text-[13px] font-medium m-0">Members right now</p>
          <button type="button" onClick={count} disabled={counting} className="ml-auto text-[11px] text-text-muted hover:text-text flex items-center gap-1"><RefreshCw className={cn("w-3 h-3", counting && "animate-spin")} /> Recount</button>
        </div>
        {countErr ? <p className="text-[11px] text-red m-0 mt-1">{countErr}</p> : (
          <div className="grid grid-cols-2 gap-2 mt-2 max-w-[440px]">
            <div className="bg-canvas border border-border rounded-lg px-3 py-2"><p className="text-[10px] uppercase tracking-wider text-text-muted m-0">Can chat</p><p className="text-[17px] font-semibold m-0 tabular-nums">{canChat === null ? "…" : canChat.toLocaleString()}</p></div>
            <div className="bg-canvas border border-border rounded-lg px-3 py-2"><p className="text-[10px] uppercase tracking-wider text-text-muted m-0">Locked when on</p><p className="text-[17px] font-semibold m-0 tabular-nums">{canChat === null || !stats ? "…" : (stats.total - canChat).toLocaleString()}</p></div>
          </div>
        )}
        <p className="text-[10px] text-text-subtle m-0 mt-1.5">Members only (admins not counted). Team Leaders and moderators with no plan are counted as locked here but can always chat.</p>
      </div>

      <div className="flex items-center gap-2 pt-3 border-t border-border">
        {msg && <span className={cn("text-[11px]", msg.ok ? "text-green" : "text-red")}>{msg.text}</span>}
        <button type="button" onClick={() => { setDraft(null); setMsg(null); }} disabled={!dirty || busy} className="ml-auto px-3 py-1.5 rounded-lg text-[12px] border border-border text-text-muted disabled:opacity-40">Discard</button>
        <button type="button" onClick={save} disabled={!dirty || busy} className="px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-gold text-gold-dark disabled:opacity-40 flex items-center gap-1.5">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save</button>
      </div>
    </Card>
  );
}
