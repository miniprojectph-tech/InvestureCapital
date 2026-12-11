"use client";

import { useState } from "react";
import { Zap, Loader2, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/Card";
import { formatPHP, cn } from "@/lib/utils";
import type { CompPlanConfig } from "@/lib/compplan-config";
import type { ReferralStats } from "@/lib/compplan";

const firstName = (n: string) => (n || "").trim().split(/\s+/)[0] || "Member";
const peso0 = (n: number) => formatPHP(n).replace(/\.00$/, "");

/**
 * Referrals › Fast-Start Bonus, shown as seats to fill: one sentence per tier,
 * 10 seats with the first names of the invites who count, who is close
 * (and how much more they need), and a short "how it works".
 */
export function FastStartCard({ stats, cfg }: { stats: ReferralStats | null; cfg: CompPlanConfig }) {
  const tiers = stats?.fastStart.tiers ?? [];
  const need = stats?.fastStart.directsRequired ?? cfg.fastStartDirects;
  const firstOpen = tiers.findIndex((t) => !t.paidAt);
  const [picked, setPicked] = useState<number | null>(null);
  const idx = picked ?? (firstOpen >= 0 ? firstOpen : Math.max(0, tiers.length - 1));
  const t = tiers[idx];

  const directs = stats?.directs ?? [];
  const counting = t ? directs.filter((d) => d.activePlaced >= t.minPlacement).sort((a, b) => b.activePlaced - a.activePlaced) : [];
  const close = t ? directs.filter((d) => d.activePlaced > 0 && d.activePlaced < t.minPlacement).sort((a, b) => b.activePlaced - a.activePlaced).slice(0, 3) : [];
  const notStarted = directs.filter((d) => d.activePlaced <= 0).length;
  const filled = Math.min(counting.length, need);
  const left = Math.max(0, need - counting.length);

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium m-0 flex items-center gap-1.5"><Zap className="w-4 h-4 text-vault" /> Fast-Start Bonus</p>
        <span className="text-[10px] text-text-subtle">paid once per tier</span>
      </div>
      {!stats || !t ? (
        <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 text-gold animate-spin" /></div>
      ) : (
        <>
          <p className="text-[12px] text-text-muted m-0 mt-1.5">
            Get <span className="text-text font-medium">{peso0(t.bonus)}</span> when {need} people you invited each have <span className="text-text font-medium">{peso0(t.minPlacement)} or more</span> in running plans.
          </p>

          <div className="grid gap-1.5 mt-3" style={{ gridTemplateColumns: `repeat(${tiers.length}, minmax(0, 1fr))` }} role="tablist" aria-label="Fast-Start tiers">
            {tiers.map((x, i) => (
              <button key={x.minPlacement} type="button" role="tab" aria-selected={i === idx} onClick={() => setPicked(i)}
                className={cn("rounded-lg border px-2 py-1.5 text-center transition", i === idx ? "border-green/50 bg-green/10" : "border-border hover:bg-card-elev")}>
                <span className={cn("block text-[12px] font-medium font-mono", i === idx ? "text-green" : "text-text")}>{peso0(x.bonus)}</span>
                <span className={cn("block text-[10px]", x.paidAt ? "text-green" : "text-text-subtle")}>
                  {x.paidAt ? <span className="inline-flex items-center gap-0.5"><CheckCircle2 className="w-3 h-3" /> Paid</span> : `${Math.min(x.qualifying, need)} of ${need}`}
                </span>
              </button>
            ))}
          </div>

          {t.paidAt ? (
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-green/10 border border-green/30 px-3 py-2.5 text-[12px] text-green">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Paid {formatPHP(t.bonus)} on {new Date(t.paidAt).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" })}. This tier is done.</span>
            </div>
          ) : (
            <>
              <p className="text-[14px] font-medium m-0 mt-3">
                {left > 0 ? <>{filled} of {need} seats filled <span className="text-text-muted font-normal">· {left} more to go</span></> : <>All {need} seats filled</>}
              </p>
              <div className="grid gap-1.5 mt-2.5" style={{ gridTemplateColumns: `repeat(${Math.min(need, 10)}, minmax(0, 1fr))` }}>
                {Array.from({ length: need }, (_, i) => {
                  const d = counting[i];
                  return (
                    <div key={i} className="flex flex-col items-center gap-1 min-w-0">
                      <div title={d ? `${d.name} · ${peso0(d.activePlaced)} running` : "Open seat"}
                        className={cn("w-full max-w-[34px] aspect-square rounded-full flex items-center justify-center text-[11px] font-medium",
                          d ? "bg-green/15 text-green border border-green/50" : "border border-dashed border-border-strong text-text-subtle")}>
                        {d ? firstName(d.name)[0].toUpperCase() : i + 1}
                      </div>
                      <span className={cn("text-[9px] truncate max-w-full", d ? "text-text-muted" : "text-text-subtle")}>{d ? firstName(d.name) : "open"}</span>
                    </div>
                  );
                })}
              </div>
              <div className="h-[5px] bg-border rounded-full overflow-hidden mt-2.5">
                <div className="h-full rounded-full bg-green transition-all" style={{ width: `${(filled / need) * 100}%` }} />
              </div>
              {close.length > 0 && (
                <div className="mt-3 pt-2.5 border-t border-border">
                  <p className="text-[11px] font-medium m-0 mb-1">Almost there for this tier</p>
                  {close.map((d) => (
                    <div key={d.uid} className="flex items-center justify-between gap-2 text-[11px] py-0.5">
                      <span className="truncate">{d.name} <span className="text-text-subtle">· has {peso0(d.activePlaced)}</span></span>
                      <span className="text-vault shrink-0">needs {peso0(t.minPlacement - d.activePlaced)} more</span>
                    </div>
                  ))}
                </div>
              )}
              {notStarted > 0 && (
                <p className="text-[10px] text-text-subtle m-0 mt-2">{notStarted} {notStarted === 1 ? "person" : "people"} you invited {notStarted === 1 ? "hasn't" : "haven't"} started a plan yet.</p>
              )}
            </>
          )}

          <div className="mt-3 pt-2.5 border-t border-border">
            <p className="text-[11px] font-medium m-0 mb-1">How it works</p>
            <ul className="m-0 pl-4 text-[11px] text-text-muted list-disc space-y-0.5">
              <li>Only people <span className="text-text">you invited yourself</span> count (not their invites).</li>
              <li>We add up <span className="text-text">all their running plans</span>: two {peso0(t.minPlacement / 2 >= 1000 ? t.minPlacement / 2 : 5000)} plans = {peso0(t.minPlacement / 2 >= 1000 ? t.minPlacement : 10000)}.</li>
              <li>One person can fill a seat in <span className="text-text">more than one tier</span>.</li>
              <li>When the {need === 10 ? "10th" : `${need}th`} seat fills, the bonus goes <span className="text-text">straight to your wallet</span>, once per tier.</li>
              <li>A finished plan stops counting, so its seat opens again.</li>
              {cfg.requireActiveFastStart && cfg.uplineMinActive > 0 && <li>You need {peso0(cfg.uplineMinActive)} or more running yourself to receive it.</li>}
            </ul>
          </div>
        </>
      )}
    </Card>
  );
}
