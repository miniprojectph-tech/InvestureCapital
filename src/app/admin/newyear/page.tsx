"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowUpRight, CheckCircle2, Loader2, Lock, Plus, Save, Trash2, Unlock } from "lucide-react";
import { doc, getDoc } from "firebase/firestore";
import { TopHeader } from "@/components/TopHeader";
import { AdminTabs, useHashTab } from "@/components/admin/AdminTabs";
import { Card } from "@/components/Card";
import { NyMusicCard } from "@/components/admin/NyMusicCard";
import { NyPlayersTab } from "@/components/admin/NyPlayersTab";
import { NyRushTab } from "@/components/admin/NyRushTab";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { useSettings, saveSettings } from "@/lib/settings";
import { useNow } from "@/lib/compplan";
import {
  DIGITS, SPOTS, SONGS, cleanNewYear, manilaDate, roundPhase, useNyAdminDoc, useNyRecentRounds, useNyRound, useNyRush, useNyWinners, loadNyPlayers, NEED,
  adminNySaveSchedule, adminNyStartNow, adminNyEndRound, adminNySetGift, adminNyAddWinner, adminNyAddWinnerPreview, type NyAddWinnerPreview, adminNyLockGifts, adminNyClearTest, adminNyRevealTest,
  type NyConfig, type NyMode, type NyTime, type NyWinner, type NyPlayer,
} from "@/lib/newyear";

type Tab = "game" | "rush" | "music" | "players" | "winners" | "rounds";
const TAB_IDS: Tab[] = ["game", "rush", "music", "players", "winners", "rounds"];
const MODES: { id: NyMode; label: string; hint: string }[] = [
  { id: "off", label: "Off", hint: "Nobody sees Pop 2027." },
  { id: "admins", label: "Admins only (test)", hint: "Only admins see the rounds and the board, starting now; the dates are ignored. Clear the test data before going live." },
  { id: "everyone", label: "Everyone", hint: "Rounds run for every member between the dates; the reveal plays at the reveal time." },
];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "") || "Something went wrong. Try again.";
const input = "bg-canvas border border-border rounded-md px-3 py-2 text-[13px] text-text outline-none focus:border-[#F5C66B]/50";
const when = (ms: number) => new Date(ms).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const hm12 = (hm: string) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const toManila = (ms: number) => { const d = new Date(ms + 8 * 3_600_000).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };
const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
type Stats = { players?: number; shots?: number; pops?: number; completed?: number; spots?: number; rounds?: number; trades?: number; digits?: Record<string, number> };

export default function AdminNewYearPage() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const [tab, setTab] = useHashTab<Tab>(TAB_IDS, "game");
  const stored = useMemo(() => cleanNewYear(settings.newYear), [settings.newYear]);
  const [draft, setDraft] = useState<NyConfig | null>(null);
  const cfg = draft ?? stored;
  const { data: sched, loaded: schedLoaded } = useNyAdminDoc<{ times?: NyTime[] }>("schedule");
  const storedTimes = useMemo(() => (sched?.times ?? []) as NyTime[], [sched]);
  const [timesDraft, setTimesDraft] = useState<NyTime[] | null>(null);
  const times = timesDraft ?? storedTimes;
  const { data: stats } = useNyAdminDoc<Stats>("stats");
  const winners = useNyWinners();
  const rush = useNyRush("rush", true);
  const now = useNow(30_000);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const timesDirty = timesDraft !== null && JSON.stringify(timesDraft) !== JSON.stringify(storedTimes);
  const dirty = (draft !== null && JSON.stringify(draft) !== JSON.stringify(stored)) || timesDirty;
  const mixTotal = cfg.mix["2"] + cfg.mix["0"] + cfg.mix["7"];
  const edit = (p: Partial<NyConfig>) => { setMsg(null); setDraft({ ...cfg, ...p }); };
  const reveal = toManila(cfg.revealAt);

  const save = async () => {
    if (cfg.endDate < cfg.startDate) { setMsg({ ok: false, text: "The end date must be on or after the start date." }); return; }
    if (mixTotal <= 0) { setMsg({ ok: false, text: "The balloon mix needs at least one digit above 0%." }); return; }
    if (times.some((t) => !t.at) || new Set(times.map((t) => t.at)).size !== times.length) { setMsg({ ok: false, text: "Check the round times: pick a time for each, and make each one different." }); return; }
    const { db } = getFirebase();
    if (!db || !user) return;
    setSaving(true); setMsg(null);
    try {
      if (timesDirty) await adminNySaveSchedule(times);
      if (draft) await saveSettings(db, { newYear: cfg }, user.uid);
      setDraft(null); setTimesDraft(null);
      setMsg({ ok: true, text: "Saved" });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setSaving(false); }
  };

  const today = manilaDate(now);
  const status = stored.mode === "off" ? "Off" : stored.mode === "admins" ? "Admins only (test)" : now >= stored.revealAt ? "Revealed" : today < stored.startDate ? `Starts ${stored.startDate}` : today > stored.endDate ? "Rounds ended" : "Live for everyone";
  const needGift = winners.filter((w) => !w.gift).length;
  const settingsTab = tab === "game";

  return (
    <div>
      <TopHeader title="New Year" subtitle="Pop 2027: the fireworks show, balloon rounds, 10 lucky spots and the mystery gift reveal" />
      <AdminTabs
        tabs={[
          { id: "game" as Tab, label: "Game", hint: status, hintTone: stored.mode === "off" ? "muted" : "ok" },
          { id: "rush" as Tab, label: "Last-chance rush", hint: rush?.status === "on" ? (now < rush.startAt ? "countdown" : "running") : rush?.status === "filled" ? "filled" : null, hintTone: "ok" },
          { id: "music" as Tab, label: "Show music", count: stored.songs.length },
          { id: "players" as Tab, label: "Players", count: stats?.players ?? 0 },
          { id: "winners" as Tab, label: "Winners and gifts", count: winners.length, attention: needGift > 0, hint: needGift ? `${needGift} need a gift` : null, hintTone: "warn" },
          { id: "rounds" as Tab, label: "Rounds", count: stats?.rounds ?? 0 },
        ]}
        value={tab}
        onChange={(t) => { setTab(t); setMsg(null); }}
        right={settingsTab ? (
          <>
            {msg && <span className={cn("text-[11px] flex items-center gap-1", msg.ok ? "text-green" : "text-red")}>{msg.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}{msg.text}</span>}
            {dirty && !msg && <span className="text-[10px] px-2 py-1 rounded-full bg-[#F5C66B]/10 border border-[#F5C66B]/30 text-[#F5C66B]">Unsaved changes</span>}
            <button onClick={save} disabled={saving || !dirty} className="h-8 px-3 rounded-lg bg-green text-[#052418] text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save
            </button>
          </>
        ) : null}
      />

      <div className="p-4 lg:p-6 flex flex-col gap-4 max-w-[1100px]">
        {tab === "game" && (
          <>
            <div className="grid lg:grid-cols-2 gap-4">
              <Card>
                <p className="m-0 text-[14px] font-semibold text-text">Status</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  {MODES.map((m) => (
                    <button key={m.id} type="button" onClick={() => edit({ mode: m.id })} className={cn("px-3 py-1.5 rounded-full border text-[12px]", cfg.mode === m.id ? "border-[#F5C66B]/60 bg-[#F5C66B]/10 text-[#F5C66B]" : "border-border text-text-muted")}>{m.label}</button>
                  ))}
                </div>
                <p className="m-0 mt-1.5 text-[11px] text-text-subtle">{MODES.find((m) => m.id === cfg.mode)?.hint}</p>
                <div className="grid grid-cols-2 gap-3 mt-4">
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">First day of rounds<input type="date" className={input} value={cfg.startDate} onChange={(e) => edit({ startDate: e.target.value })} /></label>
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Last day of rounds<input type="date" className={input} value={cfg.endDate} onChange={(e) => edit({ endDate: e.target.value })} /></label>
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Reveal date<input type="date" className={input} value={reveal.date} onChange={(e) => edit({ revealAt: Date.parse(`${e.target.value}T${reveal.time}:00+08:00`) })} /></label>
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Reveal time (Manila)<input type="time" className={input} value={reveal.time} onChange={(e) => edit({ revealAt: Date.parse(`${reveal.date}T${e.target.value}:00+08:00`) })} /></label>
                </div>
                <p className="m-0 mt-1 text-[11px] text-text-subtle">Reveal: {when(cfg.revealAt)}. Rounds stop at the reveal, or as soon as all 10 spots are taken. To fill the spots left near the end, use the Last-chance rush tab.</p>
                <p className="m-0 mt-4 text-[12px] text-text">Who can play</p>
                <div className="flex flex-wrap gap-2 mt-1.5">
                  {([["plan", "Members with an active plan"], ["all", "All members"]] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => edit({ who: id })} className={cn("px-3 py-1.5 rounded-full border text-[12px]", cfg.who === id ? "border-[#F5C66B]/60 bg-[#F5C66B]/10 text-[#F5C66B]" : "border-border text-text-muted")}>{label}</button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-3 mt-4">
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Fireworks per player<input type="number" min={1} max={5} className={input} value={cfg.shots} onChange={(e) => edit({ shots: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })} /></label>
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Countdown (seconds)<input type="number" min={5} max={60} className={input} value={cfg.countdown} onChange={(e) => edit({ countdown: Math.max(5, Math.min(60, Number(e.target.value) || 15)) })} /></label>
                  <label className="flex flex-col gap-1 text-[11px] text-text-muted">Play time (seconds)<input type="number" min={10} max={120} className={input} value={cfg.play} onChange={(e) => edit({ play: Math.max(10, Math.min(120, Number(e.target.value) || 30)) })} /></label>
                </div>
                <p className="m-0 mt-1 text-[11px] text-text-subtle">A member&apos;s round ends at their first pop, even with fireworks left.</p>
                <p className="m-0 mt-4 text-[12px] text-text">Balloon mix</p>
                {DIGITS.map((d) => (
                  <div key={d} className="grid grid-cols-[28px_1fr_56px] gap-2 items-center mt-1.5">
                    <span className="font-mono font-extrabold text-[16px] text-[#F5C66B]">{d}</span>
                    <input type="range" min={0} max={100} step={5} value={cfg.mix[d]} onChange={(e) => edit({ mix: { ...cfg.mix, [d]: Number(e.target.value) } })} className="accent-[#F5C66B]" aria-label={`Share of ${d} balloons`} />
                    <span className="text-[12px] text-text tabular-nums text-right">{mixTotal ? Math.round((cfg.mix[d] / mixTotal) * 100) : 0}%</span>
                  </div>
                ))}
                <p className="m-0 mt-1.5 text-[11px] text-text-subtle">Members need two 2s, one 0 and one 7. Fewer 7s means the 10 spots fill more slowly. Members never see these numbers.</p>
                <p className="m-0 mt-4 text-[12px] text-text">Spares</p>
                <label className="flex items-center gap-2.5 mt-1.5 text-[12px] text-text-muted">
                  Spares needed for 1 missing number
                  <input type="number" min={2} max={5} className={cn(input, "w-16")} value={cfg.spareCost} onChange={(e) => edit({ spareCost: Math.max(2, Math.min(5, Number(e.target.value) || 3)) })} />
                  <span className="text-[11px] text-text-subtle">2 to 5</span>
                </label>
                <p className="m-0 mt-1 text-[11px] text-text-subtle">Lower makes finishing easier. Members see the new number right away, in their board and messages.</p>
              </Card>

              <Card>
                <p className="m-0 text-[14px] font-semibold text-text">Round times <span className="text-[11px] font-normal text-text-muted">every day, Manila · admins only</span></p>
                <p className="m-0 text-[11px] text-text-muted">At each time the fireworks show starts in the Community Room; the balloons come when the song ends. Members never see these times.</p>
                {!schedLoaded ? <Loader2 className="w-4 h-4 animate-spin text-text-muted mt-3" /> : (
                  <div className="mt-3 flex flex-col gap-1.5">
                    {times.length === 0 && <p className="m-0 text-[12px] text-text-subtle">No round times yet.</p>}
                    {times.map((t, i) => (
                      <div key={t.id} className="grid grid-cols-[1fr_120px_32px] gap-2 items-center">
                        <input type="time" className={input} value={t.at} onChange={(e) => setTimesDraft(times.map((x, k) => (k === i ? { ...x, at: e.target.value } : x)))} aria-label={`Round ${i + 1} time`} />
                        <label className="flex items-center gap-1.5 text-[11px] text-text-muted"><input type="number" min={3} max={60} className={cn(input, "w-16")} value={t.balloons} onChange={(e) => setTimesDraft(times.map((x, k) => (k === i ? { ...x, balloons: Math.max(3, Math.min(60, Number(e.target.value) || 3)) } : x)))} aria-label={`Round ${i + 1} balloons`} />balloons</label>
                        <button type="button" onClick={() => setTimesDraft(times.filter((_, k) => k !== i))} aria-label={`Remove round ${i + 1}`} className="w-8 h-8 rounded-md flex items-center justify-center text-text-muted hover:text-red"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                    {times.length < 12 && <button type="button" onClick={() => setTimesDraft([...times, { id: newId(), at: "", balloons: 20 }])} className="self-start mt-1 text-[12px] text-green font-semibold inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add a time</button>}
                    <p className="m-0 mt-1 text-[11px] text-text-subtle">Fewer balloons when few members are online (for example 8 at 1:00 AM). {times.filter((t) => t.at).map((t) => hm12(t.at)).join(" · ")}</p>
                  </div>
                )}
              </Card>
            </div>
            <TestCard mode={stored.mode} />
          </>
        )}

        {tab === "rush" && <NyRushTab mode={stored.mode} revealAt={stored.revealAt} winners={winners} />}
        {tab === "music" && <NyMusicCard />}
        {tab === "players" && <NyPlayersTab spareCost={stored.spareCost} />}
        {tab === "winners" && <WinnersTab winners={winners} revealAt={stored.revealAt} mode={stored.mode} />}
        {tab === "rounds" && <RoundsTab stats={stats} />}
      </div>
    </div>
  );
}

function TestCard({ mode }: { mode: NyMode }) {
  const round = useNyRound(true);
  const now = useNow(1000);
  const ph = roundPhase(round, now);
  const [balloons, setBalloons] = useState(18);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (k: string, f: () => Promise<unknown>, ok: string) => {
    setBusy(k); setMsg(null);
    try { await f(); setMsg(ok); } catch (e) { setMsg(errText(e)); } finally { setBusy(null); }
  };
  return (
    <Card>
      <p className="m-0 text-[14px] font-semibold text-text">Try it now</p>
      <p className="m-0 text-[11px] text-text-muted">Start a round right away. &quot;Admins only&quot; rounds are seen only by admins in the Community Room, even when the status is Everyone.</p>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <label className="flex items-center gap-1.5 text-[12px] text-text-muted"><input type="number" min={3} max={60} className={cn(input, "w-16")} value={balloons} onChange={(e) => setBalloons(Math.max(3, Math.min(60, Number(e.target.value) || 3)))} />balloons</label>
        <button type="button" disabled={!!busy || mode === "off"} onClick={() => void run("show", () => adminNyStartNow("admins", balloons, true), "Round started for admins. Open the Community Room.")} className="h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold disabled:opacity-50">{busy === "show" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Admins only · with the show"}</button>
        <button type="button" disabled={!!busy || mode === "off"} onClick={() => void run("quick", () => adminNyStartNow("admins", balloons, false), "Round started for admins (no show).")} className="h-8 px-3 rounded-lg border border-[#F5C66B]/50 text-[#F5C66B] text-[12px] disabled:opacity-50">Admins only · balloons only</button>
        {mode === "everyone" && <button type="button" disabled={!!busy} onClick={() => { if (window.confirm("Start a round for every member now?")) void run("all", () => adminNyStartNow("everyone", balloons, true), "Round started for everyone."); }} className="h-8 px-3 rounded-lg border border-border text-text text-[12px] disabled:opacity-50">Everyone now</button>}
        {round && ph !== "idle" && ph !== "done" && <button type="button" disabled={!!busy} onClick={() => void run("end", () => adminNyEndRound(), "Round ended.")} className="h-8 px-3 rounded-lg border border-red/40 text-red text-[12px]">End the round on screen</button>}
      </div>
      {round && ph !== "idle" && <p className="m-0 mt-2 text-[11px] text-text-muted">On screen: {round.audience === "admins" ? "admins only" : "everyone"} · {ph === "show" ? "fireworks show" : ph === "rise" ? "balloons rising, countdown" : ph === "play" ? "playing" : "result"} · {round.pops?.length ?? 0} of {round.balloons.length} popped</p>}
      {mode === "off" && <p className="m-0 mt-2 text-[11px] text-text-subtle">Set the status to Admins only (and save) to test.</p>}
      <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-border">
        <button type="button" disabled={!!busy || mode === "everyone"} onClick={() => { if (window.confirm("Clear all Pop 2027 test data? Every board, spot, winner, gift and round is deleted.")) void run("clear", () => adminNyClearTest(), "Test data cleared."); }} className="h-8 px-3 rounded-lg border border-border text-text-muted text-[12px] disabled:opacity-50">Clear test data</button>
        <span className="text-[11px] text-text-subtle">{mode === "everyone" ? "Not available while Pop 2027 is live for everyone." : "Do this before switching to Everyone, so admin test boards and spots don't carry over."}</span>
      </div>
      {msg && <p className="m-0 mt-2 text-[11px] text-[#F5C66B]">{msg}</p>}
    </Card>
  );
}

/** Give a member a spot by hand (e.g. an admin mistake kept them from playing). Their name shows like any winner. */
function AddWinner() {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState("");
  const [found, setFound] = useState<NyAddWinnerPreview | null>(null);
  const [spot, setSpot] = useState(0);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const reset = () => { setWho(""); setFound(null); setSpot(0); setReason(""); };
  const find = async () => {
    if (!who.trim()) return;
    setBusy("find"); setMsg(null); setFound(null);
    try { const r = await adminNyAddWinnerPreview(who.trim()); setFound(r); setSpot(0); } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };
  const add = async () => {
    if (!found) return;
    setBusy("add"); setMsg(null);
    try { const r = await adminNyAddWinner(found.uid, spot, reason); setMsg({ ok: true, text: `${found.name} now has spot ${r.spot}.` }); reset(); setOpen(false); } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };
  if (!open) return (
    <div className="mt-3">
      <button type="button" onClick={() => { setOpen(true); setMsg(null); }} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text">+ Add a winner by hand</button>
      {msg && <span className={cn("ml-2 text-[11px]", msg.ok ? "text-green" : "text-[#ff8a8a]")}>{msg.text}</span>}
    </div>
  );
  return (
    <div className="mt-3 rounded-xl border border-border bg-card-elev p-3 max-w-[560px]">
      <p className="m-0 text-[13px] font-semibold text-text">Add a winner by hand</p>
      <p className="m-0 mt-0.5 text-[11px] text-text-muted">For a member who couldn&apos;t play because of a mistake on our side. Their name shows in the lucky spots like any winner, their board counts as finished (they watch the rush), and they see their gift at the reveal.</p>
      <div className="flex gap-1.5 mt-2.5">
        <input className={cn(input, "flex-1")} placeholder="Member's email" value={who} onChange={(e) => { setWho(e.target.value); setFound(null); }} onKeyDown={(e) => { if (e.key === "Enter") void find(); }} />
        <button type="button" onClick={() => void find()} disabled={busy === "find" || !who.trim()} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text">{busy === "find" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Find"}</button>
      </div>
      {found && (
        <div className="mt-2.5 text-[12px]">
          <p className="m-0 text-text"><b>{found.name}</b> <span className="text-text-muted">· {found.email || found.uid}</span></p>
          <p className="m-0 mt-0.5 text-[11px] text-text-muted">Board: 2 ×{found.have["2"] ?? 0} · 0 ×{found.have["0"] ?? 0} · 7 ×{found.have["7"] ?? 0}{found.activePlan ? " · has an active plan" : " · no active plan"}{found.banned ? " · suspended" : ""}</p>
          {found.spot ? <p className="m-0 mt-2 text-[#F5C66B]">Already has spot {found.spot}.</p> : found.open.length === 0 ? <p className="m-0 mt-2 text-[#F5C66B]">All 10 spots are taken.</p> : (
            <>
              <p className="m-0 mt-2.5 text-[11px] text-text-muted">Spot</p>
              <div className="flex flex-wrap gap-1.5 mt-1">
                <button type="button" onClick={() => setSpot(0)} className={cn("h-7 px-2.5 rounded-md border text-[11.5px]", spot === 0 ? "border-green bg-green/10 text-green" : "border-border text-text")}>Random open spot</button>
                {found.open.map((n) => <button key={n} type="button" onClick={() => setSpot(n)} className={cn("h-7 min-w-[30px] px-2 rounded-md border text-[11.5px] font-mono", spot === n ? "border-green bg-green/10 text-green" : "border-border text-text")}>{n}</button>)}
              </div>
              <p className="m-0 mt-2.5 text-[11px] text-text-muted">Reason (admin log only)</p>
              <input className={cn(input, "w-full mt-1")} maxLength={200} placeholder="e.g. Account silenced by mistake, couldn't play" value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex justify-end gap-1.5 mt-2.5">
                <button type="button" onClick={() => { reset(); setOpen(false); }} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text">Cancel</button>
                <button type="button" onClick={() => void add()} disabled={busy === "add"} className="h-8 px-3 rounded-lg bg-green text-[#052418] text-[12px] font-semibold">{busy === "add" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : `Give ${spot ? `spot ${spot}` : "a random spot"}`}</button>
              </div>
            </>
          )}
        </div>
      )}
      {!found && msg && <p className={cn("m-0 mt-2 text-[11px]", msg.ok ? "text-green" : "text-[#ff8a8a]")}>{msg.text}</p>}
      {found && msg && !msg.ok && <p className="m-0 mt-2 text-[11px] text-[#ff8a8a]">{msg.text}</p>}
      {!found && !msg && <button type="button" onClick={() => { reset(); setOpen(false); }} className="mt-2 text-[11px] text-text-muted underline">Cancel</button>}
    </div>
  );
}

function WinnersTab({ winners, revealAt, mode }: { winners: NyWinner[]; revealAt: number; mode: NyMode }) {
  const { data: gifts } = useNyAdminDoc<{ locked?: boolean }>("gifts");
  const locked = gifts?.locked === true;
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [credits, setCredits] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, { plans: number; capital: number }>>({});
  useEffect(() => {
    const { db } = getFirebase();
    if (!db) return;
    let off = false;
    const missing = winners.filter((w) => !details[w.uid]);
    if (!missing.length) return;
    Promise.all(missing.map((w) => getDoc(doc(db, "users", w.uid)).then((s) => {
      const p = (Array.isArray(s.data()?.placements) ? s.data()!.placements : []) as { capital?: number }[];
      const act = p.filter((x) => Number(x?.capital) > 0);
      return [w.uid, { plans: act.length, capital: act.reduce((t, x) => t + Number(x.capital || 0), 0) }] as const;
    }).catch(() => [w.uid, { plans: 0, capital: 0 }] as const))).then((rows) => { if (!off) setDetails((d) => ({ ...d, ...Object.fromEntries(rows) })); });
    return () => { off = true; };
  }, [winners, details]);

  const credOf = (w: NyWinner) => credits[w.spot] ?? (w.credit ? String(w.credit) : "");
  const dirty = (w: NyWinner) => (edits[w.spot] !== undefined && edits[w.spot] !== w.gift) || (credits[w.spot] !== undefined && Number(credits[w.spot] || 0) !== (w.credit || 0));
  const saveGift = async (w: NyWinner) => {
    if (!dirty(w)) return;
    const amt = Number(credOf(w) || 0);
    if (!Number.isFinite(amt) || amt < 0) { setMsg("Type the wallet credit as a number, like 500."); return; }
    setBusy(`g${w.spot}`); setMsg(null);
    const clear = (e: Record<number, string>) => { const n = { ...e }; delete n[w.spot]; return n; };
    try { await adminNySetGift(w.spot, edits[w.spot] ?? w.gift, amt); setEdits(clear); setCredits(clear); } catch (e) { setMsg(errText(e)); } finally { setBusy(null); }
  };
  const need = winners.filter((w) => !w.gift && !w.credit).length;
  const total = winners.reduce((t, w) => t + (w.credit || 0), 0);
  const credited = winners.filter((w) => w.creditedAt).length;
  return (
    <Card>
      <p className="m-0 text-[14px] font-semibold text-text">Winners and gifts</p>
      <p className="m-0 text-[11px] text-text-muted">Each winner appears here the moment they pick a spot. Type a wallet credit amount and/or a gift. A wallet credit is added to the member&apos;s wallet automatically on Jan 1 at 12:01 AM. Members can&apos;t see any of this until the reveal ({when(revealAt)}); the list is saved at the reveal, so finish before then.</p>
      {total > 0 && <p className="m-0 mt-3 rounded-lg border border-green/30 bg-green/5 px-3 py-2 text-[12px] text-text">Wallet credits: <b>₱{total.toLocaleString("en-PH")}</b> in total{credited ? ` · ${credited} added` : ""} · added to wallets Jan 1, 12:01 AM.</p>}
      {need > 0 && <p className="m-0 mt-3 rounded-lg border border-[#6b4a1a] bg-[#2a210f] px-3 py-2 text-[12px] text-[#f3d79a]">{need} winner{need === 1 ? "" : "s"} still need{need === 1 ? "s" : ""} a gift. A winner with no gift shows &quot;A special New Year gift&quot; at the reveal.</p>}
      <div className="overflow-x-auto mt-3">
        <table className="w-full min-w-[760px] text-[12.5px]">
          <thead><tr className="text-left text-[11px] text-text-muted"><th className="py-2 pr-3 font-medium">Spot</th><th className="py-2 pr-3 font-medium">Member</th><th className="py-2 pr-3 font-medium">Active plans</th><th className="py-2 pr-3 font-medium">Finished</th><th className="py-2 pr-3 font-medium">Wallet credit</th><th className="py-2 pr-3 font-medium">Mystery gift (text)</th></tr></thead>
          <tbody>
            {Array.from({ length: SPOTS }, (_, k) => {
              const w = winners.find((x) => x.spot === k + 1);
              if (!w) return <tr key={k} className="border-t border-border text-text-subtle"><td className="py-2.5 pr-3 font-mono">{k + 1}</td><td className="py-2.5 pr-3" colSpan={5}>Open</td></tr>;
              const d = details[w.uid];
              const val = edits[w.spot] ?? w.gift;
              return (
                <tr key={k} className="border-t border-border align-middle">
                  <td className="py-2.5 pr-3 font-mono font-bold text-[#F5C66B]">{w.spot}</td>
                  <td className="py-2.5 pr-3">
                    <Link href={`/admin/investors?member=${encodeURIComponent(w.uid)}&from=newyear-winners#joined`} className="inline-flex items-center gap-1 font-medium text-text hover:text-green">{w.name}<ArrowUpRight className="w-3 h-3 opacity-60" /></Link>
                    <small className="block text-[11px] text-text-muted">{w.email || "—"}{w.test ? " · test" : ""}</small>
                    {w.rush && <span className="inline-block mt-0.5 px-1.5 py-px rounded bg-[#F5C66B]/10 border border-[#F5C66B]/30 text-[10px] font-semibold text-[#F5C66B]">Rush</span>}
                    {w.manual && <span title={w.manualReason || undefined} className="inline-block mt-0.5 px-1.5 py-px rounded bg-[#7aa2ff]/10 border border-[#7aa2ff]/30 text-[10px] font-semibold text-[#9db8ff]">Added by admin{w.manualBy ? ` · ${w.manualBy}` : ""}</span>}
                  </td>
                  <td className="py-2.5 pr-3 tabular-nums">{d ? `${d.plans} · ₱${d.capital.toLocaleString("en-PH")}` : "…"}</td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">{when(w.completedAt)}<small className="block text-[11px] text-text-muted">spot picked {when(w.pickedAt)}</small></td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    {w.creditedAt
                      ? <span className="text-green font-semibold">₱{(w.creditedAmount ?? w.credit ?? 0).toLocaleString("en-PH")} added ✓<small className="block text-[11px] text-text-muted font-normal">{when(w.creditedAt)}</small></span>
                      : <>
                          <span className="inline-flex items-center gap-1"><span className="text-text-muted">₱</span><input className={cn(input, "w-[90px] tabular-nums", !val && !credOf(w) && "border-[#6b4a1a]")} inputMode="decimal" placeholder="0" value={credOf(w)} disabled={locked} onChange={(e) => setCredits((x) => ({ ...x, [w.spot]: e.target.value.replace(/[^0-9.]/g, "") }))} onKeyDown={(e) => { if (e.key === "Enter") void saveGift(w); }} /></span>
                          {w.credit ? <small className="block text-[11px] text-text-muted">adds Jan 1, 12:01 AM</small> : null}
                          {w.creditError && <small className="block text-[11px] text-[#ff8a8a]">{w.creditError}</small>}
                        </>}
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-1.5">
                      <input className={cn(input, "w-[200px]", !val && !credOf(w) && "border-[#6b4a1a]")} placeholder={credOf(w) ? "Optional (the credit shows)" : "Type a gift…"} maxLength={80} value={val} disabled={locked} onChange={(e) => setEdits((x) => ({ ...x, [w.spot]: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") void saveGift(w); }} />
                      {dirty(w) && <button type="button" onClick={() => void saveGift(w)} disabled={busy === `g${w.spot}`} className="h-8 px-2.5 rounded-md bg-green text-[#052418] text-[11px] font-semibold">{busy === `g${w.spot}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Save"}</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {mode === "everyone" && winners.length < SPOTS && <AddWinner />}
      <div className="flex flex-wrap items-center gap-2 mt-4">
        <button type="button" disabled={!!busy} onClick={() => { setBusy("lock"); adminNyLockGifts(!locked).catch((e) => setMsg(errText(e))).finally(() => setBusy(null)); }} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text inline-flex items-center gap-1.5">{locked ? <><Unlock className="w-3.5 h-3.5" /> Unlock gifts</> : <><Lock className="w-3.5 h-3.5" /> Lock gifts</>}</button>
        {mode !== "everyone" && <button type="button" disabled={!!busy} onClick={() => { setBusy("rev"); adminNyRevealTest().then(() => setMsg("Reveal playing for admins in the Community Room now.")).catch((e) => setMsg(errText(e))).finally(() => setBusy(null)); }} className="h-8 px-3 rounded-lg border border-[#F5C66B]/50 text-[#F5C66B] text-[12px]">Play the reveal for admins (test)</button>}
        <span className="text-[11px] text-text-subtle">{locked ? "Gifts are locked; nobody can change them by mistake." : "Lock the gifts when they're final. Every change is saved in the Admin activity log."}</span>
      </div>
      {msg && <p className="m-0 mt-2 text-[11px] text-[#F5C66B]">{msg}</p>}
      <p className="m-0 mt-3 text-[11px] text-text-subtle">With a wallet credit the reveal card shows &quot;₱X wallet credit&quot; (the text is only shown when there&apos;s no credit). At the reveal every winner gets a notification with their gift; a wallet credit also gets an Activity line and a notice when it&apos;s added, and appears in Investors › Wallet › Adjustments tagged &quot;New Year gift&quot;. Other gifts are sent by the team.</p>
    </Card>
  );
}

function RoundsTab({ stats }: { stats: Stats | null }) {
  const { data: plan } = useNyAdminDoc<{ day?: string; slots?: Record<string, { time: string; status: string; roundId?: string; reason?: string }> }>("plan");
  const rounds = useNyRecentRounds(30);
  const [close, setClose] = useState<number | null>(null);
  useEffect(() => {
    let off = false;
    loadNyPlayers().then((ps: NyPlayer[]) => {
      if (off) return;
      setClose(ps.filter((p) => !p.completedAt && DIGITS.reduce((s, d) => s + Math.max(0, NEED[d] - (p.have?.[d] ?? 0)), 0) === 1).length);
    }).catch(() => {});
    return () => { off = true; };
  }, []);
  const tiles = [
    ["Players", stats?.players ?? 0], ["Fireworks fired", stats?.shots ?? 0], ["Balloons popped", stats?.pops ?? 0], ["Finished 2027", stats?.completed ?? 0],
    ["Spots taken", `${stats?.spots ?? 0} / ${SPOTS}`], ["Need 1 digit", close ?? "…"], ["Trades", stats?.trades ?? 0], ["Rounds", stats?.rounds ?? 0],
  ] as const;
  const slots = Object.values(plan?.slots ?? {}).sort((a, b) => a.time.localeCompare(b.time));
  return (
    <>
      <Card>
        <p className="m-0 text-[14px] font-semibold text-text">So far</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
          {tiles.map(([k, v]) => <div key={k} className="rounded-lg border border-border bg-canvas px-3 py-2"><small className="block text-[11px] text-text-muted">{k}</small><b className="text-[18px] text-text tabular-nums">{typeof v === "number" ? v.toLocaleString("en-PH") : v}</b></div>)}
        </div>
        <p className="m-0 mt-2 text-[11px] text-text-subtle">Digits popped: {DIGITS.map((d) => `${d} × ${stats?.digits?.[d] ?? 0}`).join(" · ")}</p>
      </Card>
      <Card>
        <p className="m-0 text-[14px] font-semibold text-text">Today {plan?.day ? `(${plan.day})` : ""}</p>
        {slots.length === 0 ? <p className="m-0 mt-2 text-[12px] text-text-subtle">No rounds planned yet today.</p> : (
          <div className="mt-2 flex flex-col gap-1">
            {slots.map((s) => <div key={s.time} className="flex items-center gap-2 text-[12px]"><span className="font-mono w-20">{hm12(s.time)}</span><span className={cn("px-2 py-0.5 rounded-full text-[11px]", s.status === "live" ? "bg-green/15 text-green" : s.status === "skipped" ? "bg-white/5 text-text-muted" : "bg-[#F5C66B]/10 text-[#F5C66B]")}>{s.status === "live" ? "played" : s.status}</span>{s.reason && <span className="text-[11px] text-text-subtle">{s.reason}</span>}</div>)}
          </div>
        )}
      </Card>
      <Card>
        <p className="m-0 text-[14px] font-semibold text-text">Recent rounds</p>
        <div className="overflow-x-auto mt-2">
          <table className="w-full min-w-[560px] text-[12px]">
            <thead><tr className="text-left text-[11px] text-text-muted"><th className="py-1.5 pr-3 font-medium">Started</th><th className="py-1.5 pr-3 font-medium">For</th><th className="py-1.5 pr-3 font-medium">Song</th><th className="py-1.5 pr-3 font-medium">Popped</th><th className="py-1.5 font-medium">Who popped what</th></tr></thead>
            <tbody>
              {rounds.filter((r) => r.audience !== "admins").map((r) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{when(r.showAt)}</td>
                  <td className="py-2 pr-3">{r.audience === "admins" ? "Admins (test)" : r.rush ? `Rush · round ${r.rk ?? 1}` : "Everyone"}</td>
                  <td className="py-2 pr-3">{r.song ? SONGS.find((s) => s.slot === r.song)?.title : r.showMs > 0 ? "Built-in beat" : "No show"}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.rush ? r.pops?.length ?? 0 : `${r.pops?.length ?? 0} / ${r.balloons.length}`}</td>
                  <td className="py-2 text-text-muted">{(r.pops ?? []).slice(0, 8).map((p) => `${p.name} ${p.d}`).join(", ")}{(r.pops?.length ?? 0) > 8 ? "…" : ""}</td>
                </tr>
              ))}
              {!rounds.some((r) => r.audience !== "admins") && <tr><td colSpan={5} className="py-3 text-text-subtle">No rounds yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
