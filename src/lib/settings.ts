"use client";

import type { ChristmasConfig } from "./christmas";
import type { MusicConfig } from "./christmas-music";
import { useEffect, useState } from "react";
import { doc, onSnapshot, setDoc, type Firestore } from "firebase/firestore";
import { getFirebase } from "./firebase";
import { DEFAULT_COMP_PLAN, type CompPlanConfig } from "./compplan-config";
import { DEFAULT_WITHDRAWAL_SCHEDULE, type WithdrawalScheduleConfig } from "./withdrawalSchedule";

export type PaymentMethodConfig = {
  enabled: boolean;
  accountName: string;
  accountNumber: string; // generic field — can be card no, phone, account no
  extra?: string; // bank name (for bank transfer), notes, etc.
  qrCodeUrl?: string; // Firebase Storage download URL for the QR image
  qrCodePath?: string; // Storage path, kept so we can delete the old file on re-upload
};

export type PaymentMethodsConfig = {
  gotyme: PaymentMethodConfig;
  gcash: PaymentMethodConfig;
  bankTransfer: PaymentMethodConfig;
};

export type AiTradingProvider = "binance" | "okx" | "kraken" | "custom";

export type AiTradingConfig = {
  enabled: boolean;
  provider: AiTradingProvider;
  apiEndpoint: string;
  apiKey: string;
  apiSecret: string;
  unlockThreshold: number; // wallet balance required to unlock (default ₱100,000)
  supportedPairs: string[]; // e.g. ["BTC/USDT", "ETH/USDT"]
};

export const DEFAULT_AI_TRADING: AiTradingConfig = {
  enabled: false,
  provider: "binance",
  apiEndpoint: "",
  apiKey: "",
  apiSecret: "",
  unlockThreshold: 100000,
  supportedPairs: ["BTC/USDT", "ETH/USDT", "SOL/USDT"],
};

export type GameAccessRequirement = {
  enabled: boolean;
  requiredPlanId: string;
  requiredPlanName: string;
  minInvestment: number;
};

export const DEFAULT_GAME_ACCESS: GameAccessRequirement = {
  enabled: false,
  requiredPlanId: "",
  requiredPlanName: "",
  minInvestment: 0,
};

/** What members and moderators may post in the Community Room (admin toggles). */
export type CommunityConfig = {
  membersImages: boolean;
  membersVideo: boolean;
  membersLinks: boolean;
  modsVideo: boolean;
  modsLinks: boolean;
  /** Show the "Team Leader" chip after a Team Leader's name in the room. */
  tlBadges: boolean;
  /** Days before their join date a member can read back in the room and "from join" rooms (default 30). */
  historyBackDays?: number;
  /** Members with no plan can read and react but not post (rules enforce it). */
  chatLock?: Partial<ChatLockConfig>;
};

/** Chat lock (Admin › Community › Chat lock). Must match functions/src/chatLock.ts. */
export type ChatLockMode = "ever" | "active";
export type ChatLockConfig = {
  on: boolean;
  /** "ever" = members whose plan was approved at least once can chat; "active" = a plan running now. */
  mode: ChatLockMode;
  /** Locked members may still react. */
  reactions: boolean;
  /** The pop-up offers private chats with Team Leaders. */
  tlOn: boolean;
  /** Team Leaders the pop-up lists. */
  tls: string[];
  /** Also list the member's own Team Leader (nearest one up their invite chain). */
  ownTl: boolean;
  text: string;
};
export const DEFAULT_CHAT_LOCK_TEXT = "Activate your first plan to chat in the community.\nHave a question? Our Admin support team is happy to help.";
export const DEFAULT_CHAT_LOCK: ChatLockConfig = { on: false, mode: "ever", reactions: true, tlOn: true, tls: [], ownTl: true, text: DEFAULT_CHAT_LOCK_TEXT };
export function chatLockOf(c: { chatLock?: Partial<ChatLockConfig> } | undefined): ChatLockConfig {
  const x = c?.chatLock ?? {};
  return {
    ...DEFAULT_CHAT_LOCK,
    ...x,
    mode: x.mode === "active" ? "active" : "ever",
    tls: Array.isArray(x.tls) ? x.tls : [],
    text: typeof x.text === "string" && x.text.trim() ? x.text : DEFAULT_CHAT_LOCK_TEXT,
  };
}
export const DEFAULT_HISTORY_BACK_DAYS = 30;
export const MAX_HISTORY_BACK_DAYS = 365;
export const DEFAULT_COMMUNITY: CommunityConfig = {
  membersImages: true,
  membersVideo: false,
  membersLinks: false,
  modsVideo: true,
  modsLinks: true,
  tlBadges: true,
};

/** Upload caps for one chat (admin-set). Sizes in MB, length in seconds. */
export type UploadLimits = { imageMB: number; videoMB: number; videoSeconds: number };
export type UploadsConfig = { room: UploadLimits; inbox: UploadLimits };
export const DEFAULT_UPLOAD_LIMITS: UploadLimits = { imageMB: 15, videoMB: 15, videoSeconds: 30 };
export const DEFAULT_UPLOADS: UploadsConfig = { room: DEFAULT_UPLOAD_LIMITS, inbox: DEFAULT_UPLOAD_LIMITS };
/** Hard ceilings the admin cannot exceed (mobile uploads fail and bandwidth costs climb above this). */
export const MAX_UPLOAD_MB = 200;
export const MAX_VIDEO_SECONDS_CAP = 600;
/** Clean one set of limits: whole MB within 1–200, seconds within 5–600, defaults for anything odd. */
export function cleanUploadLimits(v: Partial<UploadLimits> | null | undefined): UploadLimits {
  const mb = (x: unknown, d: number) => { const n = Math.round(Number(x)); return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_UPLOAD_MB) : d; };
  const sec = (x: unknown, d: number) => { const n = Math.round(Number(x)); return Number.isFinite(n) && n >= 5 ? Math.min(n, MAX_VIDEO_SECONDS_CAP) : d; };
  return { imageMB: mb(v?.imageMB, 15), videoMB: mb(v?.videoMB, 15), videoSeconds: sec(v?.videoSeconds, 30) };
}
export function uploadLimitsFor(settings: PlatformSettings, chat: "room" | "inbox"): UploadLimits {
  return cleanUploadLimits(settings.uploads?.[chat]);
}

/** Admin › Settings › Security. The server reads the same values (functions/src/moderation.ts). */
export type SecurityConfig = { blockThrowaway?: boolean; signupsPerIpPerDay?: number; botCheck?: boolean; bannedMessage?: string; blockBannedDevices?: boolean };

/** Payment receipts (placements, top-ups, event slots): admin-set size limit in MB. */
export const DEFAULT_RECEIPT_MB = 5;
export const MAX_RECEIPT_MB = 50;
/** The receipt limit in MB: a whole number within 1–50, 5 when unset or odd (the Storage rule says the same). */
export function receiptLimitMB(settings: PlatformSettings): number {
  const n = Number(settings.receiptMaxMB);
  return Number.isInteger(n) && n >= 1 && n <= MAX_RECEIPT_MB ? n : DEFAULT_RECEIPT_MB;
}

/** The greeting a new member gets on first sign-in (pop-up + first message in their private chat). */
export type WelcomeConfig = { enabled: boolean; text: string };
export const DEFAULT_WELCOME_TEXT =
  "Welcome to Investure, {{name}}!\n\nCongratulations on joining — we're glad to have you. If you have any question, big or small, just message us and we'll reply right here in the app.";
export const DEFAULT_WELCOME: WelcomeConfig = { enabled: true, text: DEFAULT_WELCOME_TEXT };
/** Fill in {{name}}. */
export function fillWelcome(text: string, firstName: string): string {
  return text.replace(/\{\{\s*name\s*\}\}/gi, firstName || "there");
}

/** "Payout sent" message from Admin in the member's chat when a withdrawal is marked released. */
export type PayoutMessageConfig = { enabled: boolean; text: string };
export const DEFAULT_PAYOUT_MESSAGE =
  "Hello {name}, Good Day! 💙\n\nYour payout of {amount} has been successfully sent! Kindly check your registered payout account and confirm once received. Thank you for your continued trust and support!";

/** "Placement approved" congratulations chat message (Admin › Placement requests › Message). */
export type PlacementMessageSource = "request" | "manual" | "wallet" | "event";
export type PlacementMessageConfig = { enabled: boolean; text: string; sources: Partial<Record<PlacementMessageSource, boolean>> };
/** Must match DEFAULT_PLACEMENT_MESSAGE in functions/src/placementMessage.ts. */
export const DEFAULT_PLACEMENT_MESSAGE =
  "Congratulations {name}! 🎉\n\nYour placement {plan} {term} Plan of {amount} has been approved and is now active.\n\nThank you for your trust in Investure Capital. We're excited to grow with you! 💙";

/** Push notifications (Admin › Community › Push). Hours are Manila time, 0–23. */
export type PushConfig = {
  /** The community room digest ("N new messages in the community"). */
  digest: boolean;
  /** How often the digest checks the room, minutes (floor 5). */
  intervalMin: number;
  /** A member is not pushed about the room again within this many minutes unless they opened the app. */
  cooldownMin: number;
  quietFrom: number;
  quietTo: number;
  /** One push per direct message / admin reply. */
  dm: boolean;
  /** One push per account update (payouts, withdrawals, events). */
  account: boolean;
  /** While on, every push goes only to the members listed at RTDB push/testers. */
  testersOnly: boolean;
};
export const DEFAULT_PUSH: PushConfig = { digest: true, intervalMin: 15, cooldownMin: 30, quietFrom: 22, quietTo: 7, dm: true, account: true, testersOnly: false };
export const MIN_PUSH_INTERVAL_MIN = 5;

export type PlatformSettings = {
  vaultDailyRate: number; // percent, e.g. 1.0
  vaultLockDays: number;
  starterBalance: number;
  autoSeed: boolean;
  maintenanceMode: boolean;
  paymentMethods?: PaymentMethodsConfig;
  aiTrading?: AiTradingConfig;
  gameAccess?: GameAccessRequirement;
  /** Compensation plan numbers (rates, terms, bonuses, referral levels). */
  compPlan?: Partial<CompPlanConfig>;
  /** When requested withdrawals are released (e.g. Mon–Thu → Friday, Fri–Sun → Monday). */
  withdrawalSchedule?: WithdrawalScheduleConfig;
  /** Community Room posting permissions (pictures / video / links, per role). */
  community?: Partial<CommunityConfig>;
  /** Admin office hours + automatic reply in the Admin chat (see officeHours.ts). */
  officeHours?: Partial<import("./officeHours").OfficeHoursConfig>;
  /** Upload size / length caps for the Community Room and the admin chat. */
  uploads?: Partial<Record<"room" | "inbox", Partial<UploadLimits>>>;
  /** Payment receipt size limit in MB (1–50; 5 when unset). */
  receiptMaxMB?: number;
  /** Sign-up protection and the banned-member message (Admin › Settings › Security). */
  security?: SecurityConfig;
  /** Masterlist: how many recent months members may open, and whether month totals are shown. */
  masterlist?: { windowMonths?: number; showTotals?: boolean; archiveNote?: string };
  /** New-member welcome (pop-up + first private-chat message). */
  welcome?: Partial<WelcomeConfig>;
  /** "Payout sent" chat message (Admin › Withdrawals › Message). */
  payoutMessage?: Partial<PayoutMessageConfig>;
  /** "Placement approved" chat message (Admin › Placement requests › Message). */
  placementMessage?: Partial<PlacementMessageConfig>;
  /** Admin-arranged member menu: page order per group, and hidden pages (see lib/nav). */
  menu?: { groups?: { items?: string[] }[]; hidden?: string[] };
  /** Push notifications: community digest timing, quiet hours, per-kind switches. */
  push?: Partial<PushConfig>;
  /** Christmas season in the Community Room (Santa flyby + countdown). */
  christmas?: Partial<ChristmasConfig>;
  /** Songs that play during the snow (Admin › Christmas › Santa drops). */
  christmasMusic?: Partial<MusicConfig>;
  /** New Year "Pop 2027" (Admin › New Year): status, dates, round timing, show songs. */
  newYear?: Partial<import("./newyear").NyConfig>;
  updatedAt?: number;
  updatedBy?: string;
};

export const DEFAULT_PAYMENT_METHODS: PaymentMethodsConfig = {
  gotyme: { enabled: false, accountName: "", accountNumber: "" },
  gcash: { enabled: false, accountName: "", accountNumber: "" },
  bankTransfer: { enabled: false, accountName: "", accountNumber: "", extra: "" },
};

// 2 MB cap so we don't accidentally store giant photos in the QR slot.
export const MAX_QR_BYTES = 2 * 1024 * 1024;

export const DEFAULT_SETTINGS: PlatformSettings = {
  vaultDailyRate: 1.0,
  vaultLockDays: 365,
  starterBalance: 0,
  autoSeed: false,
  maintenanceMode: false,
  paymentMethods: DEFAULT_PAYMENT_METHODS,
  aiTrading: DEFAULT_AI_TRADING,
  gameAccess: DEFAULT_GAME_ACCESS,
  compPlan: DEFAULT_COMP_PLAN,
  withdrawalSchedule: DEFAULT_WITHDRAWAL_SCHEDULE,
  community: DEFAULT_COMMUNITY,
  uploads: DEFAULT_UPLOADS,
};

export type PaymentMethodId = "gotyme" | "gcash" | "bankTransfer";

export const PAYMENT_METHOD_LABELS: Record<PaymentMethodId, string> = {
  gotyme: "GoTyme",
  gcash: "GCash",
  bankTransfer: "Bank transfer",
};

export function settingsRef(db: Firestore) {
  return doc(db, "settings", "platform");
}

/** Admin-only record for exchange credentials (rules: admins read/write, members nothing). */
export function aiSecretsRef(db: Firestore) {
  return doc(db, "admin_private", "aiTrading");
}

export type AiSecrets = { apiKey: string; apiSecret: string };

export async function saveSettings(
  db: Firestore,
  patch: Partial<PlatformSettings>,
  uid?: string
): Promise<void> {
  // `settings/platform` is downloaded by every member's browser, so credentials
  // never go into it: they are split off into the admin-only record and the
  // public copy always carries blanks.
  let publicPatch: Partial<PlatformSettings> = patch;
  if (patch.aiTrading) {
    const { apiKey, apiSecret, ...rest } = patch.aiTrading;
    await setDoc(aiSecretsRef(db), { apiKey: apiKey ?? "", apiSecret: apiSecret ?? "", updatedAt: Date.now(), updatedBy: uid ?? null }, { merge: true });
    publicPatch = { ...patch, aiTrading: { ...rest, apiKey: "", apiSecret: "" } };
  }
  await setDoc(
    settingsRef(db),
    { ...publicPatch, updatedAt: Date.now(), updatedBy: uid ?? null },
    { merge: true }
  );
}

/** Admin settings form only: the stored exchange credentials. */
export function useAiSecrets(enabled: boolean) {
  const [secrets, setSecrets] = useState<Partial<AiSecrets>>({});
  const [loading, setLoading] = useState(enabled);
  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const { db } = getFirebase();
    if (!db) {
      setLoading(false);
      return;
    }
    return onSnapshot(
      aiSecretsRef(db),
      (snap) => {
        const d = (snap.data() as Partial<AiSecrets> | undefined) ?? {};
        setSecrets({ ...(d.apiKey ? { apiKey: d.apiKey } : {}), ...(d.apiSecret ? { apiSecret: d.apiSecret } : {}) });
        setLoading(false);
      },
      () => setLoading(false),
    );
  }, [enabled]);
  return { secrets, loading };
}

export function useSettings() {
  const [settings, setSettings] = useState<PlatformSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const { db } = getFirebase();
    if (!db) {
      setLoading(false);
      return;
    }
    const unsub = onSnapshot(
      settingsRef(db),
      (snap) => {
        if (snap.exists()) {
          setSettings({ ...DEFAULT_SETTINGS, ...(snap.data() as PlatformSettings) });
        } else {
          setSettings(DEFAULT_SETTINGS);
        }
        setLoading(false);
      },
      (err) => {
        console.warn("settings subscription error, using defaults:", err);
        setSettings(DEFAULT_SETTINGS);
        setLoading(false);
      }
    );
    return unsub;
  }, []);

  return { settings, loading };
}
