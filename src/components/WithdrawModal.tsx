"use client";

import { useState } from "react";
import { ArrowRight, Building2, CheckCircle2, Loader2, AlertCircle, Wallet, CalendarClock } from "lucide-react";
import { Modal } from "./Modal";
import { formatPHP, cn } from "@/lib/utils";
import {
  type PayoutMethod,
  PAYOUT_METHOD_LABELS,
  shortPayoutLabel,
} from "@/lib/payoutMethod";
import {
  describeSchedule,
  formatReleaseDate,
  releaseDateFor,
  relativeReleaseLabel,
  type WithdrawalScheduleConfig,
} from "@/lib/withdrawalSchedule";
import { friendlyError } from "@/lib/errors";

type Props = {
  open: boolean;
  onClose: () => void;
  availableBalance: number;
  payoutMethod?: PayoutMethod;
  /** Release schedule shown to the member before they confirm. */
  schedule?: WithdrawalScheduleConfig;
  onSetUpPayout?: () => void;
  onSubmit?: (amount: number) => Promise<void>;
};

type Stage = "form" | "processing" | "success" | "error";

export function WithdrawModal({
  open,
  onClose,
  availableBalance,
  payoutMethod,
  schedule,
  onSetUpPayout,
  onSubmit,
}: Props) {
  const [amount, setAmount] = useState(0);
  const [stage, setStage] = useState<Stage>("form");
  const [error, setError] = useState<string | null>(null);

  const hasPayout = !!payoutMethod;
  const minAmount = schedule?.minAmount ?? 0;
  const belowMin = amount > 0 && amount < minAmount;
  const walletTooLow = availableBalance < minAmount;
  const canSubmit = amount > 0 && amount >= minAmount && amount <= availableBalance && hasPayout;
  const releaseAt = schedule ? releaseDateFor(Date.now(), schedule) : null;

  function close() {
    onClose();
    setTimeout(() => {
      setStage("form");
      setAmount(0);
      setError(null);
    }, 250);
  }

  async function submit() {
    if (!canSubmit) return;
    setStage("processing");
    setError(null);
    try {
      if (onSubmit) {
        await onSubmit(amount);
      } else {
        // No persistence wired (demo mode); simulate delay
        await new Promise((r) => setTimeout(r, 1200));
      }
      setStage("success");
    } catch (err) {
      setError(friendlyError(err, "Withdrawal failed"));
      setStage("error");
    }
  }

  return (
    <Modal open={open} onClose={close} title="Request withdrawal">
      {stage === "form" && (
        <div className="flex flex-col gap-4">
          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">
              Amount
            </label>
            <div className="flex items-center gap-2.5 px-3 py-2.5 bg-canvas border border-border rounded-lg focus-within:border-gold/40">
              <span className="text-[16px] text-text-subtle">₱</span>
              <input
                type="number"
                value={amount || ""}
                onChange={(e) => setAmount(Math.max(0, parseFloat(e.target.value) || 0))}
                placeholder="0.00"
                className="flex-1 bg-transparent text-[18px] font-medium font-mono text-text outline-none"
              />
              <button
                onClick={() => setAmount(availableBalance)}
                className="text-[10px] px-2 py-1 bg-gold/15 text-gold rounded-full"
              >
                Max
              </button>
            </div>
            <p className="text-[10px] text-text-subtle mt-1.5 m-0">
              Available: <span className="font-mono text-text">{formatPHP(availableBalance)}</span>
              {minAmount > 0 && (
                <> · Minimum: <span className="font-mono text-text">{formatPHP(minAmount)}</span></>
              )}
            </p>
            {walletTooLow ? (
              <p className="text-[11px] text-red mt-1.5 m-0">
                You need at least {formatPHP(minAmount)} in your wallet to withdraw.
              </p>
            ) : belowMin ? (
              <p className="text-[11px] text-red mt-1.5 m-0">
                The minimum withdrawal is {formatPHP(minAmount)}.
              </p>
            ) : amount > availableBalance ? (
              <p className="text-[11px] text-red mt-1.5 m-0">That is more than your available balance.</p>
            ) : null}
          </div>

          <div>
            <label className="block text-[10px] text-text-muted uppercase tracking-wider mb-1.5">
              Destination
            </label>
            {payoutMethod ? (
              <div className="flex items-center gap-3 px-3 py-2.5 bg-canvas border border-border rounded-lg">
                <div className="w-8 h-8 rounded-md bg-blue/15 flex items-center justify-center shrink-0">
                  {payoutMethod.type === "bankTransfer" ? (
                    <Building2 className="w-4 h-4 text-blue" />
                  ) : (
                    <Wallet className="w-4 h-4 text-blue" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[12px] m-0 truncate">
                    {payoutMethod.type === "bankTransfer" && payoutMethod.bankName
                      ? payoutMethod.bankName
                      : PAYOUT_METHOD_LABELS[payoutMethod.type]}
                    <span className="text-text-subtle"> · {payoutMethod.accountName}</span>
                  </p>
                  <p className="text-[10px] text-text-subtle mt-0.5 m-0 font-mono">
                    {shortPayoutLabel(payoutMethod)}
                  </p>
                </div>
                {onSetUpPayout && (
                  <button
                    onClick={onSetUpPayout}
                    className="text-[10px] text-gold hover:brightness-110 transition"
                  >
                    Change
                  </button>
                )}
              </div>
            ) : (
              <button
                onClick={onSetUpPayout}
                className="w-full flex items-center gap-3 px-3 py-2.5 bg-canvas border border-dashed border-gold/40 rounded-lg text-left hover:border-gold/60 transition"
              >
                <div className="w-8 h-8 rounded-md bg-gold/15 flex items-center justify-center shrink-0">
                  <AlertCircle className="w-4 h-4 text-gold" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[12px] m-0 text-gold">Set up a mode of payout</p>
                  <p className="text-[10px] text-text-subtle mt-0.5 m-0">
                    Required before you can withdraw
                  </p>
                </div>
              </button>
            )}
          </div>

          <div className="bg-canvas/50 rounded-lg p-3 border border-border">
            <div className="flex justify-between text-[11px]">
              <span className="text-text-muted">Processing fee</span>
              <span className="font-mono">{formatPHP(0)}</span>
            </div>
            <div className="flex justify-between text-[11px] mt-1">
              <span className="text-text-muted">You&apos;ll receive</span>
              <span className="font-mono font-medium">{formatPHP(amount)}</span>
            </div>
          </div>

          {/* Release schedule — the member sees exactly when this payout is due before confirming. */}
          <div className={cn("rounded-lg p-3 border flex gap-3", releaseAt ? "bg-gold/[0.06] border-gold/30" : "bg-canvas/50 border-border")}>
            <CalendarClock className={cn("w-4 h-4 shrink-0 mt-0.5", releaseAt ? "text-gold" : "text-text-subtle")} />
            <div className="min-w-0">
              {releaseAt ? (
                <>
                  <p className="text-[12px] m-0 text-text">
                    Scheduled release: <span className="font-medium text-gold">{formatReleaseDate(releaseAt)}</span>
                    <span className="text-text-subtle"> ({relativeReleaseLabel(releaseAt)})</span>
                  </p>
                  <p className="text-[10px] text-text-subtle mt-1 m-0">{describeSchedule(schedule!)}</p>
                  {schedule?.note && <p className="text-[10px] text-text-subtle mt-1 m-0">{schedule.note}</p>}
                </>
              ) : (
                <p className="text-[10px] text-text-subtle m-0">Released once approved by the admin.</p>
              )}
            </div>
          </div>

          <div className="flex gap-2">
            <button
              onClick={close}
              className="flex-1 py-2.5 border border-border-strong rounded-lg text-[12px] text-text-muted hover:bg-card-elev transition"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className={cn(
                "flex-1 py-2.5 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 transition",
                canSubmit
                  ? "bg-gold text-gold-dark hover:brightness-110"
                  : "bg-card-elev text-text-subtle cursor-not-allowed"
              )}
            >
              Confirm withdrawal <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {stage === "processing" && (
        <div className="py-8 flex flex-col items-center gap-3">
          <Loader2 className="w-7 h-7 text-gold animate-spin" />
          <p className="text-[12px] text-text-muted m-0">Processing withdrawal…</p>
        </div>
      )}

      {stage === "success" && (
        <div className="py-6 flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-full bg-green/15 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6 text-green" />
          </div>
          <div>
            <p className="text-[14px] font-medium m-0">Withdrawal submitted</p>
            <p className="text-[11px] text-text-muted mt-1 m-0">
              <span className="font-mono">{formatPHP(amount)}</span>
              {payoutMethod ? ` to ${shortPayoutLabel(payoutMethod)}` : ""}
            </p>
            <p className="text-[10px] text-text-subtle mt-1 m-0">
              {releaseAt
                ? <>Scheduled for release on <span className="text-gold">{formatReleaseDate(releaseAt, { withYear: true })}</span> — funds are held until then.</>
                : "Pending admin approval — funds are held until then."}
            </p>
          </div>
          <button
            onClick={close}
            className="mt-2 px-5 py-2 bg-gold text-gold-dark rounded-lg text-[12px] font-medium"
          >
            Done
          </button>
        </div>
      )}

      {stage === "error" && (
        <div className="py-6 flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-full bg-red/15 flex items-center justify-center">
            <AlertCircle className="w-6 h-6 text-red" />
          </div>
          <div>
            <p className="text-[14px] font-medium m-0">Withdrawal failed</p>
            <p className="text-[11px] text-text-muted mt-1 m-0">{error}</p>
          </div>
          <button
            onClick={() => setStage("form")}
            className="mt-2 px-5 py-2 bg-card-elev border border-border-strong rounded-lg text-[12px]"
          >
            Try again
          </button>
        </div>
      )}
    </Modal>
  );
}
