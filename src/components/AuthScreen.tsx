"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  Mail,
  Lock,
  User as UserIcon,
  Eye,
  EyeOff,
  ArrowRight,
  TrendingUp,
  Wallet,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Gift,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { friendlyAuthError, hasStaffWord, STAFF_NAME_MESSAGE } from "@/lib/authErrors";
import { getBanNotice, checkSignup, banNoticeText, deviceIdSure, DEFAULT_BANNED_MESSAGE } from "@/lib/moderation";

/** The Firebase error code, if any. */
const codeOf = (err: unknown) => (typeof err === "object" && err !== null && "code" in err ? String((err as { code: unknown }).code) : "");

type Mode = "signin" | "signup";

export function AuthScreen({ defaultMode = "signin" }: { defaultMode?: Mode }) {
  const router = useRouter();
  const { signIn, signUp, signInWithGoogle, resetPassword, demoMode } = useAuth();
  const [mode, setMode] = useState<Mode>(defaultMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [referralCode, setReferralCode] = useState<string | null>(null);

  // A banned account: the admin's message (and end date for a temporary ban), never a technical error.
  const [suspended, setSuspended] = useState<string | null>(null);
  async function showSuspended(forEmail: string) {
    try {
      const n = await getBanNotice(forEmail);
      setSuspended(banNoticeText(n.banned ? n : { message: DEFAULT_BANNED_MESSAGE }));
    } catch {
      setSuspended(DEFAULT_BANNED_MESSAGE);
    }
  }
  // signed out by a ban while using the app
  useEffect(() => {
    try {
      const e = sessionStorage.getItem("investure.bannedEmail");
      if (e) { sessionStorage.removeItem("investure.bannedEmail"); void showSuspended(e); }
    } catch { /* ignore */ }
  }, []);

  const isSignup = mode === "signup";
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const passwordsMatch = confirm.length > 0 && confirm === password;

  // Capture an inbound referral code (?ref=CODE). Read from window to stay
  // SSR-safe and avoid a useSearchParams Suspense boundary on this route.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const ref = new URLSearchParams(window.location.search).get("ref");
    if (ref) {
      setReferralCode(ref.trim().toUpperCase());
      setMode("signup"); // an invite implies they're creating an account
    }
  }, []);

  function switchMode(next: Mode) {
    setMode(next);
    setConfirm("");
    setError(null);
    setNotice(null);
  }

  async function onGoogle() {
    setError(null);
    setNotice(null);
    setGoogleBusy(true);
    try {
      if (demoMode) {
        router.push("/dashboard");
        return;
      }
      await signInWithGoogle(referralCode ?? undefined);
      router.push("/dashboard");
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "";
      // User dismissed the popup — not an error worth showing.
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return;
      }
      if (code === "auth/user-disabled") {
        setSuspended(DEFAULT_BANNED_MESSAGE);
        return;
      }
      setError(friendlyAuthError(err, "Google sign-in didn't work. Please try again, or use your email instead."));
    } finally {
      setGoogleBusy(false);
    }
  }

  async function onForgotPassword() {
    setNotice(null);
    if (!emailOk) {
      setError("Enter your email above, then tap “Forgot?” to get a reset link.");
      return;
    }
    setError(null);
    setResetting(true);
    try {
      if (demoMode) {
        setNotice(`Demo mode — a reset link would be sent to ${email}.`);
        return;
      }
      await resetPassword(email);
      setNotice(`Password reset link sent to ${email}. Check your inbox and spam.`);
    } catch (err) {
      setError(friendlyAuthError(err, "We couldn't send the reset link. Please check the email and try again."));
    } finally {
      setResetting(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (demoMode) {
        router.push("/dashboard");
        return;
      }
      if (isSignup && password !== confirm) {
        setError("The two passwords don't match. Please type the same password in both boxes.");
        return;
      }
      if (isSignup && hasStaffWord(name)) {
        setError(STAFF_NAME_MESSAGE);
        return;
      }
      if (isSignup) {
        // temporary-inbox emails and banned members' devices are refused (admin switches); asked before any account is made
        const check = await checkSignup(email, await deviceIdSure()).catch(() => ({ ok: true as boolean, message: undefined as string | undefined }));
        if (!check.ok) { setError(check.message ?? "Please use a different email address."); return; }
        await signUp(name, email, password, referralCode ?? undefined);
      } else await signIn(email, password, remember);
      router.push("/dashboard");
    } catch (err) {
      if (codeOf(err) === "auth/user-disabled") { await showSuspended(email); return; }
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#060a14] text-white flex flex-col">
      {/* ambient spotlight + orbs */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: "radial-gradient(58% 52% at 50% 38%, rgba(29,63,120,0.5), transparent 72%)" }}
      />
      <div
        className="pointer-events-none absolute -left-32 top-0 w-[380px] h-[380px] rounded-full opacity-50"
        style={{ background: "radial-gradient(circle, #A78BFA 0%, transparent 68%)", animation: "auth-orb 9s ease-in-out infinite" }}
      />
      <div
        className="pointer-events-none absolute -right-32 bottom-0 w-[420px] h-[420px] rounded-full opacity-40"
        style={{ background: "radial-gradient(circle, #3DD598 0%, transparent 68%)", animation: "auth-orb 11s ease-in-out infinite reverse" }}
      />

      {/* compounding curve backdrop */}
      <svg
        className="pointer-events-none absolute inset-x-0 bottom-0 w-full h-[62vh] min-h-[360px]"
        viewBox="0 0 1000 400"
        preserveAspectRatio="none"
        aria-hidden
      >
        <defs>
          <linearGradient id="authArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3DD598" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#3DD598" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="authLine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#4F8EF7" />
            <stop offset="55%" stopColor="#3DD598" />
            <stop offset="100%" stopColor="#F5C66B" />
          </linearGradient>
        </defs>
        <g stroke="#16223c" strokeWidth="1">
          <line x1="0" y1="130" x2="1000" y2="130" />
          <line x1="0" y1="230" x2="1000" y2="230" />
          <line x1="0" y1="330" x2="1000" y2="330" />
        </g>
        <path d="M0 380 Q250 362 420 302 T720 150 Q860 72 1000 22 L1000 400 L0 400 Z" fill="url(#authArea)" />
        <path
          d="M0 380 Q250 362 420 302 T720 150 Q860 72 1000 22"
          fill="none"
          stroke="url(#authLine)"
          strokeWidth="2.5"
          strokeLinecap="round"
          style={{ strokeDasharray: 2200, strokeDashoffset: 2200, animation: "auth-draw 2.2s ease-out 0.25s forwards" }}
        />
      </svg>

      {/* header */}
      <header className="relative z-10 flex items-center gap-3 px-6 sm:px-10 py-6">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-gold" strokeWidth={2.25} />
          <span className="font-medium text-[16px]">Investure</span>
        </div>
        {demoMode && (
          <span className="ml-auto text-[9px] font-medium bg-blue/15 text-blue px-2 py-0.5 rounded-full">Demo mode</span>
        )}
      </header>

      {/* main */}
      <main className="relative z-10 flex-1 flex flex-col lg:flex-row items-center justify-center gap-8 lg:gap-16 px-6 sm:px-10 pb-12">
        {/* headline */}
        <div className="max-w-md text-center lg:text-left">
          <p className="text-[11px] tracking-[0.22em] text-vault-muted m-0 mb-3">GET PAID EVERY 5 DAYS</p>
          <h1
            className="m-0 leading-tight"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(30px,4.6vw,46px)" }}
          >
            Place capital.
            <br />
            <span className="text-gold">Get paid every 5 days.</span>
          </h1>
          <p className="text-[13px] text-white/60 mt-4 m-0 leading-relaxed max-w-sm mx-auto lg:mx-0">
            10% of your placement lands in your wallet every 5 days. Your capital comes back with the final payout — longer terms add a Locked-In Bonus on top.
          </p>
          <div className="flex flex-col gap-2.5 mt-6 max-w-sm mx-auto lg:mx-0">
            <PathCard
              icon={Wallet}
              tone="green"
              title="5 Days Income"
              body="₱100 every 5 days for every ₱1,000 placed, credited straight to your wallet."
            />
            <PathCard
              icon={Lock}
              tone="vault"
              title="Locked-In Bonus"
              body="Choose a 3- or 6-month term and receive a bonus with your final payout."
            />
          </div>
        </div>

        {/* glass panel */}
        <div
          className="w-full max-w-[380px] rounded-3xl border border-white/12 p-6 sm:p-7"
          style={{
            background: "rgba(255,255,255,0.04)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.04), 0 24px 60px rgba(0,0,0,0.5)",
          }}
        >
          {/* segmented control */}
          <div className="flex bg-black/30 border border-white/10 rounded-full p-1 mb-5">
            {(["signin", "signup"] as const).map((m) => (
              <button
                key={m}
                onClick={() => switchMode(m)}
                className={
                  "flex-1 py-1.5 rounded-full text-[12px] font-medium transition " +
                  (mode === m ? "bg-gold text-gold-dark" : "text-white/60 hover:text-white")
                }
              >
                {m === "signin" ? "Sign in" : "Create account"}
              </button>
            ))}
          </div>

          {isSignup && referralCode && (
            <div className="flex items-center gap-2 px-3 py-2 mb-3 rounded-lg bg-green/12 border border-green/25 text-[11px] text-green">
              <Gift className="w-3.5 h-3.5 shrink-0" />
              <span>
                Invited with code <span className="font-semibold tracking-wide">{referralCode}</span> — your
                referrer earns a commission when you place capital.
              </span>
            </div>
          )}

          {!isSignup && (
            <p className="text-[12px] text-white/55 m-0 mb-4">
              Sign in to your dashboard.
            </p>
          )}

          <button
            type="button"
            onClick={onGoogle}
            disabled={googleBusy || busy}
            className="w-full py-2.5 mb-3 rounded-xl bg-white text-[#1f2328] text-[13px] font-medium flex items-center justify-center gap-2.5 hover:bg-white/90 transition disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {googleBusy ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <GoogleIcon className="w-4 h-4" />
            )}
            {isSignup ? "Sign up with Google" : "Continue with Google"}
          </button>

          <div className="flex items-center gap-3 mb-3">
            <span className="h-px flex-1 bg-white/10" />
            <span className="text-[10px] text-white/35 uppercase tracking-wider">or use email</span>
            <span className="h-px flex-1 bg-white/10" />
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            {isSignup && (
              <Field label="Full name" icon={UserIcon}>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Juan Dela Cruz"
                  className="flex-1 bg-transparent text-[13px] outline-none text-white placeholder:text-white/30"
                  required={!demoMode}
                  autoComplete="name"
                />
              </Field>
            )}

            <Field label="Email" icon={Mail}>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@email.com"
                className="flex-1 bg-transparent text-[13px] outline-none text-white placeholder:text-white/30"
                required={!demoMode}
                autoComplete="email"
              />
              {isSignup && email && (
                <CheckCircle2 className={`w-3.5 h-3.5 ${emailOk ? "text-green" : "text-white/30"}`} />
              )}
            </Field>

            <Field
              label="Password"
              icon={Lock}
              rightLabel={!isSignup ? (resetting ? "Sending…" : "Forgot?") : undefined}
              onRightLabelClick={!isSignup ? onForgotPassword : undefined}
              rightLabelDisabled={resetting}
            >
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isSignup ? "At least 6 characters" : "••••••••"}
                className="flex-1 bg-transparent text-[13px] outline-none text-white placeholder:text-white/30"
                required={!demoMode}
                minLength={isSignup ? 6 : undefined}
                autoComplete={isSignup ? "new-password" : "current-password"}
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="text-white/40 hover:text-white transition"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </Field>

            {isSignup && (
              <Field label="Confirm password" icon={Lock}>
                <input
                  type={showPassword ? "text" : "password"}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="Type it again"
                  className="flex-1 bg-transparent text-[13px] outline-none text-white placeholder:text-white/30"
                  required={!demoMode}
                  minLength={6}
                  autoComplete="new-password"
                  aria-invalid={confirm.length > 0 && !passwordsMatch}
                />
                {confirm && (
                  passwordsMatch
                    ? <CheckCircle2 className="w-3.5 h-3.5 text-green" aria-label="Passwords match" />
                    : <span className="text-[10px] text-red whitespace-nowrap">Doesn&apos;t match</span>
                )}
              </Field>
            )}

            {!isSignup && (
              <label className="flex items-center gap-2 mt-0.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="accent-[#3DD598] w-3 h-3"
                />
                <span className="text-[11px] text-white/55">Keep me signed in on this device</span>
              </label>
            )}

            {notice && (
              <div className="flex items-start gap-2 px-3 py-2 bg-green/15 border border-green/30 rounded-lg text-[11px] text-green">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
            )}

            {suspended && (
              <div role="alert" className="mb-3 rounded-xl border border-red/40 bg-red/10 px-4 py-3 text-[13px] text-white flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red" />
                <span><span className="block font-semibold">Account suspended</span>{suspended}</span>
              </div>
            )}
            {error && (
              <div className="flex items-start gap-2 px-3 py-2 bg-red/15 border border-red/30 rounded-lg text-[11px] text-red">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-1 py-2.5 bg-gold text-gold-dark rounded-xl text-[13px] font-semibold flex items-center justify-center gap-2 hover:brightness-110 transition disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> {isSignup ? "Creating account…" : "Signing in…"}
                </>
              ) : (
                <>
                  {isSignup ? "Create account" : "Sign in"} <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

function Field({
  label,
  icon: Icon,
  rightLabel,
  onRightLabelClick,
  rightLabelDisabled,
  children,
}: {
  label: string;
  icon: typeof Mail;
  rightLabel?: string;
  onRightLabelClick?: () => void;
  rightLabelDisabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex justify-between mb-1.5">
        <label className="text-[10px] text-white/45 uppercase tracking-wider">{label}</label>
        {rightLabel && (
          <button
            type="button"
            onClick={onRightLabelClick}
            disabled={rightLabelDisabled}
            className="text-[10px] text-gold hover:underline disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {rightLabel}
          </button>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-white/[0.05] border border-white/10 focus-within:border-gold/50 transition">
        <Icon className="w-4 h-4 text-white/40 shrink-0" />
        {children}
      </div>
    </div>
  );
}

function PathCard({
  icon: Icon,
  tone,
  title,
  body,
}: {
  icon: typeof Wallet;
  tone: "green" | "vault";
  title: string;
  body: string;
}) {
  const color = tone === "vault" ? "#A78BFA" : "#3DD598";
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-left">
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
        style={{ background: `${color}22`, color }}
      >
        <Icon className="w-4 h-4" />
      </div>
      <div>
        <p className="m-0 text-[13px] font-medium text-white">{title}</p>
        <p className="m-0 text-[11px] text-white/55 mt-0.5 leading-snug">{body}</p>
      </div>
    </div>
  );
}
