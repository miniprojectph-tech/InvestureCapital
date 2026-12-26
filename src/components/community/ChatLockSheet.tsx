"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MessageCircle } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { chatLockOptions, startTlChat, type ChatLockTl } from "@/lib/community";
import { friendlyError } from "@/lib/errors";

/**
 * Chat lock pop-up: shown when a member with no plan tries to type, reply or
 * attach in a room. Offers the Admin chat and, if the admin switched it on,
 * private chats with chosen Team Leaders (their own Team Leader first).
 */
export function ChatLockSheet({ open, onClose, text, tlOn, onAdmin, onTl }: {
  open: boolean;
  onClose: () => void;
  text: string;
  tlOn: boolean;
  onAdmin: () => void;
  /** Called after the private chat exists; open it. */
  onTl: (tlUid: string) => void;
}) {
  const [tls, setTls] = useState<ChatLockTl[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !tlOn || tls !== null) return;
    let live = true;
    chatLockOptions().then((t) => { if (live) setTls(t); }).catch(() => { if (live) setTls([]); });
    return () => { live = false; };
  }, [open, tlOn, tls]);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);

  if (!open) return null;

  async function chatTl(uid: string) {
    setBusy(uid);
    setErr(null);
    try {
      await startTlChat(uid);
      onTl(uid);
    } catch (e) {
      setErr(friendlyError(e, "Could not open the chat. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="fixed inset-0 z-[90] bg-[rgba(5,8,18,.72)] flex items-end sm:items-center justify-center" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="chatlock-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[380px] max-h-[90dvh] overflow-auto bg-[#161f3a] border-t sm:border border-border rounded-t-[20px] sm:rounded-[20px] px-5 pt-6 pb-[max(20px,env(safe-area-inset-bottom))] text-center"
      >
        <div className="w-14 h-14 rounded-full mx-auto mb-3 grid place-items-center bg-[radial-gradient(circle_at_35%_30%,#ffe3a3,#F5C66B_45%,#b8862a)] shadow-[0_8px_26px_rgba(245,198,107,.3)]">
          <MessageCircle className="w-6 h-6 text-[#3a2600]" strokeWidth={2.2} />
        </div>
        <h3 id="chatlock-title" className="text-[17px] font-bold m-0 mb-1.5">Join the conversation</h3>
        <p className="text-[13px] text-text-muted m-0 whitespace-pre-line">{text}</p>

        <button type="button" onClick={onAdmin} className="w-full mt-4 py-3 rounded-xl bg-blue text-white text-[14px] font-semibold">Chat with Admin</button>

        {tlOn && (tls === null || tls.length > 0) && (
          <div className="mt-3.5 text-left">
            <p className="text-[11px] uppercase tracking-[0.08em] font-bold text-text-muted m-0">Or chat with a Team Leader</p>
            {tls === null ? (
              <p className="text-[12px] text-text-subtle m-0 mt-2 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>
            ) : tls.map((t) => (
              <button
                key={t.uid}
                type="button"
                onClick={() => chatTl(t.uid)}
                disabled={busy !== null}
                className="w-full mt-1.5 flex items-center gap-2.5 px-2.5 py-2 rounded-xl border border-border bg-[#111a33] hover:border-[#2DD4BF] text-left disabled:opacity-60"
              >
                <Avatar src={t.photo} name={t.name} id={t.uid} size={32} ring="ring-1 ring-[#5CE0D2]/40" />
                <span className="min-w-0 flex-1">
                  <span className="text-[13px] font-semibold text-text flex items-center gap-1.5 truncate">
                    {t.name}
                    <span className="text-[8px] font-bold tracking-[0.06em] text-[#5CE0D2] bg-[#5CE0D2]/15 border border-[#5CE0D2]/40 px-1.5 py-px rounded-full shrink-0">Team Leader</span>
                  </span>
                  <span className="block text-[11px] text-text-muted">{t.own ? "Your inviter's Team Leader" : "Private chat"}</span>
                </span>
                {busy === t.uid && <Loader2 className="w-4 h-4 animate-spin text-text-muted shrink-0" />}
              </button>
            ))}
            {err && <p className="text-[11px] text-red m-0 mt-1.5">{err}</p>}
          </div>
        )}

        <Link href="/plans" className="block w-full mt-3.5 py-3 rounded-xl bg-[rgba(245,198,107,.14)] text-[#F5C66B] text-[14px] font-semibold">Activate a plan</Link>
        <button type="button" onClick={onClose} className="w-full mt-1 py-2.5 text-[13px] text-text-muted">Maybe later</button>
      </div>
    </div>
  );
}
