"use client";

/**
 * Admin › New Year › Last-chance rush: fills the mystery gifts that are left.
 * Settings (start time, round length, break, fireworks, show first), an
 * admins-only practice run, turning it on for everyone (the countdown shows
 * right away), and a live panel while it runs. The server side is the "rush"
 * section of functions/src/newyear.ts.
 */
import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Save } from "lucide-react";
import { collection, onSnapshot } from "firebase/firestore";
import { Card } from "@/components/Card";
import { cn } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { useNow } from "@/lib/compplan";
import {
  RISE_MS, SPOTS, roundPhase, useNyPracticeSpots, useNyRound, useNyRush, useNySpots,
  adminNyRushClearPractice, adminNyRushEnd, adminNyRushSave, adminNyRushStart,
  type NyMode, type NyRush, type NyRushSettings, type NyWinner,
  RUSH_TEASE_MS,
} from "@/lib/newyear";

const input = "bg-canvas border border-border rounded-md px-3 py-2 text-[13px] text-text outline-none focus:border-[#F5C66B]/50";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "") || "Something went wrong. Try again.";
const when = (ms: number) => new Date(ms).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const toManila = (ms: number) => { const d = new Date(ms + 8 * 3_600_000).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };
const DEFAULT_START = Date.parse("2026-12-31T19:00:00+08:00");
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };

function settingsOf(r: NyRush | null): NyRushSettings {
  return {
    startAt: r?.startAt || DEFAULT_START,
    roundSec: Math.round((r?.roundMs ?? 60_000) / 1000),
    breakSec: Math.round((r?.breakMs ?? 10_000) / 1000),
    shots: r?.shots ?? 20,
    showFirst: r?.showFirst ?? true,
  };
}

export function NyRushTab({ mode, revealAt, winners }: { mode: NyMode; revealAt: number; winners: NyWinner[] }) {
  const real = useNyRush("rush", true);
  const test = useNyRush("rush_test", true);
  const spots = useNySpots(true);
  const now = useNow(1000);
  const stored = useMemo(() => settingsOf(real), [real]);
  const [draft, setDraft] = useState<NyRushSettings | null>(null);
  const cfg = draft ?? stored;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(stored);
  // nothing saved yet: the defaults shown can be saved as they are
  const needsSave = dirty || !real?.startAt;
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmOn, setConfirmOn] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const edit = (p: Partial<NyRushSettings>) => { setMsg(null); setDraft({ ...cfg, ...p }); };
  const start = toManila(cfg.startAt);
  const taken = Object.keys(spots?.taken ?? {}).length;
  const open = SPOTS - taken;
  const realOn = real?.status === "on";
  const testOn = test?.status === "on";
  const locked = realOn && now >= (real?.startAt ?? 0) - 60_000;

  const run = async (k: string, f: () => Promise<unknown>, ok: string) => {
    setBusy(k); setMsg(null);
    try { await f(); setMsg({ ok: true, text: ok }); } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };
  const save = () => run("save", async () => { await adminNyRushSave(cfg); setDraft(null); }, "Saved");

  const status = !real || real.status === "off" ? { text: "Off", tone: "muted" }
    : real.status === "filled" ? { text: `Filled · all ${SPOTS} spots taken${real.filledAt ? ` at ${timeOf(real.filledAt)}` : ""}`, tone: "ok" }
    : real.status === "ended" ? { text: real.endReason === "reveal" ? "Ended at the reveal" : "Ended", tone: "muted" }
    : now < real.startAt - RUSH_TEASE_MS ? { text: `On · members see the countdown from ${when(real.startAt - RUSH_TEASE_MS)}`, tone: "warn" }
    : now < real.startAt ? { text: `On · countdown to ${when(real.startAt)}`, tone: "warn" }
    : { text: "Running", tone: "ok" };

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="m-0 text-[14px] font-semibold text-text">Last-chance rush</p>
            <p className="m-0 text-[11px] text-text-muted max-w-[620px]">Fills the mystery gifts that are left. Every round runs for a fixed time with balloons that keep coming and {cfg.shots} fireworks each; rounds repeat until every spot is filled. Members without a spot who finish 2-0-2-7 get a random open spot right away. Members who already have a spot can only watch.</p>
          </div>
          <span className={cn("px-2.5 py-1 rounded-full text-[11px] border", status.tone === "ok" ? "bg-green/10 border-green/30 text-green" : status.tone === "warn" ? "bg-[#F5C66B]/10 border-[#F5C66B]/30 text-[#F5C66B]" : "bg-white/5 border-border text-text-muted")}>{status.text}</span>
        </div>
        <p className="m-0 mt-2 text-[12px] text-text">{open} of {SPOTS} spots still open</p>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Start date<input type="date" disabled={locked} className={input} value={start.date} onChange={(e) => edit({ startAt: Date.parse(`${e.target.value}T${start.time}:00+08:00`) })} /></label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Start time (Manila)<input type="time" disabled={locked} className={input} value={start.time} onChange={(e) => edit({ startAt: Date.parse(`${start.date}T${e.target.value}:00+08:00`) })} /></label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Fireworks per round<input type="number" min={5} max={50} disabled={locked} className={input} value={cfg.shots} onChange={(e) => edit({ shots: Math.max(5, Math.min(50, Number(e.target.value) || 20)) })} /></label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Round length
            <select disabled={locked} className={input} value={cfg.roundSec} onChange={(e) => edit({ roundSec: Number(e.target.value) })}>
              {[30, 45, 60, 90, 120].map((s) => <option key={s} value={s}>{s} seconds</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Break before the next round
            <select disabled={locked} className={input} value={cfg.breakSec} onChange={(e) => edit({ breakSec: Number(e.target.value) })}>
              {[5, 10, 15, 20, 30].map((s) => <option key={s} value={s}>{s} seconds</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-text-muted">Fireworks show before round 1
            <select disabled={locked} className={input} value={cfg.showFirst ? "yes" : "no"} onChange={(e) => edit({ showFirst: e.target.value === "yes" })}>
              <option value="yes">Yes, once</option><option value="no">No</option>
            </select>
          </label>
        </div>
        <p className="m-0 mt-1.5 text-[11px] text-text-subtle">Each round: balloons rise ({RISE_MS / 1000} s), then {cfg.roundSec} s of play, even if some members still have fireworks, then a {cfg.breakSec} s break. Regular round times from 6 minutes before the start are skipped while the rush is on. The rush stops 1 minute before the reveal ({when(revealAt)}) if spots are still open.</p>

        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" onClick={() => void save()} disabled={!!busy || !needsSave || locked} className="h-8 px-3 rounded-lg bg-green text-[#052418] text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50">{busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save</button>
          {!realOn && <button type="button" disabled={!!busy || needsSave || mode !== "everyone" || open <= 0} onClick={() => { setConfirmOn(true); setMsg(null); }} className="h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold disabled:opacity-50">Turn on for everyone</button>}
          {realOn && <button type="button" disabled={!!busy} onClick={() => setConfirmEnd(true)} className="h-8 px-3 rounded-lg border border-red/40 text-red text-[12px]">End rush now</button>}
          {dirty && <span className="text-[11px] text-[#F5C66B]">Save the settings first</span>}
          {!dirty && !real?.startAt && <span className="text-[11px] text-text-subtle">Save the settings to turn it on.</span>}
          {mode !== "everyone" && <span className="text-[11px] text-text-subtle">Pop 2027 must be set to Everyone (Game tab) to turn the rush on.</span>}
          {msg && <span className={cn("text-[11px] flex items-center gap-1", msg.ok ? "text-green" : "text-red")}>{msg.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}{msg.text}</span>}
        </div>

        {confirmOn && (
          <div className="mt-3 rounded-lg border border-[#F5C66B]/40 bg-[#F5C66B]/5 p-3">
            <p className="m-0 text-[13px] font-semibold text-text">Turn on the rush for everyone?</p>
            <p className="m-0 mt-1 text-[12px] text-text-muted">{cfg.startAt - RUSH_TEASE_MS > now ? <>Members see the top bar and countdown from {when(cfg.startAt - RUSH_TEASE_MS)} (24 hours before).</> : "The top bar and countdown show to all members right away."} Rounds start {when(Math.max(cfg.startAt, now))}. {open} spot{open === 1 ? " is" : "s are"} up for grabs.</p>
            <div className="flex gap-2 mt-2.5">
              <button type="button" onClick={() => setConfirmOn(false)} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text">Cancel</button>
              <button type="button" disabled={!!busy} onClick={() => { setConfirmOn(false); void run("on", () => adminNyRushStart(false), cfg.startAt - RUSH_TEASE_MS > now ? "The rush is on. Members see the countdown 24 hours before it starts." : "The rush is on. Members see the countdown now."); }} className="h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold">{busy === "on" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Turn on"}</button>
            </div>
          </div>
        )}
        {confirmEnd && (
          <div className="mt-3 rounded-lg border border-red/40 bg-red/5 p-3">
            <p className="m-0 text-[13px] font-semibold text-text">End the rush now?</p>
            <p className="m-0 mt-1 text-[12px] text-text-muted">The round on screen stops and no more rush rounds start. Spots already given stay.</p>
            <div className="flex gap-2 mt-2.5">
              <button type="button" onClick={() => setConfirmEnd(false)} className="h-8 px-3 rounded-lg border border-border text-[12px] text-text">Keep it running</button>
              <button type="button" disabled={!!busy} onClick={() => { setConfirmEnd(false); void run("end", () => adminNyRushEnd(false), "The rush has ended."); }} className="h-8 px-3 rounded-lg border border-red/50 text-red text-[12px]">End rush</button>
            </div>
          </div>
        )}
      </Card>

      {(realOn || real?.status === "filled") && <LivePanel rush={real!} spotsTaken={taken} winners={winners} now={now} />}

      <Card>
        <p className="m-0 text-[14px] font-semibold text-text">Try it first (admins only)</p>
        <p className="m-0 text-[11px] text-text-muted max-w-[620px]">Runs the rush right now with these settings, only for admins in the Community Room. It uses practice boards and practice spots (a copy of the real spots as they are now), so the real boards, spots and winners are never touched. A 15-second countdown shows first. It can&apos;t start within 16 minutes of a regular round, ends if the real rush is turned on, and stops by itself after 15 minutes.</p>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          {!testOn ? (
            <>
              <button type="button" disabled={!!busy || mode === "off" || dirty} onClick={() => void run("tryShow", () => adminNyRushStart(true, true), "Practice started with the show. Open the Community Room.")} className="h-8 px-3 rounded-lg bg-[#F5C66B] text-[#2a1d05] text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50">{busy === "tryShow" ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Starting…</> : "Try rush · with the show"}</button>
              <button type="button" disabled={!!busy || mode === "off" || dirty} onClick={() => void run("try", () => adminNyRushStart(true, false), "Practice started. Open the Community Room.")} className="h-8 px-3 rounded-lg border border-[#F5C66B]/50 text-[#F5C66B] text-[12px] inline-flex items-center gap-1.5 disabled:opacity-50">{busy === "try" ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Starting…</> : "Try rush · balloons only"}</button>
              {test && <button type="button" disabled={!!busy} onClick={() => void run("clear", () => adminNyRushClearPractice(), "Practice data cleared.")} className="h-8 px-3 rounded-lg border border-border text-text-muted text-[12px]">Clear practice data</button>}
            </>
          ) : (
            <button type="button" disabled={!!busy} onClick={() => void run("endTry", () => adminNyRushEnd(true), "Practice ended.")} className="h-8 px-3 rounded-lg border border-red/40 text-red text-[12px]">End practice</button>
          )}
        </div>
        {testOn && test && <PracticeLine rush={test} now={now} />}
        {test && !testOn && <p className="m-0 mt-2 text-[11px] text-text-subtle">Last practice: {test.status === "filled" ? "all spots filled" : test.endReason === "time" ? "stopped after 15 minutes" : test.endReason === "round" ? "ended so a regular round could start" : test.endReason === "real" ? "ended because the real rush was turned on" : "ended"}. Clear the practice data when you&apos;re done testing.</p>}
      </Card>
    </>
  );
}

/** Round number, time left, who's playing and who's out, and the spots given in this rush. */
function LivePanel({ rush, spotsTaken, winners, now }: { rush: NyRush; spotsTaken: number; winners: NyWinner[]; now: number }) {
  const round = useNyRound(true);
  const r = round?.rush && round.rid === rush.rid ? round : null;
  const ph = roundPhase(r, now);
  const people = usePeople(r?.id ?? null);
  const out = people.filter((p) => p.shots >= (r?.shots ?? 20)).length;
  const given = winners.filter((w) => w.rush).sort((a, b) => a.pickedAt - b.pickedAt);
  const left = !r ? null : ph === "show" ? `show · ${mmss(r.riseAt - now)}` : ph === "rise" ? "balloons rising" : ph === "play" ? mmss(r.endsAt - now) : now < r.riseAt ? `starts in ${mmss(r.riseAt - now)}` : "break";
  const tiles = [
    ["Spots filled", `${spotsTaken} / ${SPOTS}`],
    ["Round", r ? String(r.rk ?? 1) : now < rush.startAt ? "countdown" : "—"],
    ["Playing now", String(people.length)],
    ["Out of fireworks", String(out)],
    [ph === "play" ? "Round ends in" : "Status", rush.status === "filled" ? "filled" : left ?? (now < rush.startAt ? mmss(rush.startAt - now) : "starting")],
  ] as const;
  return (
    <Card>
      <p className="m-0 text-[14px] font-semibold text-text">Live</p>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-3">
        {tiles.map(([k, v]) => <div key={k} className="rounded-lg border border-border bg-canvas px-3 py-2"><small className="block text-[11px] text-text-muted">{k}</small><b className="text-[17px] text-text tabular-nums">{v}</b></div>)}
      </div>
      <p className="m-0 mt-3 text-[12px] text-text">Spots given in the rush</p>
      {given.length === 0 ? <p className="m-0 mt-1 text-[12px] text-text-subtle">None yet.</p> : (
        <div className="mt-1 flex flex-col">
          {given.map((w) => <div key={w.spot} className="flex items-center justify-between gap-2 border-t border-border py-1.5 text-[12px]"><span><b className="font-mono text-[#F5C66B]">Spot {w.spot}</b> · {w.name}</span><span className="text-text-muted tabular-nums">{timeOf(w.pickedAt)}</span></div>)}
        </div>
      )}
      <p className="m-0 mt-2 text-[11px] text-text-subtle">Rush winners also appear in Winners and gifts, marked &quot;Rush&quot;, so you can type their gifts there.</p>
    </Card>
  );
}

function PracticeLine({ rush, now }: { rush: NyRush; now: number }) {
  const round = useNyRound(true);
  const spots = useNyPracticeSpots(true);
  const r = round?.rush && round.rid === rush.rid ? round : null;
  const ph = roundPhase(r, now);
  const people = usePeople(r?.id ?? null);
  const taken = Object.keys(spots?.taken ?? {}).length;
  const where = now < rush.startAt ? `countdown ${mmss(rush.startAt - now)}` : !r ? "starting…" : ph === "show" ? "fireworks show" : ph === "rise" ? `round ${r.rk} · balloons rising` : ph === "play" ? `round ${r.rk} · ${mmss(r.endsAt - now)} left` : `break · round ${(r.rk ?? 1) + (now < r.riseAt ? 0 : 1)} next`;
  return <p className="m-0 mt-2 text-[11px] text-text-muted">Practice running: {where} · practice spots {taken} / {SPOTS} · {people.length} admin{people.length === 1 ? "" : "s"} playing this round</p>;
}

/** Who has fired in a round, and how many fireworks each used (admins can read newyear_rounds/{id}/people). */
function usePeople(roundId: string | null) {
  const [state, setState] = useState<{ id: string; rows: { shots: number }[] } | null>(null);
  useEffect(() => {
    const { db } = getFirebase();
    if (!db || !roundId) return;
    return onSnapshot(collection(db, "newyear_rounds", roundId, "people"), (s) => setState({ id: roundId, rows: s.docs.map((d) => ({ shots: Number(d.data().shots) || 0 })) }), () => {});
  }, [roundId]);
  return roundId && state?.id === roundId ? state.rows : [];
}
