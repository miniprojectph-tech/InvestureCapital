"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, Search, Download, Save, RotateCcw, CheckCircle2, AlertCircle, Trash2, KeyRound, Eye, Users, Pencil, Gift, Wallet, Layers, Gamepad2, UserPlus, UserMinus, Tag, X, Ban, ShieldAlert, Volume2, VolumeX, Network, Fingerprint, type LucideIcon } from "lucide-react";
import { TopHeader } from "@/components/TopHeader";
import { AdminTabs, useHashTab } from "@/components/admin/AdminTabs";
import { InvestorTree } from "@/components/admin/InvestorTree";
import { ResponsiveTable } from "@/components/ResponsiveTable";
import { Card, CardHeader } from "@/components/Card";
import { InvestorPlansPanel } from "@/components/admin/InvestorPlansPanel";
import { NoActivePlanPanel, noActivePlanRows } from "@/components/admin/NoActivePlanPanel";
import { MembersExportButton } from "@/components/admin/MembersExportButton";
import { DeleteMemberModal } from "@/components/admin/DeleteMemberModal";
import { ResetPasswordModal } from "@/components/admin/ResetPasswordModal";
import { SetUplineModal } from "@/components/admin/SetUplineModal";
import { AccountTagsPanel } from "@/components/admin/AccountTagsPanel";
import { TagPickerModal } from "@/components/admin/TagPickerModal";
import { TagChips } from "@/components/admin/TagChips";
import { useAccountTags } from "@/lib/accountTags";
import { BanMemberModal } from "@/components/admin/BanMemberModal";
import { MemberDetailsModal } from "@/components/admin/MemberDetailsModal";
import { WalletAdjustModal, type WalletTarget } from "@/components/admin/WalletAdjustModal";
import { WalletAdjustmentsLog } from "@/components/admin/WalletAdjustmentsLog";
import { useActiveBans, useOpenFlags, unbanMember, dismissFlag } from "@/lib/moderation";
import { adminSetMuted, ensureCommunityAdmin, useChatMods, useMutedUsers } from "@/lib/community";
import { formatPHP, cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { getFirebase } from "@/lib/firebase";
import { listInvestors, adminSetJoinedAt, type InvestorRow } from "@/lib/adminQueries";
import { manilaDateTime, toManilaInput } from "@/lib/withdrawals";
import {
  useGameConfig,
  useGamesSettings,
  effectiveDailyCredits,
  adminListGameStates,
  adminSaveGameState,
  adminResetGameState,
  type AdminGameRow,
} from "@/lib/game";

type ChipKey = "vault" | "wallet" | "plans" | "joined" | "games" | "tags" | "inactive" | "tree";
type EditFields = { energy: string; streak: string; weeklyScore: string };

function fmtDate(ms: number) {
  return new Date(ms).toLocaleDateString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function fmtDateShort(ms: number) {
  return new Date(ms).toLocaleDateString("en-PH", {
    month: "short",
    day: "numeric",
    year: "2-digit",
  });
}

function daysAgo(ms: number) {
  const d = Math.floor((Date.now() - ms) / 86_400_000);
  return d === 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
}

function lockDay(lockStartedAt: number | null) {
  if (!lockStartedAt) return 0;
  return Math.max(0, Math.min(365, Math.floor((Date.now() - lockStartedAt) / 86_400_000)));
}

function exportCsvFile(
  rows: Record<string, string | number>[],
  headers: string[],
  filename: string,
) {
  const esc = (v: string | number) => {
    const s = String(v);
    return s.includes(",") || s.includes('"') || s.includes("\n")
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };
  const csv = [
    headers.map(esc).join(","),
    ...rows.map((r) => headers.map((h) => esc(r[h] ?? "")).join(",")),
  ].join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const TAB_LABELS: Record<ChipKey, string> = {
  vault: "Bonuses",
  wallet: "Wallet",
  plans: "Plans",
  joined: "Joined",
  games: "Games",
  tags: "Tags",
  inactive: "No active plan",
  tree: "Tree",
};
const FROM_LABELS: Record<string, string> = { "christmas-gifts": "Christmas › Gifts given", "newyear-winners": "New Year › Winners and gifts", "newyear-players": "New Year › Players" };
/** Rows drawn at first, and added each time the admin reaches the bottom. */
const PAGE_ROWS = 100;

/** Lower case, ñ/é → n/e, extra spaces removed — so "zuniga" finds "Zuñiga" and "Jessielyn  Zatarain". */
function normText(s: string | undefined): string {
  return (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}
/**
 * How well a member matches the search: 0 exact name/email/id, 1 name starts with it,
 * 2 every word starts a word of the name, 3 every word found somewhere; -1 no match.
 */
function searchRank(r: { uid: string; name?: string; email?: string }, raw: string, q: string): number {
  if (!q) return 0;
  if (r.uid === raw.trim()) return 0;
  const name = normText(r.name), email = normText(r.email);
  if (name === q || email === q) return 0;
  if (name.startsWith(q)) return 1;
  const words = q.split(" ");
  const nameWords = name.split(" ");
  if (words.every((w) => nameWords.some((n) => n.startsWith(w)))) return 2;
  if (words.every((w) => name.includes(w) || email.includes(w))) return 3;
  return -1;
}
const TAB_ORDER: ChipKey[] = ["joined", "vault", "wallet", "plans", "games", "tags", "inactive", "tree"];
const TAB_ICONS: Record<ChipKey, LucideIcon> = { joined: Users, vault: Gift, wallet: Wallet, plans: Layers, games: Gamepad2, tags: Tag, inactive: UserMinus, tree: Network };

export default function AdminInvestorsPage() {
  const { user, demoMode } = useAuth();
  const [rows, setRows] = useState<InvestorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  // the list follows the search box a moment later, so typing stays smooth with thousands of members
  const searchQ = useDeferredValue(query);
  const [detailsFor, setDetailsFor] = useState<{ uid: string; name: string; email: string } | null>(null);
  const [sortKey, setSortKey] = useHashTab<ChipKey>(TAB_ORDER, "joined");
  // Opened from a link elsewhere in admin (e.g. Christmas › Gifts given): ?member=<uid>&from=<where>
  const [openedFrom, setOpenedFrom] = useState<string | null>(null);
  // Admin-only account tags: chips, a filter for every list, and the Tags tab report.
  const accountTags = useAccountTags();
  const [tagFilter, setTagFilter] = useState(""); // "" = everyone, "none" = no tag, else a tag id
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [tagFor, setTagFor] = useState<{ uid: string; name: string }[] | null>(null);
  // Bans and review flags (admin-only data)
  const bans = useActiveBans();
  const flags = useOpenFlags();
  const banOf = useMemo(() => new Map(bans.map((b) => [b.uid, b])), [bans]);
  const flagOf = useMemo(() => new Map(flags.map((f) => [f.uid, f])), [flags]);
  const [banning, setBanning] = useState<{ uid: string; name: string; email: string } | null>(null);
  const [modBusy, setModBusy] = useState<string | null>(null);
  // Community mutes: the same list as Admin › Community › Room
  const [chatReady, setChatReady] = useState(false);
  useEffect(() => {
    if (user?.isAdmin) ensureCommunityAdmin().then(setChatReady);
  }, [user?.isAdmin]);
  const mutedUsers = useMutedUsers(chatReady);
  const chatMods = useChatMods(chatReady);
  const mutedIds = useMemo(() => new Set(mutedUsers.map((m) => m.uid)), [mutedUsers]);
  // Wallet tab: balances list vs the adjustments log, and the Adjust dialog
  const [walletView, setWalletView] = useState<"balances" | "adjustments">("balances");
  const [adjusting, setAdjusting] = useState<WalletTarget | null>(null);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [adjustReload, setAdjustReload] = useState(0);
  const hasTag = useCallback((uid: string) => {
    if (!tagFilter) return true;
    if (tagFilter === "banned") return banOf.has(uid);
    if (tagFilter === "flagged") return flagOf.has(uid);
    const ids = (accountTags.links.get(uid) ?? []).filter((id) => accountTags.byId.has(id));
    return tagFilter === "none" ? ids.length === 0 : ids.includes(tagFilter);
  }, [tagFilter, accountTags.links, accountTags.byId, banOf, flagOf]);
  const tagNames = (uid: string) => accountTags.tagsOf(uid).map((t) => t.name).join("; ");
  // No active plan tab: banned and "dummy"-tagged accounts are left out
  const bannedUids = useMemo(() => new Set(bans.map((b) => b.uid)), [bans]);
  const isDummy = useCallback((uid: string) => accountTags.tagsOf(uid).some((t) => /dummy/i.test(t.name)), [accountTags]);
  const inactiveCount = useMemo(() => noActivePlanRows(rows, { banned: bannedUids, isDummy }).list.length, [rows, bannedUids, isDummy]);

  const { config } = useGameConfig();
  const { settings: gamesSettings } = useGamesSettings();
  const dailyCredits = effectiveDailyCredits(config.dailyEnergy, gamesSettings.universalDailyCredits);
  const [gameRows, setGameRows] = useState<AdminGameRow[] | null>(null);
  const [gameLoading, setGameLoading] = useState(false);
  const [edits, setEdits] = useState<Record<string, Partial<EditFields>>>({});
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [gameMsg, setGameMsg] = useState<string | null>(null);
  const [gameErr, setGameErr] = useState<string | null>(null);

  useEffect(() => {
    if (sortKey !== "games" || gameRows !== null || demoMode) return;
    const { db } = getFirebase();
    if (!db) { setGameRows([]); return; }
    setGameLoading(true);
    adminListGameStates(db)
      .then((r) => setGameRows(r))
      .catch((e) => {
        setGameErr(e instanceof Error ? e.message : "Failed to load game states");
        setGameRows([]);
      })
      .finally(() => setGameLoading(false));
  }, [sortKey, gameRows, demoMode]);

  const gameByUid = useMemo(
    () => new Map((gameRows ?? []).map((g) => [g.uid, g])),
    [gameRows]
  );

  function upsertGameRow(row: AdminGameRow) {
    setGameRows((prev) => {
      const list = prev ?? [];
      const i = list.findIndex((g) => g.uid === row.uid);
      if (i === -1) return [...list, row];
      const next = [...list];
      next[i] = row;
      return next;
    });
  }

  function setEdit(uid: string, field: keyof EditFields, value: string) {
    setEdits((e) => ({ ...e, [uid]: { ...e[uid], [field]: value } }));
  }

  async function saveGame(row: {
    uid: string;
    name: string;
    energy: number;
    streak: number;
    weeklyScore: number;
    points: number;
    totalCasts: number;
    collectionCount: number;
  }) {
    const { db } = getFirebase();
    if (!db) return;
    const e = edits[row.uid] ?? {};
    const num = (v: string | undefined, fallback: number) => {
      const n = Number(v);
      return v === undefined || v === "" || Number.isNaN(n) ? fallback : Math.max(0, Math.round(n));
    };
    const energy = num(e.energy, row.energy);
    const streak = num(e.streak, row.streak);
    const weeklyScore = num(e.weeklyScore, row.weeklyScore);
    setBusyUid(row.uid);
    setGameErr(null);
    setGameMsg(null);
    try {
      await adminSaveGameState(db, row.uid, { energy, streak, weeklyScore });
      upsertGameRow({ uid: row.uid, points: row.points, energy, streak, weeklyScore, totalCasts: row.totalCasts, collectionCount: row.collectionCount });
      setEdits((x) => { const n = { ...x }; delete n[row.uid]; return n; });
      setGameMsg(`Saved ${row.name}.`);
    } catch (err) {
      setGameErr(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusyUid(null);
    }
  }

  async function resetGame(uid: string, name: string) {
    if (!confirm(`Reset ${name}'s game progress? This clears points, collection, streak and weekly score, and sets credits to ${dailyCredits}.`))
      return;
    const { db } = getFirebase();
    if (!db) return;
    setBusyUid(uid);
    setGameErr(null);
    setGameMsg(null);
    try {
      await adminResetGameState(db, uid, dailyCredits);
      upsertGameRow({ uid, points: 0, energy: dailyCredits, streak: 0, weeklyScore: 0, totalCasts: 0, collectionCount: 0 });
      setEdits((x) => { const n = { ...x }; delete n[uid]; return n; });
      setGameMsg(`Reset ${name}.`);
    } catch (err) {
      setGameErr(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setBusyUid(null);
    }
  }

  const gameTable = useMemo(() => {
    const q = normText(searchQ);
    return rows
      .map((r) => ({ r, rank: searchRank(r, searchQ, q) }))
      .filter(({ r, rank }) => rank >= 0 && hasTag(r.uid))
      .map(({ r, rank }) => {
        const g = gameByUid.get(r.uid);
        return {
          rank,
          uid: r.uid, name: r.name, email: r.email,
          points: g?.points ?? 0, energy: g?.energy ?? 0,
          streak: g?.streak ?? 0, weeklyScore: g?.weeklyScore ?? 0,
          totalCasts: g?.totalCasts ?? 0, collectionCount: g?.collectionCount ?? 0,
          hasState: !!g,
        };
      })
      // when searching, the closest name matches come first
      .sort((a, b) => a.rank - b.rank || b.points - a.points || b.totalCasts - a.totalCasts);
  }, [rows, gameByUid, searchQ, hasTag]);

  const [deleting, setDeleting] = useState<{ uid: string; name: string; email: string } | null>(null);
  const [accountMsg, setAccountMsg] = useState<string | null>(null);
  const [resetting, setResetting] = useState<{ uid: string; name: string; email: string } | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  // Joined tab: the member whose join date is being edited, and the typed Manila date-time
  const [joinEdit, setJoinEdit] = useState<{ uid: string; value: string } | null>(null);
  // Joined tab: the member whose upline is being set
  const [uplineFor, setUplineFor] = useState<InvestorRow | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  async function saveJoined(u: InvestorRow) {
    if (!joinEdit) return;
    const ms = manilaDateTime(joinEdit.value);
    if (ms == null) return setAccountMsg("Pick a date and time first.");
    setJoinBusy(true); setAccountMsg(null);
    try {
      const r = await adminSetJoinedAt(u.uid, ms);
      setRows((rs) => rs.map((x) => (x.uid === u.uid ? { ...x, joinedAt: r.after } : x)));
      setJoinEdit(null);
      setAccountMsg(`${u.name}'s join date is now ${new Date(r.after).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}. Their community history and the inbox follow it.`);
    } catch (e) { setAccountMsg(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not change the join date"); }
    finally { setJoinBusy(false); }
  }
  const reloadInvestors = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (demoMode || !user) { if (!cancelled) { setRows([]); setLoading(false); } return; }
      const { db } = getFirebase();
      if (!db) { setLoading(false); return; }
      try {
        const list = await listInvestors(db);
        if (!cancelled) { setRows(list); setLoading(false); }
      } catch {
        if (!cancelled) { setRows([]); setLoading(false); }
      }
    }
    load();
    return () => { cancelled = true; };
  }, [user, demoMode, reloadTick]);

  useEffect(() => {
    if (loading) return;
    const p = new URLSearchParams(window.location.search);
    const uid = p.get("member");
    if (!uid) return;
    const row = rows.find((r) => r.uid === uid);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the link once the list has loaded
    setQuery(row?.email || uid);
    setOpenedFrom(FROM_LABELS[p.get("from") ?? ""] ?? "another admin page");
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  }, [loading, rows]);

  const filtered = useMemo(() => {
    const q = normText(searchQ);
    const rank = new Map<string, number>();
    const matched = rows.filter((r) => {
      const n = searchRank(r, searchQ, q);
      if (n < 0 || !hasTag(r.uid)) return false;
      rank.set(r.uid, n);
      return true;
    });
    return matched.sort((a, b) => {
      // when searching, the closest name matches come first
      const byRank = rank.get(a.uid)! - rank.get(b.uid)!;
      if (byRank) return byRank;
      switch (sortKey) {
        case "vault": return b.bonusesDue - a.bonusesDue;
        case "wallet": return b.wallet - a.wallet;
        case "plans": return b.activePlansCount - a.activePlansCount;
        case "joined": default: return b.joinedAt - a.joinedAt;
      }
    });
  }, [rows, searchQ, sortKey, hasTag]);
  // draw 100 rows at first and 100 more as the admin scrolls; search, filters, select-all and export still use every match
  const [shown, setShown] = useState(PAGE_ROWS);
  const listKey = `${sortKey}|${searchQ}|${tagFilter}`;
  const [seenKey, setSeenKey] = useState(listKey);
  if (seenKey !== listKey) { setSeenKey(listKey); setShown(PAGE_ROWS); }
  const showMore = useCallback(() => setShown((n) => n + PAGE_ROWS), []);
  // upline names, looked up once instead of searching the whole list for every row
  const nameOf = useMemo(() => new Map(rows.map((r) => [r.uid, r.name])), [rows]);

  function exportCsv() {
    const date = new Date().toISOString().slice(0, 10);
    if (sortKey === "games") {
      exportCsvFile(
        gameTable.map((r) => ({
          Name: r.name, Email: r.email, Tags: tagNames(r.uid), Points: r.points, Credits: r.energy,
          Streak: r.streak, Weekly: r.weeklyScore, Casts: r.totalCasts, Fish: r.collectionCount,
        })),
        ["Name", "Email", "Points", "Credits", "Streak", "Weekly", "Casts", "Fish", "Tags"],
        `investors-games-${date}`,
      );
    } else if (sortKey === "vault") {
      exportCsvFile(
        filtered.map((u) => ({
          Name: u.name, Email: u.email, Tags: tagNames(u.uid), "Capital Placed": u.deployed,
          "Locked-In Due": u.bonusesDue, "Total Earned": u.totalEarned,
          "Active Placements": u.activePlansCount, "Completed": u.completedPlansCount,
          Role: u.isAdmin ? "Admin" : "Investor",
        })),
        ["Name", "Email", "Capital Placed", "Locked-In Due", "Total Earned", "Active Placements", "Completed", "Role", "Tags"],
        `investors-bonuses-${date}`,
      );
    } else if (sortKey === "wallet") {
      exportCsvFile(
        filtered.map((u) => ({
          Name: u.name, Email: u.email, Tags: tagNames(u.uid), Wallet: u.wallet, Deployed: u.deployed,
          "Total Portfolio": u.wallet + u.deployed,
          "Active Plans": u.activePlansCount,
          Role: u.isAdmin ? "Admin" : "Investor",
        })),
        ["Name", "Email", "Wallet", "Deployed", "Total Portfolio", "Active Plans", "Role", "Tags"],
        `investors-wallet-${date}`,
      );
    } else if (sortKey === "plans") {
      exportCsvFile(
        filtered.map((u) => ({
          Name: u.name, Email: u.email, Tags: tagNames(u.uid), "Active Plans": u.activePlansCount,
          "Deployed Capital": u.deployed, "Completed Plans": u.completedPlansCount,
          "Total Earned": u.totalEarned,
          Role: u.isAdmin ? "Admin" : "Investor",
        })),
        ["Name", "Email", "Active Plans", "Deployed Capital", "Completed Plans", "Total Earned", "Role", "Tags"],
        `investors-plans-${date}`,
      );
    } else {
      exportCsvFile(
        filtered.map((u) => ({
          Name: u.name, Email: u.email, Tags: tagNames(u.uid), Joined: fmtDate(u.joinedAt),
          "Active Placements": u.activePlansCount, Wallet: u.wallet, "Locked-In Due": u.bonusesDue,
          Role: u.isAdmin ? "Admin" : "Investor",
        })),
        ["Name", "Email", "Joined", "Active Placements", "Wallet", "Locked-In Due", "Role", "Tags"],
        `investors-${date}`,
      );
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3">
        <Loader2 className="w-5 h-5 text-vault animate-spin" />
      </div>
    );
  }

  const subtitle: Record<ChipKey, string> = {
    vault: `${rows.length} accounts · vault balances & lock status`,
    wallet: `${rows.length} accounts · wallet & deployed capital`,
    plans: `${rows.length} accounts · plan activity & earnings`,
    joined: `${rows.length} accounts · newest first`,
    games: `${rows.length} accounts · game credits & points`,
    tags: `${accountTags.tags.length} tag${accountTags.tags.length === 1 ? "" : "s"} · only admins see them`,
    inactive: `${inactiveCount.toLocaleString()} members joined but have no plan running · never started or all plans finished`,
    tree: "Search an investor to see their uplines and whole team · admins only",
  };
  const activeTag = tagFilter && tagFilter !== "none" && tagFilter !== "banned" && tagFilter !== "flagged" ? accountTags.byId.get(tagFilter) : undefined;
  async function unban(uid: string, name: string) {
    if (!window.confirm(`Unban ${name}? They can sign in again, and the IP, payout and device blocks from this ban are lifted.`)) return;
    setModBusy(uid); setAccountMsg(null);
    try { await unbanMember(uid); setAccountMsg(`${name} is unbanned.`); }
    catch (e) { setAccountMsg(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not unban."); }
    finally { setModBusy(null); }
  }
  async function toggleMute(uid: string, name: string) {
    if (!user) return;
    const on = !mutedIds.has(uid);
    setAccountMsg(null);
    if (on && chatMods.some((m) => m.uid === uid)) return setAccountMsg(`${name} is a chat moderator, so a mute has no effect. Remove them as moderator first (Community › Moderators & leaders).`);
    setModBusy(uid);
    try { await adminSetMuted({ uid, name }, on, user.uid); setAccountMsg(on ? `${name} is muted. They can read the community rooms but not post.` : `${name} can post in the community rooms again.`); }
    catch { setAccountMsg(`Could not ${on ? "mute" : "unmute"} ${name}. Please try again.`); }
    finally { setModBusy(null); }
  }
  async function dismiss(uid: string, name: string) {
    setModBusy(uid); setAccountMsg(null);
    try { await dismissFlag(uid); setAccountMsg(`Flag on ${name} dismissed. Any withdrawal hold is released.`); }
    catch (e) { setAccountMsg(e instanceof Error ? e.message.replace(/^.*?:\s*/, "") : "Could not dismiss."); }
    finally { setModBusy(null); }
  }
  const untilText = (t: number | null) => (t ? `until ${new Date(t).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric" })}` : "permanent");

  return (
    <div>
      <TopHeader title="Investors" subtitle={subtitle[sortKey]} />

      <AdminTabs
        tabs={TAB_ORDER.map((k) => ({ id: k, label: TAB_LABELS[k], icon: TAB_ICONS[k], count: k === "joined" ? rows.length : k === "inactive" ? inactiveCount : undefined }))}
        value={sortKey}
        onChange={setSortKey}
        right={sortKey === "tree" ? undefined : (
          <>
            <div className="flex items-center gap-2 px-3 py-1.5 bg-card border border-border rounded-full min-w-[180px] sm:min-w-[240px]">
              <Search className="w-3 h-3 text-text-subtle" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name or email…"
                className="bg-transparent text-[11px] outline-none flex-1 min-w-0 text-text placeholder:text-text-subtle"
              />
            </div>
            {sortKey !== "tags" && (
              <select
                value={tagFilter}
                onChange={(e) => { setTagFilter(e.target.value); setPicked(new Set()); }}
                aria-label="Filter by tag"
                className={cn("text-[11px] px-3 py-1.5 bg-card border rounded-full outline-none max-w-[170px] [color-scheme:dark]", tagFilter ? "border-gold/50 text-text" : "border-border text-text-muted")}
              >
                <option value="">All accounts</option>
                <option value="banned">Banned ({bans.length})</option>
                <option value="flagged">Flagged ({flags.length})</option>
                {accountTags.tags.length > 0 && <option value="none">No tag</option>}
                {accountTags.tags.map((t) => <option key={t.id} value={t.id}>{t.name} ({accountTags.counts.get(t.id) ?? 0})</option>)}
              </select>
            )}
            <MembersExportButton tags={accountTags.tags} />
            {sortKey !== "inactive" && <button
              onClick={exportCsv}
              title="Exports the rows of the tab you are looking at"
              className="text-[11px] px-3 py-1.5 bg-card border border-border rounded-full text-text-muted hover:text-text flex items-center gap-1.5"
            >
              <Download className="w-3 h-3" /> This tab (CSV)
            </button>}
          </>
        )}
      />

      {openedFrom && sortKey !== "tree" && (
        <div className="mx-4 sm:mx-6 mt-3 flex items-center gap-2 rounded-xl border border-green/30 bg-green/10 px-3 py-2 text-[12px] text-text">
          <span>Showing <b>{filtered.length} {filtered.length === 1 ? "member" : "members"}</b>, opened from {openedFrom}</span>
          <button type="button" onClick={() => { setQuery(""); setOpenedFrom(null); }} className="ml-auto flex items-center gap-1 font-medium text-green">
            Clear <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* ── Tree tab: uplines + whole team of any investor (admins only) ── */}
      {sortKey === "tree" && <InvestorTree />}

      {/* ── Tags tab: make tags + report by tag ── */}
      {sortKey === "tags" && (
        <AccountTagsPanel
          rows={rows}
          tags={accountTags.tags}
          links={accountTags.links}
          counts={accountTags.counts}
          onOpenTag={(id) => { setTagFilter(id); setPicked(new Set()); setSortKey("joined"); }}
        />
      )}

      {/* A tag filter is on: say so on every list */}
      {tagFilter && sortKey !== "tags" && sortKey !== "tree" && (
        <div className="mb-3 flex items-center gap-2 text-[11px] text-text-muted">
          Showing {tagFilter === "banned" ? "banned accounts" : tagFilter === "flagged" ? "accounts flagged for review" : tagFilter === "none" ? "accounts with no tag" : <>accounts tagged {activeTag ? <TagChips tags={[activeTag]} /> : "…"}</>}
          <button onClick={() => { setTagFilter(""); setPicked(new Set()); }} className="inline-flex items-center gap-0.5 text-text-subtle hover:text-text"><X className="w-3 h-3" /> Show all</button>
        </div>
      )}

      {/* ── Games tab ── */}
      {sortKey === "games" && (
        <>
          {(gameMsg || gameErr) && (
            <div className={cn(
              "mb-3 flex items-center gap-2 px-3 py-2 rounded-lg text-[11px]",
              gameErr ? "bg-red/10 border border-red/30 text-red" : "bg-green/10 border border-green/30 text-green"
            )}>
              {gameErr ? <AlertCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              {gameErr ?? gameMsg}
            </div>
          )}
          <Card>
            <CardHeader
              title={`Game accounts (${gameTable.length})`}
              subtitle={`Monitor & adjust credits/streak/weekly · universal default ${dailyCredits}`}
            />
            {demoMode ? (
              <p className="text-[11px] text-text-subtle text-center py-8 m-0">Sign in as admin to view live game data.</p>
            ) : gameLoading ? (
              <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 text-gold animate-spin" /></div>
            ) : (
              <>
              <ResponsiveTable>
                <table className="w-full text-[11px] min-w-[860px]">
                  <thead>
                    <tr className="text-text-subtle text-left">
                      <th className="font-normal py-2 px-1">Name</th>
                      <th className="font-normal py-2 px-1">Email</th>
                      <th className="font-normal py-2 px-1 text-right">Points</th>
                      <th className="font-normal py-2 px-1 text-center">Credits</th>
                      <th className="font-normal py-2 px-1 text-center">Streak</th>
                      <th className="font-normal py-2 px-1 text-center">Weekly</th>
                      <th className="font-normal py-2 px-1 text-right">Casts</th>
                      <th className="font-normal py-2 px-1 text-right">Fish</th>
                      <th className="font-normal py-2 px-1 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gameTable.slice(0, shown).map((r) => {
                      const e = edits[r.uid] ?? {};
                      const dirty = e.energy !== undefined || e.streak !== undefined || e.weeklyScore !== undefined;
                      const busy = busyUid === r.uid;
                      return (
                        <tr key={r.uid} className="border-t border-border hover:bg-card-elev/40 transition">
                          <td className="py-2 px-1">
                            <p className="m-0 text-[11px] truncate font-medium">{r.name}</p>
                            {!r.hasState && <p className="m-0 text-[9px] text-text-subtle">never played</p>}
                          </td>
                          <td className="py-2 px-1">
                            <p className="m-0 text-[10px] text-text-muted truncate">{r.email}</p>
                          </td>
                          <td className="py-2 px-1 text-right font-mono text-vault">{r.points.toLocaleString()}</td>
                          <td className="py-2 px-1 text-center">
                            <input type="number" value={e.energy ?? String(r.energy)} onChange={(ev) => setEdit(r.uid, "energy", ev.target.value)}
                              className="w-14 px-1.5 py-1 bg-canvas border border-border rounded text-[11px] font-mono text-center outline-none focus:border-gold/40" />
                          </td>
                          <td className="py-2 px-1 text-center">
                            <input type="number" value={e.streak ?? String(r.streak)} onChange={(ev) => setEdit(r.uid, "streak", ev.target.value)}
                              className="w-12 px-1.5 py-1 bg-canvas border border-border rounded text-[11px] font-mono text-center outline-none focus:border-gold/40" />
                          </td>
                          <td className="py-2 px-1 text-center">
                            <input type="number" value={e.weeklyScore ?? String(r.weeklyScore)} onChange={(ev) => setEdit(r.uid, "weeklyScore", ev.target.value)}
                              className="w-16 px-1.5 py-1 bg-canvas border border-border rounded text-[11px] font-mono text-center outline-none focus:border-gold/40" />
                          </td>
                          <td className="py-2 px-1 text-right font-mono">{r.totalCasts}</td>
                          <td className="py-2 px-1 text-right font-mono">{r.collectionCount}</td>
                          <td className="py-2 px-1 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button onClick={() => saveGame(r)} disabled={busy || !dirty}
                                className="text-[10px] px-2 py-1 rounded-md bg-gold/15 text-gold disabled:opacity-40 flex items-center gap-1">
                                {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />} Save
                              </button>
                              <button onClick={() => resetGame(r.uid, r.name)} disabled={busy}
                                className="text-[10px] px-2 py-1 rounded-md border border-border text-text-subtle hover:text-red disabled:opacity-40 flex items-center gap-1">
                                <RotateCcw className="w-3 h-3" /> Reset
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {gameTable.length === 0 && (
                      <tr><td colSpan={9} className="text-center text-text-subtle py-8">No investors match your search.</td></tr>
                    )}
                  </tbody>
                </table>
              </ResponsiveTable>
              <MoreRows shown={shown} total={gameTable.length} onMore={showMore} />
              </>
            )}
          </Card>
        </>
      )}

      {/* ── Vault tab ── */}
      {sortKey === "vault" && (
        <Card>
          <CardHeader title={`Bonuses overview (${filtered.length})`} subtitle="Capital placed, Locked-In Bonuses due, and total earned per member" />
          <ResponsiveTable>
            <table className="w-full text-[11px] table-fixed min-w-[820px]">
              <colgroup>
                <col style={{ width: "14%" }} />
                <col style={{ width: "18%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "10%" }} />
              </colgroup>
              <thead>
                <tr className="text-text-subtle text-left">
                  <th className="font-normal py-2 px-1">Name</th>
                  <th className="font-normal py-2 px-1">Email</th>
                  <th className="font-normal py-2 px-1 text-right">Capital Placed</th>
                  <th className="font-normal py-2 px-1 text-right">Locked-In Due</th>
                  <th className="font-normal py-2 px-1 text-right">Total Earned</th>
                  <th className="font-normal py-2 px-1">Placements</th>
                  <th className="font-normal py-2 px-1 text-right">Role</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, shown).map((u) => {
                  return (
                    <tr key={u.uid} className="border-t border-border hover:bg-card-elev/50 transition">
                      <td className="py-2 px-1"><p className="m-0 text-[11px] truncate font-medium">{u.name}</p><TagChips tags={accountTags.tagsOf(u.uid)} className="mt-0.5" /></td>
                      <td className="py-2 px-1"><p className="m-0 text-[10px] text-text-muted truncate">{u.email}</p></td>
                      <td className="py-2 px-1 text-right font-mono">{formatPHP(u.deployed, { short: true })}</td>
                      <td className="py-2 px-1 text-right font-mono text-vault">{u.bonusesDue > 0 ? formatPHP(u.bonusesDue, { short: true }) : "—"}</td>
                      <td className="py-2 px-1 text-right font-mono text-green">{formatPHP(u.totalEarned, { short: true })}</td>
                      <td className="py-2 px-1 text-text-muted text-[10px]">
                        {u.activePlansCount} active{u.completedPlansCount > 0 ? ` · ${u.completedPlansCount} done` : ""}
                      </td>
                      <td className="py-2 px-1 text-right">
                        {u.isAdmin ? (
                          <span className="text-[9px] bg-vault/15 text-vault px-1.5 py-0.5 rounded-md">Admin</span>
                        ) : (
                          <span className="text-[9px] bg-green/15 text-green px-1.5 py-0.5 rounded-md">Investor</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan={7} className="text-center text-text-subtle py-8">No investors match your search.</td></tr>
                )}
              </tbody>
            </table>
          </ResponsiveTable>
          <MoreRows shown={shown} total={filtered.length} onMore={showMore} />
        </Card>
      )}

      {/* ── Wallet tab ── */}
      {sortKey === "wallet" && (
        <div className="mb-3 flex items-center gap-1.5">
          {(["balances", "adjustments"] as const).map((v) => (
            <button key={v} onClick={() => setWalletView(v)} aria-pressed={walletView === v}
              className={cn("text-[11px] px-3 py-1.5 rounded-full border transition", walletView === v ? "bg-gold/15 border-border-gold text-gold font-medium" : "bg-card border-border text-text-muted hover:text-text")}>
              {v === "balances" ? "Balances" : "Adjustments"}
            </button>
          ))}
        </div>
      )}
      {sortKey === "wallet" && walletMsg && (
        <div className="mb-3 flex items-center gap-2 px-3 py-2 rounded-lg text-[11px] bg-green/10 border border-green/30 text-green">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> {walletMsg}
          <button onClick={() => setWalletMsg(null)} aria-label="Dismiss" className="ml-auto text-green/70 hover:text-green"><X className="w-3 h-3" /></button>
        </div>
      )}
      {sortKey === "wallet" && walletView === "adjustments" && <WalletAdjustmentsLog search={query} reloadKey={adjustReload} />}
      <WalletAdjustModal
        target={adjusting}
        onClose={() => setAdjusting(null)}
        onDone={(m) => { setAdjusting(null); setWalletMsg(m); setAdjustReload((n) => n + 1); void reloadInvestors(); }}
      />
      {sortKey === "wallet" && walletView === "balances" && (
        <Card>
          <CardHeader title={`Wallet overview (${filtered.length})`} subtitle="Wallet balances, deployed capital, and total portfolio. Adjust adds to or removes from a wallet with a tag." />
          <ResponsiveTable>
            <table className="w-full text-[11px] table-fixed min-w-[860px]">
              <colgroup>
                <col style={{ width: "14%" }} />
                <col style={{ width: "17%" }} />
                <col style={{ width: "12%" }} />
                <col style={{ width: "12%" }} />
                <col style={{ width: "13%" }} />
                <col style={{ width: "9%" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "13%" }} />
              </colgroup>
              <thead>
                <tr className="text-text-subtle text-left">
                  <th className="font-normal py-2 px-1">Name</th>
                  <th className="font-normal py-2 px-1">Email</th>
                  <th className="font-normal py-2 px-1 text-right">Wallet</th>
                  <th className="font-normal py-2 px-1 text-right">Deployed</th>
                  <th className="font-normal py-2 px-1 text-right">Total Portfolio</th>
                  <th className="font-normal py-2 px-1 text-right">Active Plans</th>
                  <th className="font-normal py-2 px-1 text-right">Role</th>
                  <th className="font-normal py-2 px-1 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, shown).map((u) => {
                  const total = u.wallet + u.deployed;
                  return (
                    <tr key={u.uid} className="border-t border-border hover:bg-card-elev/50 transition">
                      <td className="py-2 px-1"><p className="m-0 text-[11px] truncate font-medium">{u.name}</p><TagChips tags={accountTags.tagsOf(u.uid)} className="mt-0.5" /></td>
                      <td className="py-2 px-1"><p className="m-0 text-[10px] text-text-muted truncate">{u.email}</p></td>
                      <td className={cn("py-2 px-1 text-right font-mono", u.wallet < 0 && "text-red")}>{formatPHP(u.wallet, { short: true })}</td>
                      <td className="py-2 px-1 text-right font-mono text-green">{formatPHP(u.deployed, { short: true })}</td>
                      <td className="py-2 px-1 text-right font-mono font-medium">{formatPHP(total, { short: true })}</td>
                      <td className="py-2 px-1 text-right font-mono">{u.activePlansCount}</td>
                      <td className="py-2 px-1 text-right">
                        {u.isAdmin ? (
                          <span className="text-[9px] bg-vault/15 text-vault px-1.5 py-0.5 rounded-md">Admin</span>
                        ) : (
                          <span className="text-[9px] bg-green/15 text-green px-1.5 py-0.5 rounded-md">Investor</span>
                        )}
                      </td>
                      <td className="py-2 px-1 text-right">
                        <button onClick={() => { setWalletMsg(null); setAdjusting({ uid: u.uid, name: u.name, wallet: u.wallet }); }}
                          className="text-[10px] px-2 py-1 rounded-md border border-green/40 text-green hover:bg-green/10 inline-flex items-center gap-1">
                          <Wallet className="w-3 h-3" /> Adjust
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan={8} className="text-center text-text-subtle py-8">No investors match your search.</td></tr>
                )}
              </tbody>
            </table>
          </ResponsiveTable>
          <MoreRows shown={shown} total={filtered.length} onMore={showMore} />
        </Card>
      )}

      {/* ── Plans tab — placements, test clock and per-placement tools ── */}
      {sortKey === "plans" && <InvestorPlansPanel investors={filtered} onChanged={reloadInvestors} />}

      {/* ── No active plan: never started, or every plan finished ── */}
      {sortKey === "inactive" && <NoActivePlanPanel rows={filtered} allRows={rows} banned={bannedUids} isDummy={isDummy} />}

      {/* ── Joined tab ── */}
      {sortKey === "joined" && accountMsg && (
        <div className="mb-3 flex items-center gap-2 px-3 py-2 rounded-lg text-[11px] bg-green/10 border border-green/30 text-green">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> {accountMsg}
        </div>
      )}
      {sortKey === "joined" && (
        <Card>
          <CardHeader title={`All investors (${filtered.length})`} subtitle="Account overview sorted by join date" />
          {picked.size > 0 && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gold/10 border border-gold/30 text-[11px]">
              <span>{picked.size} selected</span>
              <span className="flex items-center gap-2">
                <button
                  onClick={() => { setAccountMsg(null); setTagFor(rows.filter((r) => picked.has(r.uid)).map((r) => ({ uid: r.uid, name: r.name }))); }}
                  className="px-2.5 py-1 rounded-md bg-gold text-gold-dark font-medium inline-flex items-center gap-1"
                >
                  <Tag className="w-3 h-3" /> Tags…
                </button>
                <button onClick={() => setPicked(new Set())} className="px-2 py-1 rounded-md border border-border-strong text-text-muted hover:text-text">Clear</button>
              </span>
            </div>
          )}
          <ResponsiveTable>
            <table className="w-full text-[11px] table-fixed min-w-[780px]">
              <colgroup>
                <col style={{ width: "13%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "13%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "11%" }} />
              </colgroup>
              <thead>
                <tr className="text-text-subtle text-left">
                  <th className="font-normal py-2 px-1">
                    <span className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        aria-label="Select all shown"
                        className="accent-[#3DD598]"
                        checked={filtered.length > 0 && filtered.every((u) => picked.has(u.uid))}
                        onChange={(e) => setPicked(e.target.checked ? new Set(filtered.map((u) => u.uid)) : new Set())}
                      />
                      Name
                    </span>
                  </th>
                  <th className="font-normal py-2 px-1">Email</th>
                  <th className="font-normal py-2 px-1">Joined</th>
                  <th className="font-normal py-2 px-1">Upline</th>
                  <th className="font-normal py-2 px-1 text-right">Placements</th>
                  <th className="font-normal py-2 px-1 text-right">Wallet</th>
                  <th className="font-normal py-2 px-1 text-right">Locked-In Due</th>
                  <th className="font-normal py-2 px-1 text-right">Role</th>
                  <th className="font-normal py-2 px-1 text-right">Account</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, shown).map((u) => (
                  <tr key={u.uid} className={cn("border-t border-border hover:bg-card-elev/50 transition", picked.has(u.uid) && "bg-gold/5")}>
                    <td className="py-2 px-1">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <input
                          type="checkbox"
                          aria-label={`Select ${u.name}`}
                          className="accent-[#3DD598] shrink-0"
                          checked={picked.has(u.uid)}
                          onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(u.uid)) n.delete(u.uid); else n.add(u.uid); return n; })}
                        />
                        <span className="m-0 text-[11px] truncate font-medium">{u.name}</span>
                        <button onClick={() => { setAccountMsg(null); setTagFor([{ uid: u.uid, name: u.name }]); }} className="p-0.5 text-text-subtle hover:text-gold shrink-0" aria-label={`Tags for ${u.name}`} title="Tags"><Tag className="w-3 h-3" /></button>
                      </span>
                      <TagChips tags={accountTags.tagsOf(u.uid)} className="mt-0.5 ml-[18px]" />
                      {banOf.get(u.uid) && (
                        <button type="button" onClick={() => setDetailsFor({ uid: u.uid, name: u.name, email: u.email })} className="block max-w-full m-0 mt-0.5 ml-[18px] text-left text-[9px] text-red hover:underline flex items-center gap-1 truncate" title="See why, and other accounts on the same device or IP">
                          <Ban className="w-2.5 h-2.5 shrink-0" /> Banned · {untilText(banOf.get(u.uid)!.until)}{[banOf.get(u.uid)!.reasonTag, banOf.get(u.uid)!.reason].filter(Boolean).map((x) => ` · ${x}`).join("")} · details
                        </button>
                      )}
                      {mutedIds.has(u.uid) && !banOf.get(u.uid) && (
                        <p className="m-0 mt-0.5 ml-[18px] text-[9px] text-red flex items-center gap-1"><VolumeX className="w-2.5 h-2.5 shrink-0" /> Muted in community</p>
                      )}
                      {flagOf.get(u.uid) && (
                        <button type="button" onClick={() => setDetailsFor({ uid: u.uid, name: u.name, email: u.email })} className="block max-w-full m-0 mt-0.5 ml-[18px] text-left text-[9px] text-[#F5A524] hover:underline flex items-center gap-1 truncate" title="See other accounts on the same device or IP">
                          <ShieldAlert className="w-2.5 h-2.5 shrink-0" /> Flagged: {flagOf.get(u.uid)!.reasons.join(", ")}{flagOf.get(u.uid)!.linkedName ? ` as banned ${flagOf.get(u.uid)!.linkedName}` : ""} · details
                        </button>
                      )}
                    </td>
                    <td className="py-2 px-1"><p className="m-0 text-[10px] text-text-muted truncate">{u.email}</p></td>
                    <td className="py-2 px-1 text-text-muted text-[10px]">
                      {joinEdit?.uid === u.uid ? (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <input type="datetime-local" value={joinEdit.value} onChange={(e) => setJoinEdit({ uid: u.uid, value: e.target.value })} className="bg-canvas border border-gold/40 rounded-md px-1.5 py-0.5 text-[10px] text-text font-mono outline-none" />
                          <button onClick={() => saveJoined(u)} disabled={joinBusy} className="text-[10px] px-2 py-0.5 rounded-md bg-gold text-gold-dark font-medium disabled:opacity-60">{joinBusy ? "…" : "Save"}</button>
                          <button onClick={() => setJoinEdit(null)} className="text-[10px] text-text-muted hover:text-text">Cancel</button>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          {fmtDateShort(u.joinedAt)}
                          {!u.isAdmin && (
                            <button onClick={() => { setAccountMsg(null); setJoinEdit({ uid: u.uid, value: toManilaInput(u.joinedAt || Date.now(), true) }); }} className="p-0.5 text-text-subtle hover:text-gold" aria-label={`Edit ${u.name}'s join date`} title="Edit join date">
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-1 text-[10px]">
                      {u.isAdmin ? (
                        <span className="text-text-dim">—</span>
                      ) : u.referredByUserId ? (
                        <span className="inline-flex items-center gap-1 min-w-0">
                          <span className="truncate text-text">{nameOf.get(u.referredByUserId) ?? `${u.referredByUserId.slice(0, 6)}…`}</span>
                          <button onClick={() => { setAccountMsg(null); setUplineFor(u); }} className="p-0.5 text-text-subtle hover:text-gold shrink-0" aria-label={`Change ${u.name}'s upline`} title="Change upline"><Pencil className="w-3 h-3" /></button>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="text-red">None</span>
                          <button onClick={() => { setAccountMsg(null); setUplineFor(u); }} className="text-[10px] px-1.5 py-0.5 rounded-md border border-gold/40 text-gold hover:bg-gold/10 inline-flex items-center gap-1 whitespace-nowrap"><UserPlus className="w-3 h-3" /> Set upline</button>
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-1 text-right font-mono">{u.activePlansCount}</td>
                    <td className="py-2 px-1 text-right font-mono">{formatPHP(u.wallet, { short: true })}</td>
                    <td className="py-2 px-1 text-right font-mono text-vault">{u.bonusesDue > 0 ? formatPHP(u.bonusesDue, { short: true }) : "—"}</td>
                    <td className="py-2 px-1 text-right">
                      {u.isAdmin ? (
                        <span className="text-[9px] bg-vault/15 text-vault px-1.5 py-0.5 rounded-md">Admin</span>
                      ) : (
                        <span className="text-[9px] bg-green/15 text-green px-1.5 py-0.5 rounded-md">Investor</span>
                      )}
                    </td>
                    <td className="py-2 px-1 text-right">
                      {u.isAdmin || u.uid === user?.uid ? (
                        <span className="text-[10px] text-text-dim">—</span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 justify-end">
                          <Link
                            href={`/admin/member/${u.uid}`}
                            className="text-[10px] px-2 py-1 rounded-md border border-blue/40 text-blue hover:bg-blue/10 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <Eye className="w-3 h-3" /> View
                          </Link>
                          <button
                            onClick={() => setResetting({ uid: u.uid, name: u.name, email: u.email })}
                            className="text-[10px] px-2 py-1 rounded-md border border-border-strong text-text-muted hover:text-text hover:bg-card-elev inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <KeyRound className="w-3 h-3" /> Reset password
                          </button>
                          {flagOf.get(u.uid) && !banOf.get(u.uid) && (
                            <button onClick={() => dismiss(u.uid, u.name)} disabled={modBusy === u.uid} className="text-[10px] px-2 py-1 rounded-md border border-[#F5A524]/40 text-[#F5A524] hover:bg-[#F5A524]/10 whitespace-nowrap disabled:opacity-50">Dismiss flag</button>
                          )}
                          {!banOf.get(u.uid) && (
                            <button onClick={() => void toggleMute(u.uid, u.name)} disabled={!chatReady || modBusy === u.uid} title={mutedIds.has(u.uid) ? "Let them post in the community rooms again" : "Stop them from posting in the community rooms"} className="text-[10px] px-2 py-1 rounded-md border border-border-strong text-text-muted hover:text-text hover:bg-card-elev inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50">
                              {mutedIds.has(u.uid) ? <><Volume2 className="w-3 h-3" /> Unmute</> : <><VolumeX className="w-3 h-3" /> Mute</>}
                            </button>
                          )}
                          <button onClick={() => { setAccountMsg(null); setDetailsFor({ uid: u.uid, name: u.name, email: u.email }); }} title="Ban reason, devices, IPs and linked accounts" className="text-[10px] px-2 py-1 rounded-md border border-blue/40 text-blue hover:bg-blue/10 inline-flex items-center gap-1 whitespace-nowrap">
                            <Fingerprint className="w-3 h-3" /> Details
                          </button>
                          {banOf.get(u.uid) ? (
                            <button onClick={() => unban(u.uid, u.name)} disabled={modBusy === u.uid} className="text-[10px] px-2 py-1 rounded-md border border-border-strong text-text hover:bg-card-elev whitespace-nowrap disabled:opacity-50">Unban</button>
                          ) : (
                            <button onClick={() => { setAccountMsg(null); setBanning({ uid: u.uid, name: u.name, email: u.email }); }} className="text-[10px] px-2 py-1 rounded-md border border-red/45 text-red hover:bg-red/10 inline-flex items-center gap-1 whitespace-nowrap">
                              <Ban className="w-3 h-3" /> Ban
                            </button>
                          )}
                          <button
                            onClick={() => { setAccountMsg(null); setDeleting({ uid: u.uid, name: u.name, email: u.email }); }}
                            className="text-[10px] px-2 py-1 rounded-md border border-red/30 text-red hover:bg-red/10 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" /> Delete
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={9} className="text-center text-text-subtle py-8">No investors match your search.</td></tr>
                )}
              </tbody>
            </table>
          </ResponsiveTable>
          <MoreRows shown={shown} total={filtered.length} onMore={showMore} />
        </Card>
      )}

      <ResetPasswordModal member={resetting} onClose={() => setResetting(null)} />
      <MemberDetailsModal member={detailsFor} onClose={() => setDetailsFor(null)} onOpenMember={(m) => { setDetailsFor(null); setOpenedFrom(null); setQuery(m.email || m.uid); }} />
      <BanMemberModal member={banning} onClose={() => setBanning(null)} onDone={(m) => { setBanning(null); setAccountMsg(m); }} />
      <TagPickerModal
        members={tagFor}
        tags={accountTags.tags}
        links={accountTags.links}
        onClose={() => setTagFor(null)}
        onDone={(m) => { setTagFor(null); setPicked(new Set()); setAccountMsg(m); }}
        onManage={() => { setTagFor(null); setSortKey("tags"); }}
      />
      <SetUplineModal member={uplineFor} investors={rows} onClose={() => setUplineFor(null)} onDone={(m) => { setUplineFor(null); setAccountMsg(m); reloadInvestors(); }} />
      <DeleteMemberModal
        member={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(name) => {
          setDeleting(null);
          setAccountMsg(`${name}'s account was deleted.`);
          reloadInvestors();
        }}
      />
    </div>
  );
}

/** "Showing 100 of 4,912": the next 100 rows appear when this comes into view, or on "Show more". */
function MoreRows({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const more = shown < total;
  useEffect(() => {
    const el = ref.current;
    if (!el || !more) return;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) onMore(); }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, shown, onMore]);
  if (!more) return null;
  return (
    <div ref={ref} className="flex items-center justify-center gap-3 pt-3 mt-1 border-t border-border text-[11px] text-text-muted">
      <span>Showing {shown.toLocaleString()} of {total.toLocaleString()} · more appear as you scroll</span>
      <button type="button" onClick={onMore} className="px-2.5 py-1 rounded-md border border-border-strong text-text hover:text-gold">Show more</button>
    </div>
  );
}
