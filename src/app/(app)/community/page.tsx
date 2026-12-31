"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ShieldCheck, Inbox, Pin, Crown, Lock, ArrowLeft, Search } from "lucide-react";
import { LockedRoom } from "@/components/community/LockedRoom";
import { TopHeader } from "@/components/TopHeader";
import { PushCard } from "@/components/PushCard";
import { ChatView } from "@/components/community/ChatView";
import { RoomChat } from "@/components/community/RoomChat";
import { InboxPanel } from "@/components/community/InboxPanel";
import { ChatLockSheet } from "@/components/community/ChatLockSheet";
import { cn } from "@/lib/utils";
import { stickerPreview } from "@/lib/stickers";
import { useUserState } from "@/lib/useUserState";
import { Avatar } from "@/components/Avatar";
import { TeamLeaderPanel } from "@/components/community/TeamLeaderPanel";
import { useAuth } from "@/lib/auth";
import { useSettings, uploadLimitsFor, chatLockOf } from "@/lib/settings";
import { officeHoursOf, officeStatus, opensPhrase } from "@/lib/officeHours";
import { SantaFlyby, SantaChip } from "@/components/christmas/SantaFlyby";
import { LetterPanel } from "@/components/christmas/LetterPanel";
import { SantaDrop, ChristmasLights } from "@/components/christmas/SantaDrop";
import { NyBoardChip, PopOverlay } from "@/components/newyear/PopOverlay";
import { MidnightShow, NY_MIDNIGHT } from "@/components/newyear/MidnightShow";
import { cleanNewYear, nyActive, useNyRound, useNyPlayer, useNySpots, useNyReveal, useNyRush, useNyPracticeSpots, useRushPops, rushShown } from "@/lib/newyear";
import {
  cleanChristmas, christmasActive, lettersOpen, redeemOpen, manilaDate, themeFor,
  useXmasPlayer, useMyXmasGifts, useLiveDrop, useServerOffset, xmasCollect, type CollectResult,
} from "@/lib/christmas";
import { useNow } from "@/lib/compplan";
import {
  useChatLock,
  useCommunityRoom,
  usePinnedMessage,
  useIsMuted,
  useInbox,
  useInboxMeta,
  useInboxList,
  useChatModRole,
  usePresence,
  useOnlineCount,
  useTypingSignal,
  useTypingNames,
  isInboxUnread,
  needsReply,
  sendRoomMessage,
  sendInboxMessage,
  reactToRoomMessage,
  reactToInboxMessage,
  deleteRoomMessage,
  setPinnedMessage,
  muteUser,
  unmuteUser,
  useMutedUsers,
  useCommunityPermissions,
  markInboxRead,
  ensureCommunityAdmin,
  formatRelative,
  STAFF_NAME,
  setRoomBoost,
  useTeamLeaderRole,
  useTeamLeaderBadges,
  useMemberDmThreads,
  useDm,
  isDmUnread,
  markDmRead,
  sendDm,
  reactToDm,
  deleteDmMessage,
  setRoomRead,
  useRoomReadAt,
  useRoomUnread,
  useRooms,
  visibleRooms,
  listedRooms,
  canSeeRoom,
  useMyRoomMemberships,
  useRoomsUnread,
  ROOM_AUDIENCE_LABEL,
  ROOM_POSTING_LABEL,
  type Boost,
  type ChatItem,
} from "@/lib/community";

type Tab = "room" | "admin" | "inbox" | "team" | `dm:${string}` | `room:${string}`;

/** The address fragment for an open chat (the Community Room is #community). */
const chatHash = (key: Tab) => `#${key === "room" ? "community" : key}`;
/** Which chat a fragment opens, or null for the list. */
function tabFromHash(h: string): Tab | null {
  if (h === "#community") return "room";
  if (h === "#admin" || h === "#team" || h === "#inbox") return h.slice(1) as Tab;
  if (/^#(dm|room):[A-Za-z0-9_-]+$/.test(h)) return h.slice(1) as Tab;
  return null;
}

function previewOf(m: ChatItem | undefined): string {
  if (!m) return "No messages yet";
  const body = m.text ?? (m.kind === "image" ? "📷 Photo" : m.kind === "video" ? "🎬 Video" : m.kind === "sticker" ? stickerPreview(m.sticker) : "");
  return `${m.name.split(" ")[0]}: ${body}`;
}

export default function CommunityPage() {
  const { user, demoMode } = useAuth();
  const [tab, setTab] = useState<Tab>("room");
  // Bumped by the desktop "Pinned" card to scroll the room to the pinned message.
  const [jumpPin, setJumpPin] = useState(0);
  // Phones (below lg) work like Messenger: a list of chats, and a chat opens full
  // screen until ← goes back. Wide screens keep the list beside the open chat.
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState("");
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // A chat counts as open (read stamps, typing, live thread) only when it is on screen.
  const showingChat = wide || phoneOpen;
  // the page behind a full-screen chat must not scroll
  useEffect(() => {
    if (wide || !phoneOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [wide, phoneOpen]);
  // Phones: opening a chat adds a history step (#community, #admin, #room:…), so the
  // phone's own Back button closes the chat and returns to the list, like Messenger.
  // Next.js keeps native pushState/replaceState in step with its router.
  const pushedRef = useRef(false);
  const openChat = (key: Tab) => {
    setTab(key);
    setPhoneOpen(true);
    if (!wide && typeof window !== "undefined") {
      window.history.pushState(null, "", `${window.location.pathname}${window.location.search}${chatHash(key)}`);
      pushedRef.current = true;
    }
  };
  const backToList = () => {
    // our own history step: going back closes the chat (see the popstate listener)
    if (pushedRef.current) { window.history.back(); return; }
    setPhoneOpen(false);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  };
  useEffect(() => {
    const onPop = () => {
      const key = tabFromHash(window.location.hash);
      if (key) { setTab(key); setPhoneOpen(true); pushedRef.current = true; }
      else { pushedRef.current = false; setPhoneOpen(false); }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const modRole = useChatModRole();
  const tlRole = useTeamLeaderRole();
  // Staff read the full history; members only from their sign-up date.
  const { state: me } = useUserState();
  const roomFeed = useCommunityRoom(!!user?.isAdmin || modRole.isMod);
  const { messages: room, loading: roomLoading } = roomFeed;
  const pinned = usePinnedMessage(room);
  const muted = useIsMuted();
  // Moderators see who is muted, so a muted member's menu offers "Unmute" instead.
  const mutedList = useMutedUsers(!!user?.isAdmin || modRole.isMod);
  const mutedUids = useMemo(() => new Set(mutedList.map((m) => m.uid)), [mutedList]);

  const uid = user?.uid ?? null;
  const inboxFeed = useInbox(tab === "admin" && showingChat ? uid : null);
  const { messages: inbox, loading: inboxLoading } = inboxFeed;
  const inboxMeta = useInboxMeta(uid);
  const adminUnread = isInboxUnread(inboxMeta, "user");

  // Presence + "N active now"
  usePresence(!!user && !demoMode);
  const online = useOnlineCount();

  // Typing indicators for whichever conversation is open
  const typingScope = useMemo(() => (!showingChat ? null : tab === "room" ? { room: true as const } : tab === "admin" && uid ? { thread: uid } : null), [tab, uid, showingChat]);
  // The admin account types and posts as "Admin", never under its own name.
  const typing = useTypingSignal(typingScope, uid ?? "", user?.isAdmin ? STAFF_NAME : user?.name ?? "");
  const typingNames = useTypingNames(typingScope, uid ?? "");

  // Staff = full admin or chat moderator. Inbox access needs the per-mod toggle.
  const isStaff = !!user?.isAdmin || modRole.isMod;
  // What this person may post in the room (admin toggles; the rules enforce the same).
  const perms = useCommunityPermissions();
  const { settings } = useSettings();
  // Christmas: Santa flies across once a Manila day when the Community Room opens; the header chip replays him.
  const xmas = useMemo(() => cleanChristmas(settings.christmas), [settings.christmas]);
  const clock = useNow(60_000);
  const xmasOn = christmasActive(xmas, !!user?.isAdmin, clock);
  // CHRISTMAS letters: one a day while Santa flies; trading and redeeming stay open until redeemUntil
  const lettersOn = lettersOpen(xmas, !!user?.isAdmin, clock);
  const canRedeem = redeemOpen(xmas, !!user?.isAdmin, clock);
  const showXmas = xmasOn || canRedeem;
  const xmasToday = manilaDate(clock);
  const { player: xmasPlayer, loaded: xmasLoaded } = useXmasPlayer(user?.uid, showXmas && xmas.letters);
  const xmasGifts = useMyXmasGifts(user?.uid, showXmas && xmas.letters);
  const [collect, setCollect] = useState<CollectResult | null>(null);
  const [santaPlay, setSantaPlay] = useState(0);
  const [letterCard, setLetterCard] = useState(0);
  const askedRef = useRef<string | null>(null);
  const roomOnScreen = showingChat && tab === "room";
  // Christmas look of the room (rotating daily or one theme) and Santa drops (snow, then gifts to catch)
  const xmasTheme = xmasOn ? themeFor(xmas, clock) : null;
  const liveDrop = useLiveDrop(xmas.mode !== "off" && xmas.letters);
  const shownDrop = liveDrop && (liveDrop.audience === "everyone" || user?.isAdmin) ? liveDrop : null;
  const serverOffset = useServerOffset(!!shownDrop);
  const [snowy, setSnowy] = useState(false);
  // New Year "Pop 2027": the fireworks show, the balloon rounds, the 2027 board and the midnight reveal
  const ny = useMemo(() => cleanNewYear(settings.newYear), [settings.newYear]);
  const nyOn = nyActive(ny, !!user?.isAdmin, clock);
  const nyRound = useNyRound(nyOn);
  // the last-chance rush: the real one for everyone, or an admin's practice run (practice boards and spots)
  const nyRushReal = useNyRush("rush", nyOn);
  const nyRushTest = useNyRush("rush_test", nyOn && !!user?.isAdmin);
  const nyPractice = !!user?.isAdmin && nyRushTest?.status === "on";
  const nyRush = nyPractice ? nyRushTest : nyRushReal?.audience === "everyone" && rushShown(nyRushReal, clock) ? nyRushReal : null;
  const rushPops = useRushPops(nyRound?.rush ? nyRound.id : null);
  const nyShownRaw = nyRound && (nyRound.audience === "everyone" || user?.isAdmin) ? nyRound : null;
  const nyShown = useMemo(() => (nyShownRaw?.rush ? { ...nyShownRaw, pops: rushPops } : nyShownRaw), [nyShownRaw, rushPops]);
  const { player: nyPlayer } = useNyPlayer(user?.uid, nyOn, nyPractice);
  const nyRealSpots = useNySpots(nyOn && !nyPractice);
  const nyPracticeSpots = useNyPracticeSpots(nyPractice);
  const nySpots = nyPractice ? nyPracticeSpots : nyRealSpots;
  const nyReveal = useNyReveal(nyOn);
  // New Year midnight fireworks: mounted from 15 min before to 10 min after 12:00 AM
  const nyMidnight = clock >= NY_MIDNIGHT - 15 * 60_000 && clock < NY_MIDNIGHT + 10 * 60_000;
  const nyOffset = useServerOffset(nyOn || nyMidnight);
  const nyBoard = useState(false);
  // today's letter: asked once per day per visit, only when the board doesn't have it yet
  useEffect(() => {
    if (!lettersOn || !roomOnScreen || demoMode || !xmasLoaded) return;
    if (xmasPlayer?.lastDay === xmasToday || askedRef.current === xmasToday) return;
    askedRef.current = xmasToday;
    xmasCollect().then((r) => {
      setCollect(r);
      if (r.status === "new") setLetterCard((n) => n + 1);
    }).catch(() => { askedRef.current = null; });
  }, [lettersOn, roomOnScreen, demoMode, xmasLoaded, xmasPlayer?.lastDay, xmasToday]);
  // what the card says about today's letter: just received, already collected, or (after the season) closed
  const collectView: CollectResult | null =
    collect?.status === "new" && collect.player.lastDay === xmasToday ? collect
    : !lettersOn ? (xmasPlayer ? { ok: true, status: "closed", double: false, player: xmasPlayer } : null)
    : xmasPlayer?.lastDay === xmasToday ? { ok: true, status: "already", double: false, player: xmasPlayer }
    : collect;
  const roomCaps = uploadLimitsFor(settings, "room");
  const inboxCaps = uploadLimitsFor(settings, "inbox");
  // Team Leaders may always send pictures, video and links in the room (the rules say the same)
  const canVideo = !!user?.isAdmin || (modRole.isMod && perms.modsVideo) || perms.membersVideo || tlRole.isTL;
  const canLinks = !!user?.isAdmin || (modRole.isMod && perms.modsLinks) || perms.membersLinks || tlRole.isTL;
  const canImage = isStaff || perms.membersImages || tlRole.isTL;
  const tlBadges = useTeamLeaderBadges(perms.tlBadges !== false);
  // Chat lock: members with no plan read and react, but posting opens a pop-up instead.
  const chatLock = useChatLock(perms, isStaff || tlRole.isTL);
  const lockCfg = chatLockOf(settings.community);
  const [lockSheet, setLockSheet] = useState(false);
  const canInbox = !!user?.isAdmin || (modRole.isMod && modRole.inbox);
  const inboxThreads = useInboxList(canInbox);
  // Team Leader threads: a leader wrote to this member
  const dmThreads = useMemberDmThreads(uid);
  const dmTl = tab.startsWith("dm:") ? tab.slice(3) : null;
  const dmThread = dmThreads.find((t) => t.tlUid === dmTl) ?? null;
  const dmFeed = useDm(dmTl, dmTl ? uid : null);
  const dmBadge = useMemo(() => new Set(dmTl ? [dmTl] : []), [dmTl]);
  const inboxUnread = inboxThreads.filter(needsReply).length;

  // The chat boxes are sized to fill the screen. When the "Turn on notifications"
  // banner shows above them they shrink by its height, so the message box (and the
  // admin's send button) stays on screen.
  const [pushBox, setPushBox] = useState<HTMLDivElement | null>(null);
  const [pushH, setPushH] = useState(0);
  useEffect(() => {
    if (!pushBox || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setPushH(Math.round(pushBox.getBoundingClientRect().height)));
    ro.observe(pushBox);
    return () => ro.disconnect();
  }, [pushBox]);

  // Deep link from Support: /community#admin
  useEffect(() => {
    if (typeof window === "undefined") return;
    const h = window.location.hash;
    const key = tabFromHash(h);
    if (!key) return;
    setTab(key);
    // a link straight to a chat opens it, on phones too — with the list underneath,
    // so the phone's Back button lands on the chat list rather than leaving
    setPhoneOpen(true);
    if (!window.matchMedia("(min-width: 1024px)").matches) {
      const base = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, "", base);
      window.history.pushState(null, "", `${base}${h}`);
      pushedRef.current = true;
    }
  }, []);

  // Admins need their RTDB moderator flag before posting as admin.
  useEffect(() => {
    if (user?.isAdmin) ensureCommunityAdmin();
  }, [user?.isAdmin]);

  useEffect(() => {
    if (!showingChat || !dmTl || !uid || !dmThread || !isDmUnread(dmThread, "member")) return;
    markDmRead(dmTl, uid, "member");
  }, [showingChat, dmTl, uid, dmThread, dmFeed.messages.length]);

  // Mark the admin thread read whenever it's open and new messages arrive.
  useEffect(() => {
    if (!showingChat || tab !== "admin" || !uid || !inboxMeta || !adminUnread) return;
    markInboxRead(uid, "user");
  }, [showingChat, tab, uid, inboxMeta, adminUnread, inbox.length]);

  // The room counts as read up to the newest message while its tab is open
  // (that is what clears the badges on the menu and the app icon).
  const newestRoomAt = room.length ? room[room.length - 1].at : 0;
  const roomReadAt = useRoomReadAt(uid);
  const roomUnread = useRoomUnread(!!uid && !demoMode);
  useEffect(() => {
    if (!showingChat || tab !== "room" || !uid || demoMode || !newestRoomAt || newestRoomAt <= roomReadAt) return;
    setRoomRead(uid, newestRoomAt);
  }, [showingChat, tab, uid, demoMode, newestRoomAt, roomReadAt]);

  // Admin-created rooms this person may enter (admins: all that are not hidden… and hidden ones too)
  const allRooms = useRooms();
  // Exclusive rooms: everyone sees the name with a lock; only people the admin added get in.
  const memberOf = useMyRoomMemberships(allRooms);
  const viewer = useMemo(() => ({ isAdmin: !!user?.isAdmin, isMod: modRole.isMod, isTL: tlRole.isTL, memberOf }), [user?.isAdmin, modRole.isMod, tlRole.isTL, memberOf]);
  const rooms = useMemo(() => visibleRooms(allRooms, viewer), [allRooms, viewer]);
  const listed = useMemo(() => listedRooms(allRooms, viewer), [allRooms, viewer]);
  const roomsUnread = useRoomsUnread(rooms, !!uid && !demoMode, memberOf);
  const openRoom = tab.startsWith("room:") ? listed.find((r) => `room:${r.id}` === tab) ?? null : null;
  const openLocked = !!openRoom && !canSeeRoom(openRoom, viewer);

  if (!user) return null;

  const onLockedTry = chatLock.locked && !muted && !demoMode ? () => setLockSheet(true) : undefined;

  const sender = { uid: user.uid, name: user.name, isAdmin: user.isAdmin, isMod: modRole.isMod, isTL: tlRole.isTL, photo: me?.profile?.photoURL ?? null };

  const moderation = isStaff
    ? {
        onDelete: (m: ChatItem) => deleteRoomMessage(m.id),
        onPin: (m: ChatItem) => setPinnedMessage(pinned?.id === m.id ? null : m.id),
        onMute: (m: ChatItem) => muteUser(m.senderId, m.name),
        onUnmute: (m: ChatItem) => unmuteUser(m.senderId),
        onBoost: (m: ChatItem, b: Boost) => setRoomBoost(m.id, b),
        mutedUids,
      }
    : { onDelete: (m: ChatItem) => (m.senderId === user.uid ? deleteRoomMessage(m.id) : Promise.resolve()) };

  const lastRoom = room[room.length - 1];

  const back = !wide ? (
    <button type="button" onClick={backToList} className="w-8 h-8 -ml-1 shrink-0 flex items-center justify-center text-blue" aria-label="Back to chats"><ArrowLeft className="w-5 h-5" /></button>
  ) : null;
  // full screen on phones: no card border or corners around the chat
  const fill = !wide ? "rounded-none border-0" : undefined;

  const roomHeader = (
    <div className={cn("relative flex items-center gap-2.5 px-3 py-2.5 border-b border-border shrink-0", xmasTheme && "xmas-glass z-[7]")}>
      {back}
      <div className="relative shrink-0">
        <div className="w-9 h-9 rounded-full bg-[#F5C66B] text-[#2A1D05] text-[12px] font-extrabold flex items-center justify-center">IC</div>
        <span className="absolute -right-0.5 -bottom-0.5 w-3 h-3 rounded-full bg-green border-2 border-card" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-bold m-0 truncate">Community Room</p>
        <p className="text-[11px] text-text-muted m-0">{online !== null ? `${online.toLocaleString()} active now` : "Everyone at Investure"}</p>
      </div>
      {showXmas && <SantaChip cfg={xmas} onClick={() => setSantaPlay((n) => n + 1)} />}
      {nyOn && <NyBoardChip player={nyPlayer} open={nyBoard[0]} onClick={() => nyBoard[1]((o) => !o)} />}
      {xmasTheme && <ChristmasLights fast={snowy} />}
    </div>
  );

  // Office hours (admin-set): "Online now" / "Back tomorrow at 9:00 AM" in the Admin chat.
  const hoursCfg = officeHoursOf(settings.officeHours);
  const office = hoursCfg.enabled && hoursCfg.showHours ? officeStatus(hoursCfg, clock) : null;
  const officeLine = !office ? "Private conversation with the Investure team"
    : office.open ? `Online now · until ${office.closesLabel}`
    : office.opensAt === null ? "Offline right now"
    : `Back ${office.when === "today" ? "today" : office.when === "tomorrow" ? "tomorrow" : office.dayName} at ${office.opensLabel}`;
  const adminHeader = (
    <div className="shrink-0">
    <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-border">
      {back}
      <div className="w-9 h-9 rounded-full bg-[#F5C66B]/20 border border-[#F5C66B]/40 flex items-center justify-center shrink-0">
        <ShieldCheck className="w-4 h-4 text-[#F5C66B]" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-bold m-0 truncate">Message Admin</p>
        <p className="text-[11px] text-text-muted m-0 flex items-center gap-1.5">
          {office && <span className={cn("w-[7px] h-[7px] rounded-full shrink-0", office.open ? "bg-green" : "bg-[#F59E0B]")} />}
          {officeLine}
        </p>
      </div>
    </div>
    {office && !office.open && (
      <p className="mx-2.5 mt-2 mb-0 px-3 py-2 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/25 text-[11.5px] text-[#f8d38a]">
        🌙 We&rsquo;re offline right now. Leave a message and we&rsquo;ll reply {opensPhrase(office)}.
      </p>
    )}
    </div>
  );

  const chatItems: { key: Tab; label: string; sub: string; at?: number; unread: number; icon: React.ReactNode; locked?: boolean }[] = [
    {
      key: "room",
      label: "Community Room",
      sub: previewOf(lastRoom),
      at: lastRoom?.at,
      unread: showingChat && tab === "room" ? 0 : roomUnread,
      icon: (
        <div className="relative shrink-0">
          <div className="w-11 h-11 rounded-full bg-[#F5C66B] text-[#2A1D05] text-[13px] font-extrabold flex items-center justify-center">IC</div>
          <span className="absolute right-0 bottom-0 w-3 h-3 rounded-full bg-green border-2 border-card" />
        </div>
      ),
    },
    ...listed.map((r) => {
      // someone not added to an exclusive room sees only its name and a lock
      const locked = !canSeeRoom(r, viewer);
      return {
        key: `room:${r.id}` as Tab,
        label: r.name,
        sub: locked ? "" : r.blurb || `${ROOM_AUDIENCE_LABEL[r.audience]} · ${ROOM_POSTING_LABEL[r.posting]}`,
        at: undefined,
        unread: locked || (showingChat && tab === `room:${r.id}`) ? 0 : roomsUnread.byRoom[r.id] ?? 0,
        locked,
        icon: locked ? (
          <div className="w-11 h-11 rounded-full bg-card-elev border border-[#F5C66B]/40 flex items-center justify-center shrink-0 text-[#F5C66B]"><Lock className="w-[18px] h-[18px]" /></div>
        ) : (
          <div className="w-11 h-11 rounded-full bg-card-elev border border-border flex items-center justify-center shrink-0 text-gold text-[14px] font-extrabold">{r.name.slice(0, 1).toUpperCase()}</div>
        ),
      };
    }),
    {
      key: "admin",
      label: "Message Admin",
      sub: inboxMeta?.lastText ? `${inboxMeta.lastFrom === "admin" ? "Admin" : "You"}: ${inboxMeta.lastText}` : "Private line to the Investure team",
      at: inboxMeta?.lastAt,
      unread: adminUnread ? 1 : 0,
      icon: (
        <div className="w-11 h-11 rounded-full bg-[#F5C66B]/20 border border-[#F5C66B]/40 flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5 text-[#F5C66B]" />
        </div>
      ),
    },
    ...(tlRole.isTL
      ? [
          {
            key: "team" as Tab,
            label: "My team chats",
            sub: "Message members directly as a Team Leader",
            at: undefined,
            unread: 0,
            icon: (
              <div className="w-11 h-11 rounded-full bg-[#5CE0D2]/15 border border-[#5CE0D2]/40 flex items-center justify-center shrink-0">
                <Crown className="w-5 h-5 text-[#5CE0D2]" />
              </div>
            ),
          },
        ]
      : []),
    ...dmThreads.map((t) => ({
      key: `dm:${t.tlUid}` as Tab,
      label: t.name,
      sub: t.lastText ? `${t.lastFrom === t.tlUid ? t.name.split(" ")[0] : "You"}: ${t.lastText}` : "Team Leader",
      at: t.lastAt,
      unread: isDmUnread(t, "member") ? 1 : 0,
      icon: <Avatar src={t.photo} name={t.name} id={t.tlUid} size={44} ring="ring-1 ring-[#5CE0D2]/40" />,
    })),
    ...(canInbox
      ? [
          {
            key: "inbox" as Tab,
            label: "Inbox",
            sub: inboxThreads.length ? `${inboxThreads.length} member conversation${inboxThreads.length === 1 ? "" : "s"}` : "Member conversations",
            at: inboxThreads[0]?.lastAt,
            unread: inboxUnread,
            icon: (
              <div className="w-11 h-11 rounded-full bg-blue/15 flex items-center justify-center shrink-0">
                <Inbox className="w-5 h-5 text-blue" />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div style={{ "--chat-offset": `${235 + pushH}px` } as React.CSSProperties}>
      <TopHeader title="Community" subtitle="Chat with everyone, or message the admin directly" />
      {showXmas && (
        <SantaFlyby cfg={xmas} play={santaPlay} open={letterCard} stay={xmas.letters}>
          {xmas.letters && (lettersOn || xmasPlayer) && <LetterPanel player={xmasPlayer} collect={collectView} canRedeem={canRedeem} gifts={xmasGifts} today={xmasToday} />}
        </SantaFlyby>
      )}

      {demoMode && (
        <p className="text-[11px] text-text-muted bg-card border border-border rounded-lg px-3 py-2 mb-3 m-0">
          Chat isn&apos;t available right now.
        </p>
      )}

      {/* flow-root so the measured height includes the banner's bottom margin */}
      <div ref={setPushBox} className="flow-root">
        <PushCard />
      </div>

      {/* Phone: Messenger-style list of chats (a chat then opens full screen) */}
      {!wide && !phoneOpen && (
        <div className="bg-card border border-border rounded-xl py-2">
          <div className="px-3.5 pt-1.5 pb-2">
            <div className="flex items-baseline justify-between">
              <span className="text-[22px] font-extrabold tracking-tight">Chats</span>
              {online !== null && <span className="text-[11px] text-text-subtle">{online.toLocaleString()} active now</span>}
            </div>
            <div className="mt-2 flex items-center gap-2 px-3.5 py-2 bg-canvas rounded-full">
              <Search className="w-4 h-4 text-text-subtle shrink-0" />
              <input value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="bg-transparent text-[14px] outline-none w-full text-text placeholder:text-text-subtle" />
            </div>
          </div>
          {chatItems
            .filter((c) => { const s = chatSearch.trim().toLowerCase(); return !s || c.label.toLowerCase().includes(s) || c.sub.toLowerCase().includes(s); })
            .map((c) => (
              <button key={c.key} onClick={() => openChat(c.key)} className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left active:bg-card-elev transition">
                {c.icon}
                <div className="min-w-0 flex-1">
                  <p className={cn("text-[15px] m-0 truncate flex items-center gap-1", c.unread ? "font-bold text-text" : "font-semibold text-text")}>
                    <span className="truncate">{c.label}</span>
                    {c.locked && <Lock className="w-3.5 h-3.5 text-text-subtle shrink-0" aria-label="Locked" />}
                  </p>
                  {c.sub && <p className={cn("text-[13px] m-0 truncate mt-0.5", c.unread ? "text-text font-semibold" : "text-text-muted")}>{c.sub}</p>}
                </div>
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  {c.at ? <span className={cn("text-[11px]", c.unread ? "text-text" : "text-text-subtle")}>{formatRelative(c.at)}</span> : null}
                  {c.unread > 1 ? (
                    <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-blue text-white text-[11px] font-bold flex items-center justify-center">{c.unread > 99 ? "99+" : c.unread}</span>
                  ) : c.unread === 1 ? (
                    <span className="w-2.5 h-2.5 rounded-full bg-blue" />
                  ) : null}
                </div>
              </button>
            ))}
        </div>
      )}

      {!showingChat ? null : tab === "inbox" && canInbox ? (
        <div className={cn(!wide && "fixed inset-0 z-[65] bg-canvas flex flex-col overflow-y-auto px-2 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] [--chat-offset:calc(64px+env(safe-area-inset-top)+env(safe-area-inset-bottom))]")}>
          {!wide ? (
            <button onClick={backToList} className="flex items-center gap-1.5 text-[14px] text-blue font-semibold py-3 px-1 shrink-0"><ArrowLeft className="w-5 h-5" /> Chats</button>
          ) : (
            <button onClick={() => setTab("room")} className="inline-flex items-center gap-1.5 text-[11px] text-text-muted hover:text-text mb-2">← Back to chats</button>
          )}
          <InboxPanel staff={{ uid: user.uid, name: STAFF_NAME, isAdmin: user.isAdmin, isMod: modRole.isMod }} canSend={!demoMode} />
        </div>
      ) : tab === "team" && tlRole.isTL ? (
        <div className={cn(!wide && "fixed inset-0 z-[65] bg-canvas flex flex-col overflow-y-auto px-2 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] [--chat-offset:calc(64px+env(safe-area-inset-top)+env(safe-area-inset-bottom))]")}>
          {!wide ? (
            <button onClick={backToList} className="flex items-center gap-1.5 text-[14px] text-blue font-semibold py-3 px-1 shrink-0"><ArrowLeft className="w-5 h-5" /> Chats</button>
          ) : (
            <button onClick={() => setTab("room")} className="inline-flex items-center gap-1.5 text-[11px] text-text-muted hover:text-text mb-2">← Back to chats</button>
          )}
          <TeamLeaderPanel me={{ uid: user.uid, name: user.name, photo: me?.profile?.photoURL ?? null }} canSend={!demoMode} />
        </div>
      ) : (
        <div className={cn("lg:grid lg:grid-cols-[300px_1fr] lg:gap-3", !wide && "fixed inset-0 z-[65] bg-card flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] [--chat-offset:calc(env(safe-area-inset-top)+env(safe-area-inset-bottom))]")}>
          {/* Desktop: chat list */}
          <div className="hidden lg:flex flex-col bg-card border border-border rounded-xl p-2.5 gap-1" style={{ height: "calc(100dvh - var(--chat-offset, 235px))", minHeight: 460 }}>
            <div className="flex items-baseline justify-between px-2 pt-1 pb-2">
              <span className="text-[17px] font-extrabold tracking-tight">Chats</span>
              {online !== null && <span className="text-[10px] text-text-subtle">{online.toLocaleString()} active now</span>}
            </div>
            {chatItems.map((c) => (
              <button
                key={c.key}
                onClick={() => setTab(c.key)}
                className={cn("flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left transition", tab === c.key ? "bg-card-elev" : "hover:bg-card-elev/60")}
              >
                {c.icon}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className={cn("text-[13px] m-0 truncate flex items-center gap-1", c.unread ? "font-bold text-text" : "font-semibold text-text")}>
                      <span className="truncate">{c.label}</span>
                      {c.locked && <Lock className="w-3 h-3 text-text-subtle shrink-0" aria-label="Locked" />}
                    </p>
                    {c.at ? <span className="text-[10px] text-text-subtle shrink-0">{formatRelative(c.at)}</span> : null}
                  </div>
                  {c.sub && <p className={cn("text-[11px] m-0 truncate mt-0.5", c.unread ? "text-text font-medium" : "text-text-muted")}>{c.sub}</p>}
                </div>
                {c.unread > 0 && <span className="w-2.5 h-2.5 rounded-full bg-blue shrink-0" />}
              </button>
            ))}
            {pinned && (
              <button type="button" onClick={() => { setTab("room"); setJumpPin((n) => n + 1); }} className="mt-auto px-3 py-2.5 rounded-xl bg-canvas text-left hover:bg-card-elev transition" aria-label="Go to the pinned message">
                <p className="text-[9px] uppercase tracking-[0.1em] text-[#F5C66B] font-bold m-0 flex items-center gap-1"><Pin className="w-3 h-3" /> Pinned</p>
                <p className="text-[11px] text-text m-0 mt-0.5 line-clamp-2">{pinned.text ?? (pinned.kind === "image" ? "📷 Photo" : pinned.kind === "video" ? "🎬 Video" : pinned.kind === "sticker" ? stickerPreview(pinned.sticker) : "")}</p>
              </button>
            )}
          </div>

          {tab === "room" && (
            <ChatView
              key="room"
              className={fill}
              header={roomHeader}
              messages={room}
              loading={roomLoading}
              meUid={user.uid}
              uploaderUid={user.uid}
              emptyText="No messages yet — say hello to the community!"
              pinned={pinned}
              jumpToPinned={jumpPin}
              canSend={!muted && !demoMode}
              sendDisabledReason={muted ? "You've been muted in the Community Room. Message the admin if you think this is a mistake." : undefined}
              allowVideo={canVideo}
              allowImage={canImage}
              allowAlbum={!!user.isAdmin}
              maxImageBytes={roomCaps.imageMB * 1024 * 1024}
              maxVideoBytes={roomCaps.videoMB * 1024 * 1024}
              maxVideoSeconds={roomCaps.videoSeconds}
              keepOriginal={isStaff}
              blockLinks={!canLinks}
              hasMore={roomFeed.hasMore}
              loadingOlder={roomFeed.loadingOlder}
              onLoadOlder={roomFeed.loadOlder}
              historyStartLabel={isStaff ? "Beginning of the room" : "You joined the community here"}
              typingNames={typingNames}
              onTyping={typing.ping}
              onTypingStop={typing.stop}
              onSend={(p) => sendRoomMessage(sender, p)}
              onReact={chatLock.locked && !chatLock.reactions ? undefined : (m, emoji) => reactToRoomMessage(m.id, user.uid, emoji)}
              onLockedTry={onLockedTry}
              tlBadges={tlBadges}
              skin={xmasTheme}
              overlay={shownDrop || nyOn || nyMidnight ? (
                <>
                  {shownDrop && <SantaDrop drop={shownDrop} uid={user.uid} nextLabel={shownDrop.moreToday ? "later today" : null} offset={serverOffset} onPhase={setSnowy} />}
                  {nyOn && <PopOverlay round={nyShown} uid={user.uid} offset={nyOffset} cfg={ny} player={nyPlayer} spots={nySpots} reveal={nyReveal} isAdmin={!!user.isAdmin} board={nyBoard} rush={nyRush} practice={nyPractice} />}
                  {nyMidnight && <MidnightShow offset={nyOffset} />}
                </>
              ) : null}
              {...moderation}
            />
          )}

          {openRoom && openLocked && <LockedRoom name={openRoom.name} onBack={!wide ? backToList : undefined} fullScreen={!wide} />}

          {openRoom && !openLocked && (
            <RoomChat
              key={openRoom.id}
              room={openRoom}
              addedAt={memberOf[openRoom.id]}
              sender={sender}
              isStaff={isStaff}
              isMod={modRole.isMod}
              muted={muted}
              mutedUids={mutedUids}
              tlBadges={tlBadges}
              caps={roomCaps}
              demoMode={demoMode}
              onBack={!wide ? backToList : undefined}
              fullScreen={!wide}
              onLockedTry={onLockedTry}
              lockReactions={chatLock.locked && !chatLock.reactions}
            />
          )}

          {dmTl && (
            <ChatView
              key={tab}
              className={fill}
              header={
                <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-border shrink-0">
                  {back}
                  <Avatar src={dmThread?.photo} name={dmThread?.name ?? "Team Leader"} id={dmTl} size={36} ring="ring-1 ring-[#5CE0D2]/40" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-bold m-0 truncate flex items-center gap-1.5">{dmThread?.name ?? "Team Leader"} <span className="text-[8px] font-bold tracking-[0.06em] text-[#5CE0D2] bg-[#5CE0D2]/15 border border-[#5CE0D2]/40 px-1.5 py-px rounded-full">Team Leader</span></p>
                    <p className="text-[11px] text-text-muted m-0">Private conversation</p>
                  </div>
                </div>
              }
              messages={dmFeed.messages}
              loading={dmFeed.loading}
              meUid={user.uid}
              uploaderUid={user.uid}
              uploadFolder={`inbox/${user.uid}`}
              maxImageBytes={inboxCaps.imageMB * 1024 * 1024}
              maxVideoBytes={inboxCaps.videoMB * 1024 * 1024}
              maxVideoSeconds={inboxCaps.videoSeconds}
              emptyText="Your Team Leader will write here."
              canSend={!demoMode && !!dmThread}
              maxText={1000}
              hasMore={dmFeed.hasMore}
              loadingOlder={dmFeed.loadingOlder}
              onLoadOlder={dmFeed.loadOlder}
              tlBadges={dmBadge}
              onSend={(p) => sendDm({ uid: dmTl, name: dmThread?.name ?? "Team Leader", photo: dmThread?.photo ?? null }, { uid: user.uid, name: user.name, photo: me?.profile?.photoURL ?? null }, false, p)}
              onReact={(m, emoji) => reactToDm(dmTl, user.uid, m.id, user.uid, emoji)}
              onDelete={(m) => (m.senderId === user.uid ? deleteDmMessage(dmTl, user.uid, m.id) : Promise.resolve())}
            />
          )}

          {tab === "admin" && (
            <ChatView
              key="admin"
              className={fill}
              header={adminHeader}
              messages={inbox}
              loading={inboxLoading}
              meUid={user.uid}
              uploaderUid={user.uid}
              uploadFolder={`inbox/${user.uid}`}
              maxImageBytes={inboxCaps.imageMB * 1024 * 1024}
              maxVideoBytes={inboxCaps.videoMB * 1024 * 1024}
              maxVideoSeconds={inboxCaps.videoSeconds}
              emptyText="This is a private conversation between you and the admin team. Send a message and we'll reply here."
              canSend={!demoMode}
              maxText={1000}
              hasMore={inboxFeed.hasMore}
              loadingOlder={inboxFeed.loadingOlder}
              onLoadOlder={inboxFeed.loadOlder}
              typingNames={typingNames}
              onTyping={typing.ping}
              onTypingStop={typing.stop}
              onSend={(p) => sendInboxMessage(user.uid, { uid: user.uid, name: user.name, isAdmin: false, photo: me?.profile?.photoURL ?? null }, p, { name: user.name, email: user.email })}
              onReact={(m, emoji) => reactToInboxMessage(user.uid, m.id, user.uid, emoji)}
            />
          )}
        </div>
      )}
      <ChatLockSheet
        open={lockSheet}
        onClose={() => setLockSheet(false)}
        text={lockCfg.text}
        tlOn={lockCfg.tlOn}
        onAdmin={() => { setLockSheet(false); openChat("admin"); }}
        onTl={(tl) => { setLockSheet(false); openChat(`dm:${tl}`); }}
      />
    </div>
  );
}
