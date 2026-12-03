"use client";

/**
 * Admin › Christmas › Santa drops: the exact daily snow times (admins only;
 * Santa arrives a random few minutes after each), how many gifts, a "Drop now"
 * test button, today's plan and the latest drops with who caught what.
 */
import { useState } from "react";
import { Eye, EyeOff, Loader2, Play, Plus, Snowflake, Trash2 } from "lucide-react";
import { Card, CardHeader } from "@/components/Card";
import { ChristmasMusicCard } from "./ChristmasMusicCard";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/compplan";
import { adminXmasDropNow, useRecentDrops, useXmasAdminDoc, type ChristmasConfig, type DropsConfig, type DropTime } from "@/lib/christmas";

/** One snow time today (`start` only on plans made before snow times replaced windows). */
type Slot = { time?: string; start?: string; status: "planned" | "live" | "skipped"; at: number; snowAt: number; dropId?: string; reason?: string };
const input = "bg-canvas border border-border rounded-md px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-[#F5C66B]/50";
const time = (ms: number) => new Date(ms).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "Asia/Manila" });
const hm12 = (hm: string) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^FirebaseError:\s*/, "") || "Something went wrong. Try again.";

export function ChristmasDropsTab({ cfg, edit, times, editTimes }: { cfg: ChristmasConfig; edit: (p: Partial<ChristmasConfig>) => void; times: DropTime[]; editTimes: (t: DropTime[]) => void }) {
  const d = cfg.drops;
  const set = (patch: Partial<DropsConfig>) => edit({ drops: { ...d, ...patch } });
  const { data: plan } = useXmasAdminDoc<{ day?: string; slots?: Record<string, Slot> }>("dropPlan");
  const drops = useRecentDrops(15);
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState<"admins" | "everyone" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [snowSec, setSnowSec] = useState("20");

  const dupTime = new Set(times.map((t) => t.at)).size !== times.length;
  const now = useNow(15_000);
  const dropNow = async (audience: "admins" | "everyone") => {
    if (audience === "everyone" && !window.confirm(`Start a Santa drop for EVERY member now? Snow for ${snowSec} seconds, then ${d.gifts} gifts.`)) return;
    setBusy(audience); setMsg(null);
    try {
      await adminXmasDropNow(audience, Number(snowSec) || 20);
      setMsg({ ok: true, text: `Started. Snow now, Santa in ${Number(snowSec) || 20} seconds. Open the Community Room to see it.` });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <Card>
        <CardHeader title="Santa drops" subtitle="Snow starts at your exact time. Santa arrives a few minutes later and drops gifts; the first members to tap one get a random letter." />
        <label className={cn("flex items-start gap-3 rounded-lg border px-3 py-2.5 cursor-pointer transition", d.on ? "border-[#F5C66B]/50 bg-[#F5C66B]/5" : "border-border")}>
          <input type="checkbox" className="mt-1 accent-[#F5C66B]" checked={d.on} onChange={(e) => set({ on: e.target.checked })} />
          <span>
            <span className="block text-[13px] font-semibold text-text">Santa drops on</span>
            <span className="block text-[11px] text-text-muted">Follow the season (Off / Admins only / Everyone and the dates) and need the letter game on.</span>
          </span>
        </label>

        <p className="text-[12px] font-medium text-text mt-4 mb-1.5">Snow times (Manila time) <span className="font-normal text-text-subtle">· admins only, members never see them</span></p>
        <div className="flex flex-col gap-1.5">
          {times.length === 0 && <p className="text-[12px] text-text-subtle m-0">No snow times yet. Add one below.</p>}
          {times.map((t, i) => (
            <div key={t.id} className="flex items-center gap-2">
              <Snowflake className="w-4 h-4 text-[#9CC7FF] shrink-0" aria-hidden />
              <input type="time" value={t.at} onChange={(e) => editTimes(times.map((x, k) => (k === i ? { ...x, at: e.target.value } : x)))} className={cn(input, "flex-1 max-w-[180px]", times.some((x, k) => k !== i && x.at === t.at) && "border-red/60")} aria-label="Snow starts at" />
              <button type="button" onClick={() => editTimes(times.filter((_, k) => k !== i))} className="w-8 h-8 rounded-md flex items-center justify-center text-text-subtle hover:text-red" aria-label="Remove snow time"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          ))}
        </div>
        {dupTime && <p className="text-[11px] text-red mt-1 m-0">Two snow times are the same. Make each one different.</p>}
        {times.length < 8 && (
          <button type="button" onClick={() => editTimes([...times, { id: `t${Date.now().toString(36)}`, at: "20:00" }])} className="mt-2 px-3 py-1.5 rounded-lg border border-border text-[12px] text-text hover:bg-card-elev flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Add snow time
          </button>
        )}

        <div className="grid grid-cols-2 gap-3 mt-4">
          <label className="flex flex-col gap-1"><span className="text-[11px] text-text-muted">Gifts per drop</span><input type="number" min={1} max={30} value={d.gifts} onChange={(e) => set({ gifts: Math.max(1, Math.min(30, Math.floor(Number(e.target.value) || 1))) })} className={input} /></label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-text-muted">Gifts stay on screen (seconds){!d.untilTaken && d.catchSeconds >= 120 ? ` · ${Math.round(d.catchSeconds / 6) / 10} min` : ""}</span>
            <input type="number" min={20} max={3600} value={d.catchSeconds} disabled={d.untilTaken} onChange={(e) => set({ catchSeconds: Math.max(20, Math.min(3600, Math.floor(Number(e.target.value) || 60))) })} className={cn(input, d.untilTaken && "opacity-50")} />
          </label>
          <label className={cn("col-span-2 flex items-start gap-3 rounded-lg border px-3 py-2 cursor-pointer transition", d.untilTaken ? "border-[#F5C66B]/50 bg-[#F5C66B]/5" : "border-border")}>
            <input type="checkbox" className="mt-1 accent-[#F5C66B]" checked={d.untilTaken} onChange={(e) => set({ untilTaken: e.target.checked })} />
            <span>
              <span className="block text-[13px] font-semibold text-text">Stay until all gifts are taken</span>
              <span className="block text-[11px] text-text-muted">No time limit: the gifts wait in the room until someone taps each one. Leftovers fly away when the next drop&apos;s snow starts (or after 12 hours).</span>
            </span>
          </label>
          <label className="flex flex-col gap-1"><span className="text-[11px] text-text-muted">Santa after the snow: from (min)</span><input type="number" min={1} max={15} value={d.snowMin} onChange={(e) => { const v = Math.max(1, Math.min(15, Math.floor(Number(e.target.value) || 1))); set({ snowMin: v, snowMax: Math.max(v, d.snowMax) }); }} className={input} /></label>
          <label className="flex flex-col gap-1"><span className="text-[11px] text-text-muted">to (min)</span><input type="number" min={1} max={15} value={d.snowMax} onChange={(e) => set({ snowMax: Math.max(d.snowMin, Math.min(15, Math.floor(Number(e.target.value) || d.snowMin))) })} className={input} /></label>
          <label className="flex flex-col gap-1"><span className="text-[11px] text-text-muted">Chance a gift holds 2 letters (%)</span><input type="number" min={0} max={100} value={d.doubleChance} onChange={(e) => set({ doubleChance: Math.max(0, Math.min(100, Math.floor(Number(e.target.value) || 0))) })} className={input} /></label>
        </div>
        <ul className="mt-4 text-[11px] text-text-muted list-disc pl-4 flex flex-col gap-1">
          <li>One gift per person per drop. Needs an active plan, like the daily letter. Banned accounts can&apos;t catch.</li>
          <li>The server decides who was first, so a fast or hacked phone can&apos;t take more.</li>
          <li>Members on other pages see &quot;It&apos;s snowing in the chat&quot; with a button to the Community Room.</li>
          <li>Santa&apos;s exact minute is picked when the snow starts (same number on both = always exact). A changed snow time counts from the next one that hasn&apos;t started. Press Save changes.</li>
        </ul>
      </Card>

      <div className="flex flex-col gap-3">
        <Card>
          <CardHeader title="Test it" subtitle="Starts a drop right now. Admins only: only admins see it and can catch (letters are real on your board)." />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-text-muted">Snow for <input type="number" min={5} max={600} value={snowSec} onChange={(e) => setSnowSec(e.target.value)} className={cn(input, "w-20")} /> seconds</label>
            <button type="button" onClick={() => dropNow("admins")} disabled={!!busy} className="px-3 py-2 rounded-lg bg-[#F5C66B] text-[#2A1D05] text-[12px] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-60">
              {busy === "admins" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} Drop now (admins only)
            </button>
            <button type="button" onClick={() => dropNow("everyone")} disabled={!!busy} className="px-3 py-2 rounded-lg border border-border text-[12px] text-text hover:bg-card-elev flex items-center gap-1.5 disabled:opacity-60">
              {busy === "everyone" && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Surprise drop for everyone
            </button>
          </div>
          {msg && <p className={cn("text-[11px] mt-2 m-0", msg.ok ? "text-green" : "text-red")}>{msg.text}</p>}
          <p className="text-[10px] text-text-subtle mt-2 m-0">Uses the saved gift count and on-screen time. The letter game must be on.</p>
        </Card>

        <Card>
          <CardHeader
            title="Today"
            subtitle={plan?.day ? `Plan for ${plan.day}. Members never see these times.` : "Today’s list appears a minute after drops are on and in season."}
            right={<button type="button" onClick={() => setReveal((r) => !r)} className="text-[11px] text-text-muted hover:text-text flex items-center gap-1">{reveal ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}{reveal ? "Hide times" : "Show secret times"}</button>}
          />
          <div className="flex flex-col">
            {Object.entries(plan?.slots ?? {}).map(([id, s]) => ({ id, s, time: s.time ?? s.start ?? "" })).sort((x, y) => x.time.localeCompare(y.time)).map(({ id, s, time: hm }) => {
              const drop = s.dropId ? drops.find((x) => x.id === s.dropId) : undefined;
              const caught = drop ? (drop.claims?.length ?? 0) : 0;
              const state = s.status === "skipped" ? "skipped" : s.status === "planned" ? "later" : now < s.at ? "snowing" : drop && (now >= drop.endsAt || caught >= drop.gifts) ? "done" : "dropping";
              return (
                <div key={id} className="grid grid-cols-[84px_1fr_auto] items-center gap-3 py-1.5 border-b border-border last:border-0 text-[12px]">
                  <span className="text-text flex items-center gap-1.5"><Snowflake className="w-3 h-3 text-[#9CC7FF]" aria-hidden />{hm ? (reveal ? hm12(hm) : "••:••") : "—"}</span>
                  <span className="text-[11px] text-text-muted">
                    {state === "skipped" ? `Skipped · ${s.reason ?? ""}` : state === "later" ? `Santa ${d.snowMin === d.snowMax ? `${d.snowMin}` : `${d.snowMin}–${d.snowMax}`} min after the snow` : `Santa ${reveal ? time(s.at) : "set"}${drop ? ` · ${caught} of ${drop.gifts} caught` : ""}`}
                  </span>
                  <span className={cn("text-[11px]", state === "done" ? "text-green" : state === "snowing" ? "text-[#9CC7FF]" : state === "dropping" ? "text-[#F5C66B]" : "text-text-subtle")}>
                    {state === "done" ? "Done" : state === "snowing" ? "Snowing" : state === "dropping" ? "Gifts down" : state === "skipped" ? "Skipped" : "Later"}
                  </span>
                </div>
              );
            })}
            {!plan?.slots && <p className="text-[12px] text-text-subtle m-0">Nothing planned yet.</p>}
          </div>
        </Card>

        <ChristmasMusicCard />

        <Card>
          <CardHeader title="Latest drops" subtitle="Who caught which letter." />
          <div className="flex flex-col gap-2">
            {drops.length === 0 && <p className="text-[12px] text-text-subtle m-0">No drops yet.</p>}
            {drops.map((x) => {
              const cs = [...(x.claims ?? [])].sort((a, b) => a.at - b.at);
              const secs = cs.length ? Math.max(1, Math.round((cs[cs.length - 1].at - x.dropAt) / 1000)) : 0;
              return (
                <div key={x.id} className="rounded-lg border border-border px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="text-text">{new Date(x.dropAt).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" })}{x.test ? " · test (admins)" : x.windowId ? "" : " · surprise"}</span>
                    <span className="text-[11px] text-text-muted">{cs.length}/{x.gifts} caught{cs.length >= x.gifts ? ` in ${secs}s` : ""}</span>
                  </div>
                  {cs.length > 0 && <p className="text-[11px] text-text-muted m-0 mt-1">{cs.map((c) => `${c.name} (${c.letters.join("")})`).join(", ")}</p>}
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    </div>
  );
}
