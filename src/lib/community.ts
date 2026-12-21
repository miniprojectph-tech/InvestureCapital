"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDoc, collection, doc, onSnapshot, updateDoc, writeBatch } from "firebase/firestore";
import {
  ref,
  onValue,
  query as rtdbQuery,
  orderByChild,
  limitToLast,
  startAt,
  endBefore,
  push,
  update,
  remove,
  set,
  get,
  onDisconnect,
  serverTimestamp,
} from "firebase/database";
import { httpsCallable } from "firebase/functions";
import {
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
  type FirebaseStorage,
} from "firebase/storage";
import { getFirebase } from "./firebase";
import { stickerPreview } from "./stickers";
import { useAuth } from "./auth";
import { DEFAULT_COMMUNITY, type CommunityConfig } from "./settings";

// Community chat lives in Realtime Database (bandwidth-priced, not per-read).
// Clients write directly under rules — see database.rules.json — and media goes
// to Storage under /community/{uid}/ after being compressed on-device.

export type ChatKind = "text" | "image" | "video" | "sticker";

/** Quoted message a reply points at (a snapshot, so it survives deletion). */
export type ReplyRef = { id: string; name: string; text?: string };

/** One reaction per member per message, keyed by uid → emoji (Messenger style). */
export type Reactions = Record<string, string>;

export type ChatMedia = {
  url: string;
  thumb?: string;
  poster?: string;
  original?: string;
  w?: number;
  h?: number;
  duration?: number;
};

/** Normalised message used by the chat UI for both the room and inboxes. */
export type ChatItem = {
  id: string;
  senderId: string; // uid, or "admin" for admin replies in an inbox
  name: string;
  /** Sender's profile picture at the time of posting (members only). */
  photo?: string;
  kind: ChatKind;
  text?: string;
  media?: ChatMedia;
  at: number;
  admin: boolean;
  /** Posted by a chat moderator (shows a "Mod" tag instead of "Admin"). */
  mod?: boolean;
  /** "<pack>/<id>" for kind "sticker" — see lib/stickers.ts. */
  sticker?: string;
  replyTo?: ReplyRef;
  reactions?: Reactions;
  /** Team-added reaction counts (room only) — see setRoomBoost. */
  boost?: Boost;
  /** Posted by a Team Leader (the chip shows while their badge is switched on). */
  tl?: boolean;
  /** Admin multi-photo post: every photo in order (the first is also `media`). */
  album?: ChatMedia[];
};

/** Most photos one admin post can carry. */
export const MAX_ALBUM = 10;

/** A member granted chat-only moderator powers by a full admin. */
export type ChatMod = { uid: string; name: string; at: number; inbox: boolean };
/** A member the admin named Team Leader: own name + chip in the room, media and links allowed, direct messages to members. */
export type TeamLeader = { uid: string; name: string; at: number; badge: boolean };

export type InboxMeta = {
  uid: string;
  name: string;
  email?: string;
  lastAt: number;
  lastText: string;
  lastFrom: string;
  userReadAt?: number;
  adminReadAt?: number;
  /** Set when the welcome message opened the thread; cleared by the first staff reply. */
  newMember?: boolean;
  joinedAt?: number;
  /** Set when the office-hours automatic reply went out; cleared by the next staff reply. */
  afterHours?: number | null;
};

export type MutedUser = { uid: string; name: string; at: number; /** muted by a ban; lifted with it */ ban?: boolean };

export const MAX_TEXT = 500;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 30;
export const MAX_GIF_BYTES = 3 * 1024 * 1024;

/** isAdmin = full app admin; isMod = chat-only moderator (see ChatMod). */
export type Sender = { uid: string; name: string; isAdmin: boolean; isMod?: boolean; /** Team Leader: posts under their own name with the chip */ isTL?: boolean; /** profile picture URL, carried on each message */ photo?: string | null };
/** The one name the team posts under: the admin account in the room, and admin or moderators in private chats. */
export const STAFF_NAME = "Admin";
export type SendPayload = { kind: ChatKind; text?: string; media?: ChatMedia; album?: ChatMedia[]; sticker?: string; replyTo?: ReplyRef };

type RawCommon = { kind: ChatKind; text?: string; media?: ChatMedia; album?: unknown; at: number; sticker?: string; replyTo?: ReplyRef; re?: Reactions; photo?: string };

/** RTDB hands lists back as arrays (or objects when sparse); keep only real photos, two or more. */
function albumOf(raw: unknown): ChatMedia[] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const list = (Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>))
    .filter((x): x is ChatMedia => !!x && typeof (x as ChatMedia).url === "string")
    .slice(0, MAX_ALBUM);
  return list.length > 1 ? list : undefined;
}
type RawRoom = RawCommon & { uid: string; name: string; admin?: boolean; mod?: boolean; tl?: boolean; boost?: Boost };
type RawInbox = RawCommon & { from: string; name: string };

// ===== Hooks =====

const roomToItem = (id: string, raw: unknown): ChatItem => {
  const m = raw as RawRoom;
  // The admin account never shows its own name in the room — always "Admin" (older posts included).
  const admin = !!m.admin && !m.mod;
  return { id, senderId: m.uid, name: admin ? STAFF_NAME : m.name, photo: admin ? undefined : m.photo, kind: m.kind, text: m.text, media: m.media, at: m.at, admin, mod: false, tl: !admin && m.tl === true, sticker: m.sticker, replyTo: m.replyTo, reactions: m.re, boost: m.boost, album: albumOf(m.album) };
};

const inboxToItem = (id: string, raw: unknown): ChatItem => {
  const m = raw as RawInbox;
  // Every reply from the team — admin or a moderator with inbox access — reads as "Admin" (older "Moderator" replies included).
  const admin = m.from === "admin";
  return { id, senderId: m.from, name: admin ? STAFF_NAME : m.name, photo: admin ? undefined : m.photo, kind: m.kind, text: m.text, media: m.media, at: m.at, admin, sticker: m.sticker, replyTo: m.replyTo, reactions: m.re, album: albumOf(m.album) };
};

const byTime = (a: ChatItem, b: ChatItem) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** How many messages the live listener holds, and how many each scroll-back fetches. */
const LIVE_WINDOW = 50;
const PAGE_SIZE = 100;

export type PagedMessages = {
  messages: ChatItem[];
  loading: boolean;
  /** True while older history exists beyond what's loaded. */
  hasMore: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
};

/**
 * History is kept forever, so nothing loads it all: a live listener holds the
 * newest LIVE_WINDOW messages and `loadOlder` pages further back on demand.
 *
 * `since`: undefined = not ready yet, null = no lower bound (staff / private
 * threads), number = the member's join date. Room rules only support EQUALITY
 * on query.startAt, so a member's every query starts exactly at that date.
 */
function usePagedMessages(
  path: string | null,
  since: number | null | undefined,
  toItem: (id: string, raw: unknown) => ChatItem,
): PagedMessages {
  const store = useRef(new Map<string, ChatItem>());
  const busy = useRef(false);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // A denied read cancels the listener for good, so re-subscribe a few times —
  // covers an admin/moderator whose RTDB flag lands just after the first try.
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    store.current = new Map();
    setVersion((v) => v + 1);
    setHasMore(false);
    if (!path || since === undefined) return;
    const { rtdb } = getFirebase();
    if (!rtdb) { setLoading(false); return; }
    setLoading(true);

    const bounds = since === null ? [] : [startAt(since)];
    const q = rtdbQuery(ref(rtdb, path), orderByChild("at"), ...bounds, limitToLast(LIVE_WINDOW));
    let first = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const unsub = onValue(
      q,
      (snap) => {
        const val = (snap.val() as Record<string, unknown> | null) ?? {};
        const items = Object.entries(val).map(([id, raw]) => toItem(id, raw));
        const ids = new Set(items.map((i) => i.id));
        if (items.length === 0) {
          store.current.clear();
        } else {
          // Inside the live window, anything missing from the snapshot was
          // deleted. Older entries (paged in, or scrolled out) are kept.
          const minAt = Math.min(...items.map((i) => i.at));
          for (const [id, it] of store.current) if (it.at >= minAt && !ids.has(id)) store.current.delete(id);
          for (const it of items) store.current.set(it.id, it);
        }
        if (first) {
          setHasMore(items.length >= LIVE_WINDOW);
          first = false;
        }
        setVersion((v) => v + 1);
        setLoading(false);
      },
      () => {
        setLoading(false);
        if (retry < 3) retryTimer = setTimeout(() => setRetry((r) => r + 1), 1500);
      },
    );
    return () => {
      unsub();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [path, since, toItem, retry]);

  const loadOlder = useCallback(() => {
    if (!path || since === undefined || busy.current || !hasMore) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const oldest = [...store.current.values()].sort(byTime)[0];
    if (!oldest) return;
    busy.current = true;
    setLoadingOlder(true);
    const bounds = since === null ? [] : [startAt(since)];
    const q = rtdbQuery(ref(rtdb, path), orderByChild("at"), ...bounds, endBefore(oldest.at, oldest.id), limitToLast(PAGE_SIZE));
    get(q)
      .then((snap) => {
        const val = (snap.val() as Record<string, unknown> | null) ?? {};
        const items = Object.entries(val).map(([id, raw]) => toItem(id, raw));
        for (const it of items) store.current.set(it.id, it);
        setHasMore(items.length >= PAGE_SIZE);
        setVersion((v) => v + 1);
      })
      .catch(() => setHasMore(false))
      .finally(() => {
        busy.current = false;
        setLoadingOlder(false);
      });
  }, [path, since, hasMore, toItem]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const messages = useMemo(() => [...store.current.values()].sort(byTime), [version]);
  return { messages, loading, hasMore, loadingOlder, loadOlder };
}

const DAY_MS = 86_400_000;

/**
 * How far before their join date a member may read back, in ms (admin setting
 * "historyBackDays", mirrored to RTDB for the rules). undefined until known;
 * 0 when the setting isn't there yet, which is the old "from join date" rule.
 * The rules accept exactly joinedAt or joinedAt - days, so both must agree.
 */
export function useHistoryBackMs(enabled = true): number | undefined {
  const { user } = useAuth();
  const [ms, setMs] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(
      ref(rtdb, "community/settings/historyBackDays"),
      (s) => { const v = s.val(); setMs(typeof v === "number" && Number.isInteger(v) && v >= 0 ? v * DAY_MS : 0); },
      () => setMs(0),
    );
  }, [user, enabled]);
  return ms;
}

/**
 * The Community Room. Members see messages from `historyBackDays` before the
 * day they signed up (enforced by rules via `members/{uid}/joinedAt`); pass
 * `all = true` for staff, who may read the full history.
 */
export function useCommunityRoom(all = false): PagedMessages {
  const { user } = useAuth();
  const [joined, setJoined] = useState<number | null>(null);
  const [mirrorFailed, setMirrorFailed] = useState(false);

  // Resolve the member's join date (server-mirrored) before querying.
  useEffect(() => {
    if (!user || all) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `members/${user.uid}/joinedAt`), (s) => {
      const v = s.val();
      if (typeof v === "number") setJoined(v);
      // First visit — the mirror write re-fires this listener. If the mirror
      // can't be created, stop the spinner rather than hang.
      else ensureCommunityMember().then((j) => { if (j === null) setMirrorFailed(true); });
    });
  }, [user, all]);

  const back = useHistoryBackMs(!all);
  const since = !user ? undefined : all ? null : joined === null || back === undefined ? undefined : joined - back;
  const paged = usePagedMessages(user ? "community/room" : null, since, roomToItem);
  return { ...paged, loading: paged.loading && !mirrorFailed };
}

/** Mirrors the member's sign-up date into RTDB so the room can hide older history. */
export function ensureCommunityMember(): Promise<number | null> {
  const { functions } = getFirebase();
  if (!functions) return Promise.resolve(null);
  return httpsCallable<unknown, { ok: boolean; joinedAt: number }>(functions, "ensureCommunityMember")({})
    .then((r) => r.data.joinedAt)
    .catch(() => null);
}

/** The signed-in user's chat-moderator grant, if any. */
export function useChatModRole(): { isMod: boolean; inbox: boolean } {
  const { user } = useAuth();
  const [role, setRole] = useState({ isMod: false, inbox: false });
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `chatMods/${user.uid}`), (s) => {
      const v = s.val() as { inbox?: boolean } | null;
      setRole({ isMod: !!v, inbox: !!v?.inbox });
    });
  }, [user]);
  return role;
}

/** Admin only — every chat moderator. */
export function useChatMods(enabled: boolean): ChatMod[] {
  const { user } = useAuth();
  const [list, setList] = useState<ChatMod[]>([]);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "chatMods"), (s) => {
      const val = (s.val() as Record<string, { name?: string; at?: number; inbox?: boolean }> | null) ?? {};
      setList(
        Object.entries(val)
          .map(([uid, v]) => ({ uid, name: v.name ?? uid, at: v.at ?? 0, inbox: !!v.inbox }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    });
  }, [user, enabled]);
  return list;
}

/**
 * Moderators are listed in RTDB (chat rules) AND flagged on their own member
 * record (`isChatMod`, which only they and admins can read) for the Storage rules
 * that decide who may upload video.
 */
export async function addChatMod(uid: string, name: string, inbox: boolean) {
  await set(ref(needRtdb(), `chatMods/${uid}`), { name: name.slice(0, 40), at: serverTimestamp(), inbox });
  const { db } = getFirebase();
  if (db) await updateDoc(doc(db, "users", uid), { isChatMod: true });
}

export function setChatModInbox(uid: string, inbox: boolean) {
  return set(ref(needRtdb(), `chatMods/${uid}/inbox`), inbox);
}

export async function removeChatMod(uid: string) {
  await remove(ref(needRtdb(), `chatMods/${uid}`));
  const { db } = getFirebase();
  if (db) await updateDoc(doc(db, "users", uid), { isChatMod: false });
}

/** The signed-in user's Team Leader grant, if any. */
export function useTeamLeaderRole(): { isTL: boolean; badge: boolean } {
  const { user } = useAuth();
  const [role, setRole] = useState({ isTL: false, badge: false });
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `teamLeaders/${user.uid}`), (s) => {
      const v = s.val() as { badge?: boolean } | null;
      setRole({ isTL: !!v, badge: !!v && v.badge !== false });
    }, () => setRole({ isTL: false, badge: false }));
  }, [user]);
  return role;
}

/** Every Team Leader (the list is readable by every signed-in member so the room can draw the chips). */
export function useTeamLeaders(enabled = true): TeamLeader[] {
  const { user } = useAuth();
  const [list, setList] = useState<TeamLeader[]>([]);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "teamLeaders"), (s) => {
      const val = (s.val() as Record<string, { name?: string; at?: number; badge?: boolean }> | null) ?? {};
      setList(Object.entries(val).map(([uid, v]) => ({ uid, name: v.name ?? uid, at: v.at ?? 0, badge: v.badge !== false })).sort((a, b) => a.name.localeCompare(b.name)));
    }, () => setList([]));
  }, [user, enabled]);
  return list;
}

/** uids whose Team Leader chip is on right now (empty when the admin hid every chip). */
export function useTeamLeaderBadges(globalOn: boolean): ReadonlySet<string> {
  const list = useTeamLeaders(globalOn);
  return useMemo(() => new Set(globalOn ? list.filter((t) => t.badge).map((t) => t.uid) : []), [list, globalOn]);
}

async function auditTeamLeader(type: string, uid: string, name: string, title: string, by: string) {
  const { db } = getFirebase();
  if (!db) return;
  await addDoc(collection(db, "admin_audit"), { type, uid, userName: name, title, by, at: Date.now() });
}
/** Admin: name a member Team Leader (RTDB grant for the chat rules + a flag on their record for the Storage rules). */
export async function addTeamLeader(uid: string, name: string, byUid: string) {
  await set(ref(needRtdb(), `teamLeaders/${uid}`), { name: name.slice(0, 40), at: serverTimestamp(), badge: true });
  const { db } = getFirebase();
  if (db) await updateDoc(doc(db, "users", uid), { isTeamLeader: true });
  await auditTeamLeader("team_leader_added", uid, name, `${name} named Team Leader`, byUid);
}
export async function setTeamLeaderBadge(uid: string, name: string, badge: boolean, byUid: string) {
  await set(ref(needRtdb(), `teamLeaders/${uid}/badge`), badge);
  await auditTeamLeader("team_leader_badge", uid, name, `Team Leader chip ${badge ? "shown" : "hidden"} for ${name}`, byUid);
}
export async function removeTeamLeader(uid: string, name: string, byUid: string) {
  await remove(ref(needRtdb(), `teamLeaders/${uid}`));
  const { db } = getFirebase();
  if (db) await updateDoc(doc(db, "users", uid), { isTeamLeader: false });
  await auditTeamLeader("team_leader_removed", uid, name, `${name} removed as Team Leader`, byUid);
}

// ===== Team Leader direct messages =====
// community/dm/{tl}/{member}/{msgId}; the leader's list at community/dmIndex/{tl}/{member}
// and the member's at community/dmMeta/{member}/{tl}. Only a leader may open a thread;
// the member can reply once it exists. Admins can read every thread (nothing says so in the UI).

export type DmThread = {
  tlUid: string; memberUid: string;
  /** Member's display name (leader's list) or the leader's name (member's list). */
  name: string;
  photo?: string | null;
  lastAt: number; lastText: string; lastFrom: string;
  tlReadAt?: number; memberReadAt?: number;
};
export type TlMember = { uid: string; name: string; joinedAt: number; placed: boolean; photoURL: string | null };

const dmItemFactory = (tlUid: string) => (id: string, raw: unknown): ChatItem => {
  const m = raw as RawInbox;
  return { id, senderId: m.from, name: m.name, photo: m.photo, kind: m.kind, text: m.text, media: m.media, at: m.at, admin: false, tl: m.from === tlUid, sticker: m.sticker, replyTo: m.replyTo, reactions: m.re };
};
/** One leader ↔ member conversation. */
export function useDm(tlUid: string | null, memberUid: string | null): PagedMessages {
  const toItem = useMemo(() => dmItemFactory(tlUid ?? ""), [tlUid]);
  return usePagedMessages(tlUid && memberUid ? `community/dm/${tlUid}/${memberUid}` : null, null, toItem);
}
/** A member's Team Leader threads (only leaders can open one). */
export function useMemberDmThreads(memberUid: string | null): DmThread[] {
  const { user } = useAuth();
  const [list, setList] = useState<DmThread[]>([]);
  useEffect(() => {
    if (!user || !memberUid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/dmMeta/${memberUid}`), (s) => {
      const val = (s.val() as Record<string, { tlName?: string; tlPhoto?: string | null; lastAt?: number; lastText?: string; lastFrom?: string; tlReadAt?: number; memberReadAt?: number }> | null) ?? {};
      setList(Object.entries(val).filter(([, v]) => !!v.lastAt).map(([tlUid, v]) => ({ tlUid, memberUid, name: v.tlName ?? "Team Leader", photo: v.tlPhoto ?? null, lastAt: v.lastAt ?? 0, lastText: v.lastText ?? "", lastFrom: v.lastFrom ?? "", tlReadAt: v.tlReadAt, memberReadAt: v.memberReadAt })).sort((a, b) => b.lastAt - a.lastAt));
    }, () => setList([]));
  }, [user, memberUid]);
  return list;
}
/** A leader's conversations (admins may pass any leader's uid). */
export function useLeaderDmThreads(tlUid: string | null): DmThread[] {
  const { user } = useAuth();
  const [list, setList] = useState<DmThread[]>([]);
  useEffect(() => {
    if (!user || !tlUid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/dmIndex/${tlUid}`), (s) => {
      const val = (s.val() as Record<string, { name?: string; photo?: string | null; lastAt?: number; lastText?: string; lastFrom?: string; tlReadAt?: number; memberReadAt?: number }> | null) ?? {};
      setList(Object.entries(val).filter(([, v]) => !!v.lastAt).map(([memberUid, v]) => ({ tlUid, memberUid, name: v.name ?? "Member", photo: v.photo ?? null, lastAt: v.lastAt ?? 0, lastText: v.lastText ?? "", lastFrom: v.lastFrom ?? "", tlReadAt: v.tlReadAt, memberReadAt: v.memberReadAt })).sort((a, b) => b.lastAt - a.lastAt));
    }, () => setList([]));
  }, [user, tlUid]);
  return list;
}
export function isDmUnread(t: DmThread, who: "tl" | "member"): boolean {
  const readAt = (who === "tl" ? t.tlReadAt : t.memberReadAt) ?? 0;
  const fromOther = who === "tl" ? t.lastFrom === t.memberUid : t.lastFrom === t.tlUid;
  return fromOther && t.lastAt > readAt;
}
/** Send inside a leader ↔ member thread. The leader's first message creates it. */
export async function sendDm(
  tl: { uid: string; name: string; photo?: string | null },
  member: { uid: string; name: string; photo?: string | null },
  asLeader: boolean,
  payload: SendPayload,
): Promise<void> {
  const rtdb = needRtdb();
  const id = push(ref(rtdb, `community/dm/${tl.uid}/${member.uid}`)).key;
  if (!id) throw new Error("Couldn't create message");
  const me = asLeader ? tl : member;
  const msg: Record<string, unknown> = { from: me.uid, name: me.name.slice(0, 40), kind: payload.kind, at: serverTimestamp(), ...optionalFields(payload, 1000) };
  if (me.photo && /^https:\/\/firebasestorage\.googleapis\.com\//.test(me.photo)) msg.photo = me.photo.slice(0, 1000);
  const idx = `community/dmIndex/${tl.uid}/${member.uid}`;
  const meta = `community/dmMeta/${member.uid}/${tl.uid}`;
  const preview = previewText(payload);
  const upd: Record<string, unknown> = {
    [`community/dm/${tl.uid}/${member.uid}/${id}`]: msg,
    [`community/lastDm/${me.uid}`]: serverTimestamp(),
    [`${idx}/lastAt`]: serverTimestamp(), [`${idx}/lastText`]: preview, [`${idx}/lastFrom`]: me.uid,
    [`${meta}/lastAt`]: serverTimestamp(), [`${meta}/lastText`]: preview, [`${meta}/lastFrom`]: me.uid,
  };
  if (asLeader) {
    // the leader owns both names: the member's on their list, their own on the member's
    upd[`${idx}/name`] = member.name.slice(0, 40);
    upd[`${idx}/photo`] = member.photo ?? null;
    upd[`${idx}/tlReadAt`] = serverTimestamp();
    upd[`${meta}/tlName`] = tl.name.slice(0, 40);
    upd[`${meta}/tlPhoto`] = tl.photo ?? null;
  } else {
    upd[`${idx}/memberReadAt`] = serverTimestamp();
    upd[`${meta}/memberReadAt`] = serverTimestamp();
  }
  await update(ref(rtdb), upd);
}
export function markDmRead(tlUid: string, memberUid: string, who: "tl" | "member") {
  const { rtdb } = getFirebase();
  if (!rtdb) return Promise.resolve();
  const k = who === "tl" ? "tlReadAt" : "memberReadAt";
  return update(ref(rtdb), { [`community/dmIndex/${tlUid}/${memberUid}/${k}`]: serverTimestamp(), [`community/dmMeta/${memberUid}/${tlUid}/${k}`]: serverTimestamp() });
}
export function deleteDmMessage(tlUid: string, memberUid: string, id: string) {
  return remove(ref(needRtdb(), `community/dm/${tlUid}/${memberUid}/${id}`));
}
export function reactToDm(tlUid: string, memberUid: string, msgId: string, uid: string, emoji: string | null) {
  const r = ref(needRtdb(), `community/dm/${tlUid}/${memberUid}/${msgId}/re/${uid}`);
  return emoji ? set(r, emoji) : remove(r);
}
/** The directory a leader may message (server-filtered: no admins, no test accounts). */
export async function tlMembers(): Promise<TlMember[]> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  const r = await httpsCallable<unknown, { members: TlMember[] }>(functions, "tlMembers")({});
  return r.data.members;
}

/** The admin's Community Room permissions, as mirrored for the chat rules. */
export function useCommunityPermissions(): CommunityConfig {
  const { user } = useAuth();
  const [v, setV] = useState<CommunityConfig>(DEFAULT_COMMUNITY);
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/settings"), (s) => setV({ ...DEFAULT_COMMUNITY, ...((s.val() as Partial<CommunityConfig>) ?? {}) }), () => setV(DEFAULT_COMMUNITY));
  }, [user]);
  return v;
}

/** Where a room's messages live: the main Community Room, or an admin-created room. */
export const roomMsgPath = (roomId?: string | null) => (roomId ? `community/roomMsgs/${roomId}` : "community/room");
const roomPinnedPath = (roomId?: string | null) => (roomId ? `community/roomPinned/${roomId}` : "community/pinned");

/** A pin lasts this many days from the day the pinned message was POSTED (rules + daily clean-up agree). */
export const PIN_DAYS = 30;
/** When a pin on this message ends (ms). */
export function pinEndsAt(m: { at: number }): number {
  return m.at + PIN_DAYS * DAY_MS;
}
/** Only messages from the last 30 days can be pinned. */
export function canPinMessage(m: { at: number }, now = Date.now()): boolean {
  return pinEndsAt(m) > now + 60_000;
}

/** The admin-pinned room message (fetched directly if it scrolled out of the window). Expired pins read as none. */
export function usePinnedMessage(messages: ChatItem[], roomId?: string | null): ChatItem | null {
  const { user } = useAuth();
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [fetched, setFetched] = useState<ChatItem | null>(null);

  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, roomPinnedPath(roomId)), (s) => setPinnedId((s.val() as string | null) ?? null), () => setPinnedId(null));
  }, [user, roomId]);

  const inList = pinnedId ? messages.find((m) => m.id === pinnedId) ?? null : null;

  useEffect(() => {
    if (!pinnedId || inList) { setFetched(null); return; }
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    let cancelled = false;
    get(ref(rtdb, `${roomMsgPath(roomId)}/${pinnedId}`)).then((s) => {
      if (cancelled) return;
      const m = s.val() as RawRoom | null;
      setFetched(m ? roomToItem(pinnedId, m) : null);
    });
    return () => { cancelled = true; };
  }, [pinnedId, inList, roomId]);

  const pin = inList ?? fetched;
  // eslint-disable-next-line react-hooks/purity -- a pin ends at a fixed time; checked on each render
  return pin && pinEndsAt(pin) > Date.now() ? pin : null;
}

export function useIsMuted(): boolean {
  const { user } = useAuth();
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/muted/${user.uid}`), (s) => setMuted(s.exists()));
  }, [user]);
  return muted;
}

/** Staff only — everyone currently muted in the room. */
export function useMutedUsers(enabled: boolean): MutedUser[] {
  const { user } = useAuth();
  const [list, setList] = useState<MutedUser[]>([]);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/muted"), (s) => {
      const val = (s.val() as Record<string, { name?: string; at?: number; ban?: boolean }> | null) ?? {};
      setList(
        Object.entries(val)
          .map(([uid, v]) => ({ uid, name: v.name ?? uid, at: v.at ?? 0, ...(v.ban ? { ban: true } : {}) }))
          .sort((a, b) => b.at - a.at),
      );
    }, () => setList([]));
  }, [user, enabled]);
  return list;
}

/** A member ↔ admin private thread. Kept forever; pages back like the room. */
export function useInbox(threadUid: string | null): PagedMessages {
  const { user } = useAuth();
  return usePagedMessages(user && threadUid ? `community/inbox/${threadUid}` : null, null, inboxToItem);
}

// ===== Storage stats (admin) =====

export type CommunityStats = {
  roomMessages: number;
  mediaFiles: number | null;
  mediaBytes: number | null;
  updatedAt: number;
};

/** Staff only — message/media totals maintained by a daily Cloud Function. */
export function useCommunityStats(enabled: boolean): CommunityStats | null {
  const { user } = useAuth();
  const [stats, setStats] = useState<CommunityStats | null>(null);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/stats"), (s) => setStats((s.val() as CommunityStats | null) ?? null), () => {});
  }, [user, enabled]);
  return stats;
}

/** One time window (Manila time) for the "N active now" starting number. `end` is inclusive; end before start wraps past midnight. */
export type ActiveWindow = { start: string; end: string; min: number; max: number; everyMin: number };

/** Admin-only settings behind the "N active now" number (Firestore `admin_private/communityActive`). */
export type CommunityActiveSettings = {
  enabled: boolean;
  windows: ActiveWindow[];
  /** Current starting number; drifts a few steps at each change. */
  base: number;
  baseAt: number;
  /** The window the number is following right now (null = in a gap or off). */
  window: ActiveWindow | null;
  /** Members really connected at the last count. */
  real: number;
  /** What members see: base + real. */
  shown: number;
  updatedAt: number;
};

/** The four windows a fresh setup starts with: quiet night, busier through the evening. */
export const DEFAULT_ACTIVE_WINDOWS: ActiveWindow[] = [
  { start: "00:00", end: "05:59", min: 5, max: 15, everyMin: 10 },
  { start: "06:00", end: "11:59", min: 20, max: 45, everyMin: 5 },
  { start: "12:00", end: "16:59", min: 30, max: 60, everyMin: 3 },
  { start: "17:00", end: "23:59", min: 40, max: 80, everyMin: 2 },
];

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export function minuteOf(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}
export function manilaMinute(now = Date.now()): number {
  return Math.floor(((now + 8 * 3_600_000) % 86_400_000) / 60_000);
}
export function windowCovers(w: ActiveWindow, minute: number): boolean {
  const s = minuteOf(w.start), e = minuteOf(w.end);
  if (s < 0 || e < 0) return false;
  return s <= e ? minute >= s && minute <= e : minute >= s || minute <= e;
}
export function formatHHMM(hhmm: string): string {
  const m = minuteOf(hhmm);
  if (m < 0) return hhmm;
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}
/** Problems the admin should fix before saving, plus the minutes no window covers. */
export function activeWindowIssues(windows: ActiveWindow[]): { errors: string[]; gaps: string[] } {
  const errors: string[] = [];
  windows.forEach((w, i) => {
    const n = `Window ${i + 1}`;
    if (minuteOf(w.start) < 0 || minuteOf(w.end) < 0) errors.push(`${n}: choose a start and an end time.`);
    if (!Number.isFinite(w.min) || !Number.isFinite(w.max) || w.min < 0) errors.push(`${n}: enter a lowest and a highest number.`);
    else if (w.max < w.min) errors.push(`${n}: the highest number must not be lower than the lowest.`);
    if (!Number.isFinite(w.everyMin) || w.everyMin < 1 || w.everyMin > 1440) errors.push(`${n}: "change every" is 1 to 1440 minutes.`);
  });
  const valid = windows.filter((w) => minuteOf(w.start) >= 0 && minuteOf(w.end) >= 0);
  const gaps: string[] = [];
  let gapStart: number | null = null;
  let overlapAt: number | null = null;
  const fmt = (m: number) => formatHHMM(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  for (let m = 0; m <= 1440; m++) {
    const hits = m < 1440 ? valid.filter((w) => windowCovers(w, m)).length : 1;
    if (hits > 1 && overlapAt === null) overlapAt = m;
    if (hits === 0 && gapStart === null) gapStart = m;
    if (hits > 0 && gapStart !== null) { gaps.push(`${fmt(gapStart)} – ${fmt(m - 1)}`); gapStart = null; }
  }
  if (overlapAt !== null) errors.push(`Two windows overlap at ${fmt(overlapAt)}. Make each minute belong to one window.`);
  return { errors, gaps };
}

export function useCommunityActiveSettings(enabled: boolean): CommunityActiveSettings | null {
  const [v, setV] = useState<CommunityActiveSettings | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const { db } = getFirebase();
    if (!db) return;
    return onSnapshot(
      doc(db, "admin_private", "communityActive"),
      (s) => {
        const d = (s.exists() ? s.data() : {}) as Partial<CommunityActiveSettings> & { min?: number; max?: number };
        // An older one-range setting reads as one all-day window.
        const windows = Array.isArray(d.windows) && d.windows.length
          ? d.windows
          : typeof d.min === "number" && typeof d.max === "number"
            ? [{ start: "00:00", end: "23:59", min: d.min, max: d.max, everyMin: 15 }]
            : [];
        setV({ enabled: false, base: 0, baseAt: 0, window: null, real: 0, shown: 0, updatedAt: 0, ...d, windows });
      },
      () => setV(null),
    );
  }, [enabled]);
  return v;
}

export function setCommunityActive(input: { enabled: boolean; windows: ActiveWindow[] }) {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Firebase not initialized");
  return httpsCallable<typeof input, { ok: boolean; real: number; base: number; shown: number }>(functions, "adminSetCommunityActive")(input).then((r) => r.data);
}

export function refreshCommunityStats(): Promise<CommunityStats> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Firebase not initialized");
  return httpsCallable<unknown, CommunityStats>(functions, "refreshCommunityStats")({}).then((r) => r.data);
}

export function useInboxMeta(threadUid: string | null): InboxMeta | null {
  const { user } = useAuth();
  const [meta, setMeta] = useState<InboxMeta | null>(null);
  useEffect(() => {
    if (!user || !threadUid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/inboxMeta/${threadUid}`), (s) => {
      const v = s.val() as Omit<InboxMeta, "uid"> | null;
      setMeta(v && v.lastAt ? { ...v, uid: threadUid } : null);
    });
  }, [user, threadUid]);
  return meta;
}

/** Inbox staff only — every member thread, newest activity first. */
export function useInboxList(enabled: boolean): InboxMeta[] {
  const { user } = useAuth();
  const [list, setList] = useState<InboxMeta[]>([]);
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/inboxMeta"), (s) => {
      const val = (s.val() as Record<string, Omit<InboxMeta, "uid">> | null) ?? {};
      setList(
        Object.entries(val)
          .filter(([, v]) => !!v.lastAt)
          .map(([uid, v]) => ({ ...v, uid }))
          .sort((a, b) => b.lastAt - a.lastAt),
      );
    });
  }, [user, enabled]);
  return list;
}

/** Only the automatic welcome so far: the member hasn't written and the team hasn't either. */
export const isWelcomeOnly = (meta: InboxMeta): boolean => meta.newMember === true && meta.lastFrom === "admin";
/** The member wrote last and nobody on the team has opened it since. */
export const needsReply = (meta: InboxMeta): boolean => isInboxUnread(meta, "admin");
/** The welcome opened the thread, nobody has replied yet, and they joined within the last week. */
export const NEW_MEMBER_DAYS = 7;
export const isNewMember = (meta: InboxMeta, now = Date.now()): boolean => meta.newMember === true && (meta.joinedAt ?? meta.lastAt) > now - NEW_MEMBER_DAYS * 86_400_000;
/** Needs-reply first, then new members, then everything else — each newest first. */
export function sortInboxThreads<T extends InboxMeta>(list: T[], now = Date.now()): T[] {
  const rank = (t: InboxMeta) => (needsReply(t) ? 0 : isNewMember(t, now) ? 1 : 2);
  return list.slice().sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt);
}
/** Put a thread back in "Needs reply" (admin side). */
export function markInboxUnread(threadUid: string) {
  return set(ref(needRtdb(), `community/inboxMeta/${threadUid}/adminReadAt`), 0);
}
/** Live count of member threads waiting for a reply (admins and inbox moderators only). */
export function useInboxNeedsReply(enabled: boolean): number {
  const list = useInboxList(enabled);
  return useMemo(() => list.filter(needsReply).length, [list]);
}

export function isInboxUnread(meta: InboxMeta | null, who: "user" | "admin"): boolean {
  if (!meta) return false;
  const readAt = (who === "user" ? meta.userReadAt : meta.adminReadAt) ?? 0;
  const fromOther = who === "user" ? meta.lastFrom === "admin" : meta.lastFrom !== "admin";
  return fromOther && meta.lastAt > readAt;
}

// ===== Actions =====

function needRtdb() {
  const { rtdb } = getFirebase();
  if (!rtdb) throw new Error("Chat is unavailable in demo mode.");
  return rtdb;
}

function previewText(p: SendPayload): string {
  if (p.text?.trim()) return p.text.trim().slice(0, 120);
  if (p.album && p.album.length > 1) return `📷 ${p.album.length} photos`;
  return p.kind === "image" ? "📷 Photo" : p.kind === "video" ? "🎬 Video" : p.kind === "sticker" ? stickerPreview(p.sticker) : "";
}

/** The optional fields shared by room and inbox messages. */
function optionalFields(payload: SendPayload, maxText: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const text = payload.text?.trim();
  if (text) out.text = text.slice(0, maxText);
  if (payload.media) out.media = payload.media;
  // Admin multi-photo post (the rules refuse it from anyone else).
  if (payload.kind === "image" && payload.album && payload.album.length > 1) {
    out.album = payload.album.slice(0, MAX_ALBUM).map((m) => {
      const c: Record<string, unknown> = { url: m.url };
      if (m.thumb) c.thumb = m.thumb;
      if (m.original) c.original = m.original;
      if (m.w) c.w = m.w;
      if (m.h) c.h = m.h;
      return c;
    });
  }
  if (payload.kind === "sticker" && payload.sticker) out.sticker = payload.sticker;
  if (payload.replyTo) {
    const r: ReplyRef = { id: payload.replyTo.id.slice(0, 40), name: payload.replyTo.name.slice(0, 40) };
    if (payload.replyTo.text) r.text = payload.replyTo.text.slice(0, 120);
    out.replyTo = r;
  }
  return out;
}

/**
 * Post in the Community Room, or in an admin-created room (`roomId`). `at` is
 * only for admins in rooms with post dates switched on (the rules check that).
 */
export async function sendRoomMessage(sender: Sender, payload: SendPayload, roomId?: string | null, at?: number): Promise<void> {
  const rtdb = needRtdb();
  const base = roomMsgPath(roomId);
  const id = push(ref(rtdb, base)).key;
  if (!id) throw new Error("Couldn't create message");
  const msg: Record<string, unknown> = {
    uid: sender.uid,
    // The admin account posts as "Admin", never under its own profile name.
    name: (sender.isAdmin ? STAFF_NAME : sender.name).slice(0, 40),
    kind: payload.kind,
    at: at && sender.isAdmin ? at : serverTimestamp(),
    ...optionalFields(payload, MAX_TEXT),
  };
  // Moderators post as ordinary members — no badge, no marker in the message
  // itself — so nobody in the room can tell who is moderating. Only the admin
  // account is labelled. (Older moderator messages are shown unmarked too; see rowToItem.)
  if (sender.isAdmin) msg.admin = true;
  // Team Leaders post under their own name; the flag lets the room show the chip (rules check the grant)
  if (!sender.isAdmin && sender.isTL) msg.tl = true;
  // members carry their picture on the message; the team posts as "Admin" without one
  if (!sender.isAdmin && sender.photo && /^https:\/\/firebasestorage\.googleapis\.com\//.test(sender.photo)) msg.photo = sender.photo.slice(0, 1000);
  await update(ref(rtdb), {
    [`${base}/${id}`]: msg,
    [`community/lastPost/${sender.uid}`]: serverTimestamp(),
    ...(roomId ? {} : { [`community/typing/${sender.uid}`]: null }),
  });
}

/** Add, change, or clear (emoji = null) the caller's reaction on a room message. */
export function reactToRoomMessage(msgId: string, uid: string, emoji: string | null, roomId?: string | null) {
  const r = ref(needRtdb(), `${roomMsgPath(roomId)}/${msgId}/re/${uid}`);
  return emoji ? set(r, emoji) : remove(r);
}

export function reactToInboxMessage(threadUid: string, msgId: string, uid: string, emoji: string | null) {
  const r = ref(needRtdb(), `community/inbox/${threadUid}/${msgId}/re/${uid}`);
  return emoji ? set(r, emoji) : remove(r);
}

/**
 * Extra reactions the team adds to a room message (admin or moderators), stored
 * at `room/{id}/boost/{key}` as a plain count per quick-reaction emoji and
 * shown on top of real reactions. Members can't tell them apart — there is no
 * "who reacted" list — and setting a count back to 0 takes them away.
 */
export const BOOST_KEYS = ["heart", "haha", "wow", "fire", "money", "like"] as const;
export type BoostKey = (typeof BOOST_KEYS)[number];
export type Boost = Partial<Record<BoostKey, number>>;
export const BOOST_EMOJI: Record<BoostKey, string> = { heart: "❤️", haha: "😆", wow: "😮", fire: "🔥", money: "💰", like: "👍" };
export const MAX_BOOST = 10_000;

export function setRoomBoost(msgId: string, boost: Boost, roomId?: string | null) {
  const clean: Record<string, number> = {};
  for (const k of BOOST_KEYS) {
    const n = Math.floor(Number(boost[k] ?? 0));
    if (Number.isFinite(n) && n > 0) clean[k] = Math.min(MAX_BOOST, n);
  }
  const r = ref(needRtdb(), `${roomMsgPath(roomId)}/${msgId}/boost`);
  return Object.keys(clean).length ? set(r, clean) : remove(r);
}

/** Summarise reactions for display: emoji → count (real + team-added), plus the caller's own. */
export function summarizeReactions(reactions: Reactions | undefined, meUid: string, boost?: Boost): { list: { emoji: string; count: number }[]; mine: string | undefined; total: number } {
  const counts = new Map<string, number>();
  for (const e of Object.values(reactions ?? {})) counts.set(e, (counts.get(e) ?? 0) + 1);
  for (const k of BOOST_KEYS) {
    const n = Math.floor(Number(boost?.[k] ?? 0));
    if (n > 0) counts.set(BOOST_EMOJI[k], (counts.get(BOOST_EMOJI[k]) ?? 0) + n);
  }
  const list = [...counts.entries()].map(([emoji, count]) => ({ emoji, count })).sort((a, b) => b.count - a.count);
  return { list, mine: reactions?.[meUid], total: list.reduce((s, r) => s + r.count, 0) };
}

/** "Today 9:15 AM", "Yesterday 3:02 PM", "Sep 21, 10:00 AM" — the separator between gaps. */
export function formatChatStamp(at: number): string {
  const day = formatChatDay(at);
  const time = formatChatTime(at);
  return day === "Today" || day === "Yesterday" ? `${day} ${time}` : `${day}, ${time}`;
}

// ===== Typing indicators & presence =====

const TYPING_TTL = 5_000;

/** Path for who-is-typing: the room, or a private thread (who = uid or "admin"). */
function typingPath(scope: { room: true } | { thread: string }): string {
  return "room" in scope ? "community/typing" : `community/inboxTyping/${scope.thread}`;
}

/**
 * Write "I'm typing" at most every 2 s while the composer is active and clear
 * it on send/blur. Tiny writes (name + timestamp); readers drop stale entries.
 */
export function useTypingSignal(scope: { room: true } | { thread: string } | null, who: string, name: string) {
  const last = useRef(0);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    if (!scope) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    if (clearTimer.current) clearTimeout(clearTimer.current);
    last.current = 0;
    remove(ref(rtdb, `${typingPath(scope)}/${who}`)).catch(() => {});
  }, [scope, who]);
  const ping = useCallback(() => {
    if (!scope) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const now = Date.now();
    if (now - last.current > 2_000) {
      last.current = now;
      set(ref(rtdb, `${typingPath(scope)}/${who}`), { name: name.slice(0, 40), at: serverTimestamp() }).catch(() => {});
    }
    if (clearTimer.current) clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(stop, TYPING_TTL);
  }, [scope, who, name, stop]);
  useEffect(() => stop, [stop]);
  return { ping, stop };
}

/** Names of the other people typing right now (stale entries ignored). */
export function useTypingNames(scope: { room: true } | { thread: string } | null, exclude: string): string[] {
  const { user } = useAuth();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!user || !scope) { setNames([]); return; }
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    let tick: ReturnType<typeof setInterval> | null = null;
    let latest: Record<string, { name?: string; at?: number }> = {};
    const compute = () => {
      const cutoff = Date.now() - TYPING_TTL - 1_000;
      setNames(
        Object.entries(latest)
          .filter(([who, v]) => who !== exclude && typeof v?.at === "number" && v.at > cutoff)
          .map(([, v]) => v.name ?? "Someone")
          .slice(0, 3),
      );
    };
    const unsub = onValue(
      ref(rtdb, typingPath(scope)),
      (s) => { latest = (s.val() as typeof latest | null) ?? {}; compute(); },
      () => setNames([]),
    );
    tick = setInterval(compute, 2_000);
    return () => { unsub(); if (tick) clearInterval(tick); };
  }, [user, scope, exclude]);
  return names;
}

/**
 * Presence: `community/presence/{uid}/{connectionId} = timestamp`, removed by
 * the server when the socket drops. A 5-minute Cloud Function counts distinct
 * uids into `community/online` so clients never download the whole node.
 */
export function usePresence(enabled: boolean) {
  const { user } = useAuth();
  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const conn = Math.random().toString(36).slice(2, 10);
    const mine = ref(rtdb, `community/presence/${user.uid}/${conn}`);
    const unsub = onValue(ref(rtdb, ".info/connected"), (s) => {
      if (s.val() !== true) return;
      onDisconnect(mine).remove().then(() => set(mine, serverTimestamp())).catch(() => {});
    });
    return () => {
      unsub();
      remove(mine).catch(() => {});
    };
  }, [user, enabled]);
}

export function useOnlineCount(): number | null {
  const { user } = useAuth();
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/online"), (s) => setN(typeof s.val() === "number" ? s.val() : null), () => setN(null));
  }, [user]);
  return n;
}

export function deleteRoomMessage(id: string, roomId?: string | null) {
  return remove(ref(needRtdb(), `${roomMsgPath(roomId)}/${id}`));
}

export function setPinnedMessage(id: string | null, roomId?: string | null) {
  const r = ref(needRtdb(), roomPinnedPath(roomId));
  return id ? set(r, id) : remove(r);
}

export function muteUser(uid: string, name: string) {
  return set(ref(needRtdb(), `community/muted/${uid}`), { name: name.slice(0, 40), at: serverTimestamp() });
}

export function unmuteUser(uid: string) {
  return remove(ref(needRtdb(), `community/muted/${uid}`));
}

/** Admin pages: mute or unmute any account (they need not have chatted yet), noted in admin_audit. */
export async function adminSetMuted(member: { uid: string; name: string }, muted: boolean, by: string): Promise<void> {
  const name = (member.name || "Member").slice(0, 40);
  if (muted) await muteUser(member.uid, name);
  else await unmuteUser(member.uid);
  const { db } = getFirebase();
  if (!db) return;
  await addDoc(collection(db, "admin_audit"), {
    type: muted ? "chat_muted" : "chat_unmuted", uid: member.uid, userName: name, title: `${muted ? "Muted" : "Unmuted"} in community rooms: ${name}`, by, at: Date.now(),
  }).catch((e) => console.warn("mute audit failed:", e));
}

export async function sendInboxMessage(
  threadUid: string,
  sender: Sender,
  payload: SendPayload,
  threadOwner?: { name: string; email?: string },
): Promise<void> {
  const rtdb = needRtdb();
  const id = push(ref(rtdb, `community/inbox/${threadUid}`)).key;
  if (!id) throw new Error("Couldn't create message");
  const staff = sender.isAdmin || !!sender.isMod;
  const from = staff ? "admin" : sender.uid;
  const msg: Record<string, unknown> = {
    from,
    // The team — admin or a moderator with inbox access — always replies as "Admin".
    name: (sender.isAdmin || sender.isMod ? STAFF_NAME : sender.name).slice(0, 40),
    kind: payload.kind,
    at: serverTimestamp(),
    ...optionalFields(payload, 1000),
  };
  if (!staff && sender.photo && /^https:\/\/firebasestorage\.googleapis\.com\//.test(sender.photo)) msg.photo = sender.photo.slice(0, 1000);

  const metaBase = `community/inboxMeta/${threadUid}`;
  const upd: Record<string, unknown> = {
    [`community/inbox/${threadUid}/${id}`]: msg,
    [`community/inboxTyping/${threadUid}/${from}`]: null,
    [`${metaBase}/lastAt`]: serverTimestamp(),
    [`${metaBase}/lastText`]: previewText(payload),
    [`${metaBase}/lastFrom`]: from,
  };
  // The member owns the thread's display name; staff replies never overwrite it,
  // except to name a conversation the team starts (threadOwner is passed only then).
  if (staff && threadOwner) {
    upd[`${metaBase}/name`] = threadOwner.name.slice(0, 40);
    if (threadOwner.email) upd[`${metaBase}/email`] = threadOwner.email;
  }
  if (!staff) {
    upd[`${metaBase}/name`] = sender.name.slice(0, 40);
    if (threadOwner?.email) upd[`${metaBase}/email`] = threadOwner.email;
    upd[`${metaBase}/userReadAt`] = serverTimestamp();
  } else {
    upd[`${metaBase}/adminReadAt`] = serverTimestamp();
    upd[`${metaBase}/newMember`] = false; // greeted — no longer waiting as a new member
    upd[`${metaBase}/afterHours`] = null; // answered — drop the "after hours" mark
  }
  await update(ref(rtdb), upd);
}

export function deleteInboxMessage(threadUid: string, id: string) {
  return remove(ref(needRtdb(), `community/inbox/${threadUid}/${id}`));
}

export function markInboxRead(threadUid: string, who: "user" | "admin") {
  const { rtdb } = getFirebase();
  if (!rtdb) return Promise.resolve();
  return set(ref(rtdb, `community/inboxMeta/${threadUid}/${who}ReadAt`), serverTimestamp());
}

/** Mirrors the caller's Firestore isAdmin flag into RTDB so rules grant moderator powers. */
export function ensureCommunityAdmin(): Promise<boolean> {
  const { functions } = getFirebase();
  if (!functions) return Promise.resolve(false);
  return httpsCallable<unknown, { ok: boolean; isAdmin: boolean }>(functions, "ensureCommunityAdmin")({})
    .then((r) => r.data.isAdmin)
    .catch(() => false);
}

// ===== Media (compressed on-device before upload) =====

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>((res) => canvas.toBlob(res, type, quality));
}

async function decodeImage(file: File) {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      return { src: bmp as CanvasImageSource, w: bmp.width, h: bmp.height, cleanup: () => bmp.close() };
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("Couldn't read this image"));
    i.src = url;
  });
  return { src: img as CanvasImageSource, w: img.naturalWidth, h: img.naturalHeight, cleanup: () => URL.revokeObjectURL(url) };
}

async function encodeResized(
  src: CanvasImageSource,
  w: number,
  h: number,
  maxEdge: number,
  quality: number,
  preferPng: boolean,
) {
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(src, 0, 0, tw, th);
  let blob = await toBlob(canvas, "image/webp", quality);
  let ext = "webp";
  if (!blob || blob.type !== "image/webp") {
    // Safari can't encode WebP — fall back without losing transparency for PNGs.
    blob = preferPng ? await toBlob(canvas, "image/png", 1) : await toBlob(canvas, "image/jpeg", Math.min(1, quality + 0.05));
    ext = preferPng ? "png" : "jpg";
  }
  if (!blob) throw new Error("Couldn't process image");
  return { blob, w: tw, h: th, ext };
}

async function putBlob(storage: FirebaseStorage, path: string, blob: Blob, contentType: string) {
  const r = storageRef(storage, path);
  await uploadBytes(r, blob, { contentType });
  return getDownloadURL(r);
}

/**
 * Compress an image on-device (≈400 KB display + ≈30 KB thumbnail) and upload.
 * `keepOriginal` (admin) also stores the untouched file for "view full quality".
 */
export async function uploadChatImage(
  storage: FirebaseStorage,
  uid: string,
  file: File,
  opts: { keepOriginal: boolean; folder?: string; maxBytes?: number },
): Promise<ChatMedia> {
  const maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES;
  if (!IMAGE_TYPES.includes(file.type)) throw new Error("Only PNG, JPG, WebP, or GIF images are allowed");
  if (file.size > maxBytes) throw new Error(`Image too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)`);
  const base = `${opts.folder ?? `community/${uid}`}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // GIFs stay as-is so they keep animating (small cap since they aren't compressed).
  if (file.type === "image/gif") {
    if (file.size > MAX_GIF_BYTES) throw new Error(`GIFs must be under ${MAX_GIF_BYTES / 1024 / 1024} MB`);
    const url = await putBlob(storage, `${base}.gif`, file, "image/gif");
    return { url, thumb: url };
  }

  const img = await decodeImage(file);
  try {
    const preferPng = file.type === "image/png";
    const [display, thumb] = await Promise.all([
      encodeResized(img.src, img.w, img.h, 1600, 0.82, preferPng),
      encodeResized(img.src, img.w, img.h, 480, 0.72, preferPng),
    ]);
    const [url, thumbUrl] = await Promise.all([
      putBlob(storage, `${base}-d.${display.ext}`, display.blob, display.blob.type),
      putBlob(storage, `${base}-t.${thumb.ext}`, thumb.blob, thumb.blob.type),
    ]);
    const media: ChatMedia = { url, thumb: thumbUrl, w: display.w, h: display.h };
    if (opts.keepOriginal) {
      const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      media.original = await putBlob(storage, `${base}-o.${ext}`, file, file.type);
    }
    return media;
  } finally {
    img.cleanup();
  }
}

/** Short video (caps set by the admin; 15 MB / 30 s by default) with a generated poster frame. */
export async function uploadChatVideo(
  storage: FirebaseStorage,
  uid: string,
  file: File,
  opts: { folder?: string; maxBytes?: number; maxSeconds?: number } = {},
): Promise<ChatMedia> {
  const maxBytes = opts.maxBytes ?? MAX_VIDEO_BYTES;
  const maxSeconds = opts.maxSeconds ?? MAX_VIDEO_SECONDS;
  if (!VIDEO_TYPES.includes(file.type)) throw new Error("Only MP4, WebM, or MOV videos are allowed");
  if (file.size > maxBytes) throw new Error(`Video too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)`);

  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.preload = "metadata";
  v.muted = true;
  v.playsInline = true;
  v.src = url;
  try {
    await new Promise<void>((res, rej) => {
      v.onloadedmetadata = () => res();
      v.onerror = () => rej(new Error("Couldn't read this video"));
    });
    const duration = v.duration;
    if (!isFinite(duration) || duration > maxSeconds + 0.5) {
      throw new Error(maxSeconds >= 60 ? `Videos must be ${Math.round(maxSeconds / 60)} minute${maxSeconds >= 120 ? "s" : ""} or shorter` : `Videos must be ${maxSeconds} seconds or shorter`);
    }
    const w = v.videoWidth;
    const h = v.videoHeight;
    await new Promise<void>((res) => {
      v.onseeked = () => res();
      v.currentTime = Math.min(0.5, Math.max(0, duration / 2));
    });
    const poster = await encodeResized(v, w, h, 800, 0.8, false);
    const base = `${opts.folder ?? `community/${uid}`}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ext = file.type === "video/webm" ? "webm" : file.type === "video/quicktime" ? "mov" : "mp4";
    const [videoUrl, posterUrl] = await Promise.all([
      putBlob(storage, `${base}.${ext}`, file, file.type),
      putBlob(storage, `${base}-p.${poster.ext}`, poster.blob, poster.blob.type),
    ]);
    return { url: videoUrl, poster: posterUrl, w, h, duration: Math.round(duration) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ===== Helpers =====

const YT_RE = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;

// Mirrors the link check in database.rules.json — members can't post links in
// the public room; this gives them a friendly error before the rules reject it.
const LINK_RE = /(https?:\/\/|www\.|[a-z0-9-]+\.(com|net|org|io|me|ly|co|ph|app|xyz|link|site|online|shop|gl|to|tv|info|biz))/i;

export function containsLink(text: string | undefined): boolean {
  return !!text && LINK_RE.test(text);
}

export function youtubeId(text: string | undefined): string | null {
  if (!text) return null;
  const m = text.match(YT_RE);
  return m ? m[1] : null;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function formatChatTime(at: number): string {
  const d = new Date(at);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatChatDay(at: number): string {
  const d = new Date(at);
  const now = new Date();
  if (sameDay(d, now)) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export function formatRelative(at: number): string {
  const diff = Date.now() - at;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return `${Math.floor(diff / 86_400_000)}d`;
}

const ROOM_SEEN_KEY = "investure.roomSeenAt";
/** When this device last had the Community page open (fallback while the account stamp loads). */
export function readRoomSeenAt(): number {
  try { return Number(localStorage.getItem(ROOM_SEEN_KEY)) || 0; } catch { return 0; }
}
export function markRoomSeen(at = Date.now()) {
  try { localStorage.setItem(ROOM_SEEN_KEY, String(at)); } catch { /* private mode */ }
}

// ===== Unread counts (menu badges, tab title, app icon) =====

/**
 * The member read the Community Room up to this message time. Kept on the
 * account (`community/roomRead/{uid}`) so every device agrees, mirrored on
 * this device for a quick first paint.
 */
export function setRoomRead(uid: string, at: number) {
  markRoomSeen(at);
  const { rtdb } = getFirebase();
  if (!rtdb) return Promise.resolve();
  return set(ref(rtdb, `community/roomRead/${uid}`), at).catch(() => {});
}

export function useRoomReadAt(uid: string | null): number {
  const [at, setAt] = useState<number>(() => readRoomSeenAt());
  useEffect(() => {
    if (!uid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/roomRead/${uid}`), (s) => {
      const v = s.val();
      setAt(typeof v === "number" ? Math.max(v, readRoomSeenAt()) : readRoomSeenAt());
    }, () => {});
  }, [uid]);
  return at;
}

export const UNREAD_CAP = 99;

/**
 * How many Community Room messages from other people arrived after the
 * member last read the room. One bounded listener on the newest UNREAD_CAP
 * messages (the rules only allow a query that starts exactly at the join
 * date, so the "newer than my read stamp" part is counted on the device).
 */
export function useRoomUnread(enabled: boolean): number {
  const { user } = useAuth();
  const [joined, setJoined] = useState<number | null>(null);
  const readAt = useRoomReadAt(enabled && user ? user.uid : null);
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!user || !enabled) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `members/${user.uid}/joinedAt`), (s) => {
      const v = s.val();
      if (typeof v === "number") setJoined(v);
      else ensureCommunityMember();
    }, () => {});
  }, [user, enabled]);

  const live = !!user && enabled && joined !== null;
  useEffect(() => {
    if (!user || !enabled || joined === null) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const q = rtdbQuery(ref(rtdb, "community/room"), orderByChild("at"), startAt(joined), limitToLast(UNREAD_CAP));
    return onValue(q, (s) => {
      let n = 0;
      s.forEach((c) => {
        const m = c.val() as { uid?: string; at?: number } | null;
        if (m && m.uid !== user.uid && typeof m.at === "number" && m.at > readAt) n++;
      });
      setCount(n);
    }, () => setCount(0));
  }, [user, enabled, joined, readAt]);

  return live ? count : 0;
}

// ===== Admin-created rooms =====
//
// Extra chats beside the Community Room, each with its own audience, posting
// mode and history rule. Settings at `community/rooms/{id}` (admin-written,
// enforced by the rules), messages at `community/roomMsgs/{id}` in the same
// shape as the room, pinned post at `community/roomPinned/{id}`, and each
// member's read stamps at `community/roomsRead/{uid}/{id}`.

/** "members" = exclusive: everyone sees the name and a lock; only people the admin added get in. */
export type RoomAudience = "all" | "tl" | "mods" | "admins" | "members";
export type RoomPosting = "members" | "react" | "read";
export type RoomHistory = "join" | "all";
export type RoomConfig = {
  id: string;
  name: string;
  blurb: string;
  audience: RoomAudience;
  posting: RoomPosting;
  /** Members may post pictures and video (admins and moderators always may). */
  media: boolean;
  history: RoomHistory;
  /** Admins may set or change a post's date. */
  dateEdit: boolean;
  hidden: boolean;
  order: number;
  createdAt?: number;
  createdBy?: string;
};
export const ROOM_AUDIENCE_LABEL: Record<RoomAudience, string> = { all: "Everyone", tl: "Team Leaders", mods: "Moderators", admins: "Admins", members: "Selected members" };
export const ROOM_POSTING_LABEL: Record<RoomPosting, string> = { members: "Members post", react: "React only", read: "Read only" };
export const ROOM_HISTORY_LABEL: Record<RoomHistory, string> = { join: "From join date", all: "Everything" };

function toRoom(id: string, raw: unknown): RoomConfig {
  const r = (raw ?? {}) as Partial<RoomConfig>;
  return {
    id,
    name: String(r.name ?? "Room"),
    blurb: String(r.blurb ?? ""),
    audience: (["all", "tl", "mods", "admins", "members"] as const).includes(r.audience as RoomAudience) ? (r.audience as RoomAudience) : "all",
    posting: (["members", "react", "read"] as const).includes(r.posting as RoomPosting) ? (r.posting as RoomPosting) : "members",
    media: r.media === true,
    history: r.history === "all" ? "all" : "join",
    dateEdit: r.dateEdit === true,
    hidden: r.hidden === true,
    order: typeof r.order === "number" ? r.order : 0,
    createdAt: r.createdAt,
    createdBy: r.createdBy,
  };
}

/** Every room (hidden ones included; callers filter with visibleRooms). */
export function useRooms(): RoomConfig[] {
  const { user } = useAuth();
  const [rooms, setRooms] = useState<RoomConfig[]>([]);
  useEffect(() => {
    if (!user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, "community/rooms"), (s) => {
      const v = (s.val() as Record<string, unknown> | null) ?? {};
      setRooms(Object.entries(v).map(([id, raw]) => toRoom(id, raw)).sort((a, b) => a.order - b.order || (a.createdAt ?? 0) - (b.createdAt ?? 0)));
    }, () => setRooms([]));
  }, [user]);
  return rooms;
}

/** `memberOf`: exclusive rooms this person was added to (room id → when). */
export type RoomViewer = { isAdmin: boolean; isMod: boolean; isTL: boolean; memberOf?: Record<string, number> };
/** May open the room: admins are inside every room; otherwise the room's audience decides. Hidden rooms are admin-only. */
export function canSeeRoom(r: RoomConfig, v: RoomViewer): boolean {
  if (v.isAdmin) return true;
  if (r.hidden) return false;
  return r.audience === "all" || (r.audience === "tl" && v.isTL) || (r.audience === "mods" && v.isMod) || (r.audience === "members" && !!v.memberOf?.[r.id]);
}
/** Rooms this person can open (what badges and unread counts use). */
export function visibleRooms(rooms: RoomConfig[], v: RoomViewer): RoomConfig[] {
  return rooms.filter((r) => !r.hidden && canSeeRoom(r, v));
}
/** Rooms in the Chats list: the ones they can open, plus exclusive rooms shown locked. */
export function listedRooms(rooms: RoomConfig[], v: RoomViewer): RoomConfig[] {
  return rooms.filter((r) => !r.hidden && (canSeeRoom(r, v) || r.audience === "members"));
}

/**
 * Exclusive rooms this person was added to: room id → when they were added.
 * Each member may read only their own entry, so this listens per exclusive room.
 */
export function useMyRoomMemberships(rooms: RoomConfig[]): Record<string, number> {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const [map, setMap] = useState<Record<string, number>>({});
  const ids = rooms.filter((r) => r.audience === "members").map((r) => r.id).join(",");
  useEffect(() => {
    if (!uid || !ids) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const unsubs = ids.split(",").map((id) =>
      onValue(ref(rtdb, `community/roomMembers/${id}/${uid}`), (s) => {
        const at = (s.val() as { at?: number } | null)?.at;
        setMap((prev) => {
          if (typeof at === "number") return prev[id] === at ? prev : { ...prev, [id]: at };
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, () => {}),
    );
    return () => { for (const u of unsubs) u(); };
  }, [uid, ids]);
  return map;
}

export type RoomMember = { uid: string; name: string; at: number };
/** Admin: who is in an exclusive room. */
export function useRoomMembers(roomId: string | null): RoomMember[] {
  // kept with the room it belongs to, so switching rooms never shows the last room's people
  const [state, setState] = useState<{ roomId: string; list: RoomMember[] } | null>(null);
  useEffect(() => {
    if (!roomId) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/roomMembers/${roomId}`), (s) => {
      const v = (s.val() as Record<string, { name?: string; at?: number }> | null) ?? {};
      setState({ roomId, list: Object.entries(v).map(([uid, x]) => ({ uid, name: String(x?.name ?? "Member"), at: Number(x?.at ?? 0) })).sort((a, b) => a.name.localeCompare(b.name)) });
    }, () => setState({ roomId, list: [] }));
  }, [roomId]);
  return useMemo(() => (roomId && state?.roomId === roomId ? state.list : []), [roomId, state]);
}

/**
 * Admin: add people to / take people off an exclusive room. People added get a
 * bell notice (which also goes out as a push); taking someone off is silent.
 */
export async function setRoomMembers(room: { id: string; name: string }, add: { uid: string; name: string }[], remove: string[], adminUid: string) {
  const rtdb = needRtdb();
  const upd: Record<string, unknown> = {};
  const now = Date.now();
  for (const m of add) upd[`community/roomMembers/${room.id}/${m.uid}`] = { at: now, name: m.name.slice(0, 40), by: adminUid };
  for (const uid of remove) upd[`community/roomMembers/${room.id}/${uid}`] = null;
  if (Object.keys(upd).length) await update(ref(rtdb), upd);
  const { db } = getFirebase();
  if (db && add.length) {
    for (let i = 0; i < add.length; i += 400) {
      const batch = writeBatch(db);
      for (const m of add.slice(i, i + 400)) {
        batch.set(doc(collection(db, "users", m.uid, "notifications")), {
          type: "room", title: `You've been added to ${room.name}`, body: "Open Community to see the room.", href: `/community#room:${room.id}`, at: now, read: false,
        });
      }
      await batch.commit();
    }
  }
}

/** Admin: create (no id) or update a room's settings. */
export async function saveRoom(cfg: Omit<RoomConfig, "id" | "createdAt" | "createdBy"> & { id?: string }, adminUid: string): Promise<string> {
  const rtdb = needRtdb();
  const id = cfg.id ?? push(ref(rtdb, "community/rooms")).key;
  if (!id) throw new Error("Could not create the room");
  const body: Record<string, unknown> = {
    name: cfg.name.trim().slice(0, 40), blurb: cfg.blurb.trim().slice(0, 80), audience: cfg.audience, posting: cfg.posting,
    media: cfg.media, history: cfg.history, dateEdit: cfg.dateEdit, hidden: cfg.hidden, order: cfg.order,
  };
  if (cfg.id) await update(ref(rtdb, `community/rooms/${id}`), body);
  else await set(ref(rtdb, `community/rooms/${id}`), { ...body, createdAt: Date.now(), createdBy: adminUid });
  return id;
}
export function setRoomHidden(id: string, hidden: boolean) {
  return update(ref(needRtdb(), `community/rooms/${id}`), { hidden });
}
/** Admin: the room, its messages and its pinned post are gone for good (media files stay in Storage). */
export function deleteRoom(id: string) {
  return update(ref(needRtdb()), { [`community/rooms/${id}`]: null, [`community/roomMsgs/${id}`]: null, [`community/roomPinned/${id}`]: null, [`community/roomMembers/${id}`]: null });
}

/**
 * The messages of an admin-created room, paged like the Community Room.
 * `addedAt`: exclusive rooms start "from join date" at the day the person was added.
 */
export function useRoomFeed(roomId: string | null, history: RoomHistory, staff: boolean, addedAt?: number): PagedMessages {
  const { user } = useAuth();
  const [joined, setJoined] = useState<number | null>(null);
  const fromAdded = !staff && history === "join" && typeof addedAt === "number";
  const needJoin = !!user && !!roomId && !staff && history === "join" && !fromAdded;
  useEffect(() => {
    if (!needJoin || !user) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `members/${user.uid}/joinedAt`), (s) => {
      const v = s.val();
      if (typeof v === "number") setJoined(v);
      else ensureCommunityMember();
    }, () => {});
  }, [needJoin, user]);
  const back = useHistoryBackMs(fromAdded || needJoin);
  const base = fromAdded ? addedAt : needJoin ? joined ?? undefined : null;
  const since = !user || !roomId ? undefined : base === null ? null : base === undefined || back === undefined ? undefined : base - back;
  return usePagedMessages(roomId ? roomMsgPath(roomId) : null, since, roomToItem);
}

/** Admin: move a post to another date (rooms with post dates on). */
export function setMessageDate(roomId: string, msgId: string, at: number) {
  return update(ref(needRtdb(), `${roomMsgPath(roomId)}/${msgId}`), { at });
}

export function setRoomsRead(uid: string, roomId: string, at: number) {
  const { rtdb } = getFirebase();
  if (!rtdb) return Promise.resolve();
  return set(ref(rtdb, `community/roomsRead/${uid}/${roomId}`), at).catch(() => {});
}
export function useRoomsReadAt(uid: string | null): Record<string, number> {
  const [map, setMap] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!uid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `community/roomsRead/${uid}`), (s) => setMap((s.val() as Record<string, number> | null) ?? {}), () => {});
  }, [uid]);
  return map;
}

/**
 * Unread counts for the admin-created rooms a member can see: messages from
 * other people newer than the member's read stamp (and their join date, so a
 * full-history room does not greet a new member with 99+). One bounded
 * listener per room.
 */
export function useRoomsUnread(rooms: RoomConfig[], enabled: boolean, memberOf: Record<string, number> = {}): { total: number; byRoom: Record<string, number> } {
  const { user } = useAuth();
  const uid = enabled && user ? user.uid : null;
  const readMap = useRoomsReadAt(uid);
  const [joined, setJoined] = useState<number | null>(null);
  const [byRoom, setByRoom] = useState<Record<string, number>>({});
  const key = rooms.map((r) => `${r.id}:${r.history}:${r.audience === "members" ? memberOf[r.id] ?? 0 : ""}`).join(",");
  const readKey = rooms.map((r) => readMap[r.id] ?? 0).join(",");

  useEffect(() => {
    if (!uid) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `members/${uid}/joinedAt`), (s) => { const v = s.val(); if (typeof v === "number") setJoined(v); }, () => {});
  }, [uid]);

  useEffect(() => {
    if (!uid || joined === null || rooms.length === 0) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    const unsubs = rooms.map((r) => {
      // exclusive rooms count from the day the person was added
      const base = r.audience === "members" && memberOf[r.id] ? memberOf[r.id] : joined;
      const readAt = Math.max(readMap[r.id] ?? 0, base);
      // "join" rooms only allow a query starting exactly at the join (or added) date; "all" rooms allow any start
      const start = r.history === "all" ? readAt + 1 : base;
      const q = rtdbQuery(ref(rtdb, roomMsgPath(r.id)), orderByChild("at"), startAt(start), limitToLast(UNREAD_CAP));
      return onValue(q, (s) => {
        let n = 0;
        s.forEach((c) => {
          const m = c.val() as { uid?: string; at?: number } | null;
          if (m && m.uid !== uid && typeof m.at === "number" && m.at > readAt) n++;
        });
        setByRoom((prev) => (prev[r.id] === n ? prev : { ...prev, [r.id]: n }));
      }, () => setByRoom((prev) => (prev[r.id] ? { ...prev, [r.id]: 0 } : prev)));
    });
    return () => { for (const u of unsubs) u(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, joined, key, readKey]);

  const ids = new Set(rooms.map((r) => r.id));
  let total = 0;
  for (const [id, n] of Object.entries(byRoom)) if (ids.has(id)) total += n;
  return { total: uid ? total : 0, byRoom };
}

// ===== Chat lock (members with no plan read and react, but can't post) =====

type PlanFlags = { ever: boolean; active: boolean };

/**
 * Whether this person's posting is locked by the admin's chat lock. Reads the
 * server-written `members/{uid}/plan` record (what the rules check) and asks
 * the server to refresh it once per visit when it says "locked", so a member
 * whose plan was just approved can chat straight away.
 */
export function useChatLock(perms: CommunityConfig, staff: boolean): { locked: boolean; reactions: boolean } {
  const { user } = useAuth();
  const [plan, setPlan] = useState<PlanFlags | null | undefined>(undefined);
  const uid = user?.uid ?? null;
  const lockOn = perms.chatLock?.on === true;
  const activeMode = perms.chatLock?.mode === "active";
  useEffect(() => {
    if (!uid || !lockOn || staff) return;
    const { rtdb } = getFirebase();
    if (!rtdb) return;
    return onValue(ref(rtdb, `members/${uid}/plan`), (s) => setPlan((s.val() as PlanFlags | null) ?? null), () => setPlan(null));
  }, [uid, lockOn, staff]);
  const canChat = !lockOn || staff || plan?.active === true || (!activeMode && plan?.ever === true);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!uid || !lockOn || staff || plan === undefined || asked.current === uid) return;
    if (canChat && !activeMode) return;
    asked.current = uid;
    const { functions } = getFirebase();
    if (functions) httpsCallable(functions, "refreshChatAccess")({}).catch(() => {});
  }, [uid, lockOn, staff, plan, canChat, activeMode]);
  return { locked: lockOn && !staff && plan !== undefined && !canChat, reactions: perms.chatLock?.reactions !== false };
}

export type ChatLockTl = { uid: string; name: string; photo: string | null; own: boolean };
/** Team Leaders the chat-lock pop-up may offer (server decides: admin's picks + own Team Leader). */
export async function chatLockOptions(): Promise<ChatLockTl[]> {
  const { functions } = getFirebase();
  if (!functions) return [];
  const r = await httpsCallable<unknown, { tls: ChatLockTl[] }>(functions, "chatLockOptions")({});
  return r.data.tls;
}
/** Opens (or reuses) a private chat with one of those Team Leaders. */
export async function startTlChat(tlUid: string): Promise<void> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  await httpsCallable(functions, "startTlChat")({ tlUid });
}
export type ChatLockStats = { total: number; ever: number; active: number; canChat: number; locked: number; updated: number; mode: string };
/** Admin: refresh everyone's plan record and count who can chat. */
export async function adminChatLockStats(): Promise<ChatLockStats> {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected");
  const r = await httpsCallable<unknown, ChatLockStats>(functions, "adminChatLockStats", { timeout: 120_000 })({});
  return r.data;
}
