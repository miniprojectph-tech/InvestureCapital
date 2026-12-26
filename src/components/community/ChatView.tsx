"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Image as ImageIcon,
  Video as VideoIcon,
  Camera,
  Send,
  Loader2,
  X,
  Pin,
  CalendarClock,
  Trash2,
  Heart,
  VolumeX,
  Volume2,
  MoreHorizontal,
  Play,
  ShieldCheck,
  ExternalLink,
  Smile,
  Reply,
  Copy,
  ThumbsUp,
  Plus,
  ChevronLeft,
  ChevronRight,
  ArrowDown,
} from "lucide-react";
import { Avatar as SharedAvatar } from "@/components/Avatar";
import { cn } from "@/lib/utils";
import { getFirebase } from "@/lib/firebase";
import { describeStorageError } from "@/lib/storage";
import {
  type ChatItem,
  type ChatMedia,
  type ReplyRef,
  type SendPayload,
  MAX_TEXT,
  MAX_ALBUM,
  uploadChatImage,
  uploadChatVideo,
  youtubeId,
  containsLink,
  formatChatTime,
  formatChatStamp,
  summarizeReactions,
  BOOST_KEYS,
  BOOST_EMOJI,
  MAX_BOOST,
  type Boost,
  canPinMessage,
  pinEndsAt,
} from "@/lib/community";
import { findSticker, stickerSrc, stickerPreview, paskoGiftOf, QUICK_REACTIONS } from "@/lib/stickers";
import { PaskoGiftMessage } from "./PaskoGift";
import { AnimatedSticker, hasStickerFx } from "./StickerFx";
import { StickerTray, FullEmojiPicker, rememberSticker } from "./StickerTray";
import { friendlyError } from "@/lib/errors";

type Props = {
  messages: ChatItem[];
  loading: boolean;
  meUid: string;
  uploaderUid: string;
  emptyText: string;
  pinned?: ChatItem | null;
  canSend: boolean;
  sendDisabledReason?: string;
  allowVideo?: boolean;
  /** Pictures (gallery + camera). Default on. */
  allowImage?: boolean;
  /** Admins: pick several pictures at once and send them as one post (rules enforce it too). */
  allowAlbum?: boolean;
  /** Storage folder for this chat's uploads (defaults to community/{uploaderUid}). */
  uploadFolder?: string;
  /** Admin-set caps for this chat. */
  maxImageBytes?: number;
  maxVideoBytes?: number;
  maxVideoSeconds?: number;
  keepOriginal?: boolean;
  /** Reject messages containing links before they reach the (also enforcing) rules. */
  blockLinks?: boolean;
  maxText?: number;
  /** Scroll-back: older history exists / is being fetched / fetch the next page. */
  hasMore?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  /** Shown at the very top once everything available is loaded. */
  historyStartLabel?: string;
  /** Messenger-style conversation header rendered inside the card. */
  header?: ReactNode;
  /** Who is typing (other people), already filtered and capped. */
  typingNames?: string[];
  /** Called on every keystroke (throttled by the caller's hook). */
  onTyping?: () => void;
  onTypingStop?: () => void;
  onSend: (payload: SendPayload) => Promise<void>;
  /** Add / change / clear (null) the viewer's reaction. */
  onReact?: (item: ChatItem, emoji: string | null) => Promise<void>;
  /** The uid reactions are stored under — defaults to meUid (staff inboxes pass their real uid). */
  reactorUid?: string;
  onDelete?: (item: ChatItem) => Promise<void>;
  onPin?: (item: ChatItem) => Promise<void>;
  onMute?: (item: ChatItem) => Promise<void>;
  /** Moderators: lift a mute. Offered instead of "Mute" for senders in `mutedUids`. */
  onUnmute?: (item: ChatItem) => Promise<void>;
  /** Moderators: who is muted right now. */
  mutedUids?: ReadonlySet<string>;
  /** Moderators (room only): set the team-added reaction counts on a message. */
  onBoost?: (item: ChatItem, boost: Boost) => Promise<void>;
  /** Admins (rooms with post dates on): move a post to another date. */
  onChangeDate?: (item: ChatItem) => Promise<void>;
  /** Senders whose "Team Leader" chip is on (room only). */
  tlBadges?: ReadonlySet<string>;
  className?: string;
  /** Seasonal look (Christmas): wallpaper for wide and tall screens, and the colour of your own bubbles. */
  skin?: { wall: string; wallM: string; mine: string } | null;
  /** Drawn over the chat (Christmas snow and Santa's gifts). */
  overlay?: React.ReactNode;
  /** Bump this number to scroll to the pinned message (e.g. from a pin card outside the chat). */
  jumpToPinned?: number;
  /** Chat lock: the composer looks normal, but typing, attaching, stickers and reply open this instead. */
  onLockedTry?: () => void;
};

/** "Jan 8" in Manila time, for when a pin ends. */
function pinDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "Asia/Manila" });
}

/** How many older pages a jump to the pinned message may load before showing it in a pop-up instead. */
const MAX_JUMP_PAGES = 20;

type Pending = { file: File; kind: "image" | "video"; preview: string };
type AlbumPick = { id: string; file: File; preview: string };
type Lightbox = { list: ChatMedia[]; i: number };
type Sheet = { item: ChatItem; picker: boolean };

const URL_RE = /(https?:\/\/[^\s]+)/g;
/** Consecutive messages from one sender inside this window share a bubble group. */
const GROUP_MS = 5 * 60_000;
/** A quiet spell longer than this gets a "Today 9:15 AM" separator. */
const GAP_MS = 20 * 60_000;

/** "Today" / "Yesterday" / "Dec 20" / "Dec 20, 2025" (Manila). */
function pillDate(ms: number): string {
  const day = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
  const now = Date.now();
  if (day(ms) === day(now)) return "Today";
  if (day(ms) === day(now - 86_400_000)) return "Yesterday";
  const sameYear = day(ms).slice(0, 4) === day(now).slice(0, 4);
  return new Date(ms).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}
const LONG_PRESS_MS = 420;




function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((p, i) =>
        URL_RE.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="underline decoration-current/50 break-all hover:opacity-80" onClick={(e) => e.stopPropagation()}>
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function Avatar({ item, size = 30 }: { item: ChatItem; size?: number }) {
  if (item.admin) {
    return (
      <div className="rounded-full bg-[#F5C66B]/20 border border-[#F5C66B]/40 flex items-center justify-center shrink-0" style={{ width: size, height: size }} aria-hidden="true">
        <ShieldCheck className="w-3.5 h-3.5 text-[#F5C66B]" />
      </div>
    );
  }
  return <SharedAvatar src={item.photo} name={item.name} id={item.senderId} size={size} />;
}

function snippetOf(m: ChatItem): string {
  if (m.text) return m.text;
  if (m.kind === "image") return m.album ? `📷 ${m.album.length} photos` : "📷 Photo";
  if (m.kind === "video") return "🎬 Video";
  if (m.kind === "sticker") return stickerPreview(m.sticker);
  return "";
}

export function ChatView({
  messages,
  loading,
  meUid,
  uploaderUid,
  emptyText,
  pinned,
  canSend,
  sendDisabledReason,
  allowVideo = false,
  allowImage = true,
  allowAlbum = false,
  uploadFolder,
  maxImageBytes,
  maxVideoBytes,
  maxVideoSeconds,
  keepOriginal = false,
  blockLinks = false,
  maxText = MAX_TEXT,
  hasMore = false,
  loadingOlder = false,
  onLoadOlder,
  historyStartLabel = "Beginning of the conversation",
  header,
  typingNames = [],
  onTyping,
  onTypingStop,
  onSend,
  onReact,
  reactorUid,
  onDelete,
  onPin,
  onMute,
  onUnmute,
  mutedUids,
  onBoost,
  onChangeDate,
  tlBadges,
  className,
  skin,
  overlay,
  jumpToPinned,
  onLockedTry,
}: Props) {
  const reactor = reactorUid ?? meUid;
  // Moderator "Add reactions" panel: the message being boosted and the six counts being typed.
  const [boosting, setBoosting] = useState<{ item: ChatItem; counts: Record<string, string>; busy: boolean; error: string | null } | null>(null);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<Lightbox | null>(null);
  // Admin multi-photo post being put together, and "Uploading 2 of 6" while it sends.
  const [album, setAlbum] = useState<AlbumPick[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const swipeX = useRef<number | null>(null);
  const [playing, setPlaying] = useState<Set<string>>(new Set());
  const [tray, setTray] = useState(false);
  const [replyTo, setReplyTo] = useState<ReplyRef | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [hoverMenu, setHoverMenu] = useState<string | null>(null);
  const [hoverPicker, setHoverPicker] = useState<string | null>(null);
  const [shownTime, setShownTime] = useState<string | null>(null);

  // Jump to the pinned message: the id being looked for (older pages load until it's on screen),
  // the message briefly highlighted once found, and the pop-up used when it can't be reached.
  const [seeking, setSeeking] = useState<string | null>(null);
  const seekPages = useRef(0);
  const [flash, setFlash] = useState<string | null>(null);
  const [pinPeek, setPinPeek] = useState(false);

  // "Back to latest": shown when the reader is about a screen or more above the newest
  // message; counts messages from others that arrived meanwhile.
  const [away, setAway] = useState(false);
  /** Floating date while scrolling (shows how far back you are; fades out). */
  const [datePill, setDatePill] = useState<{ text: string; on: boolean } | null>(null);
  const pillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pillFrame = useRef<number | null>(null);
  const [unseen, setUnseen] = useState(0);
  const newestRef = useRef<{ at: number; id: string } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const heightBeforeLoad = useRef<number | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const imgInput = useRef<HTMLInputElement>(null);
  const camInput = useRef<HTMLInputElement>(null);
  const vidInput = useRef<HTMLInputElement>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);

  // Keep the view pinned to the newest message unless the reader scrolled up.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, loading, typingNames.length, tray, replyTo]);

  // Count new messages from others that land while the reader is scrolled up.
  useEffect(() => {
    const newest = messages[messages.length - 1];
    const prev = newestRef.current;
    newestRef.current = newest ? { at: newest.at, id: newest.id } : null;
    if (!prev || !newest || atBottomRef.current) return;
    const fresh = messages.filter((m) => (m.at > prev.at || (m.at === prev.at && m.id > prev.id)) && m.senderId !== meUid).length;
    if (fresh) setUnseen((u) => u + fresh);
  }, [messages, meUid]);

  useEffect(() => {
    if (!pending) return;
    return () => URL.revokeObjectURL(pending.preview);
  }, [pending]);

  // Full-screen photos: arrow keys step through a multi-photo post, Escape closes.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
      else if (e.key === "ArrowRight") setLightbox((l) => l && { ...l, i: (l.i + 1) % l.list.length });
      else if (e.key === "ArrowLeft") setLightbox((l) => l && { ...l, i: (l.i - 1 + l.list.length) % l.list.length });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightbox]);

  useEffect(() => {
    if (!hoverMenu && !hoverPicker) return;
    const close = () => { setHoverMenu(null); setHoverPicker(null); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [hoverMenu, hoverPicker]);

  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setSheet(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheet]);

  function requestOlder() {
    const el = listRef.current;
    if (!el || !onLoadOlder || !hasMore || loadingOlder) return;
    heightBeforeLoad.current = el.scrollHeight;
    onLoadOlder();
  }

  function onScroll() {
    const el = listRef.current;
    if (!el) return;
    syncAway(el);
    // Load the next batch well before the top, so scrolling up never seems to end.
    if (el.scrollTop < Math.max(1200, el.clientHeight * 2)) requestOlder();
    showDatePill(el);
  }

  function showDatePill(el: HTMLElement) {
    if (pillFrame.current !== null) return;
    pillFrame.current = requestAnimationFrame(() => {
      pillFrame.current = null;
      const top = el.getBoundingClientRect().top + 12;
      let found: HTMLElement | null = null;
      for (const n of el.querySelectorAll<HTMLElement>("[data-mid]")) {
        if (n.getBoundingClientRect().bottom > top) { found = n; break; }
      }
      const item = found ? messages.find((x) => x.id === found!.dataset.mid) : undefined;
      if (!item) return;
      setDatePill({ text: pillDate(item.at), on: true });
      if (pillTimer.current) clearTimeout(pillTimer.current);
      pillTimer.current = setTimeout(() => setDatePill((p) => (p ? { ...p, on: false } : p)), 1100);
    });
  }

  /** Where the reader is: at the bottom (auto-follow new messages) and/or far enough up for "back to latest". */
  function syncAway(el: HTMLElement) {
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottomRef.current = dist < 80;
    const far = dist > el.clientHeight * 0.9;
    setAway(far);
    if (!far) setUnseen(0);
  }

  function backToLatest() {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    setAway(false);
    setUnseen(0);
  }

  function jumpToPinnedMessage() {
    if (!pinned) return;
    seekPages.current = 0;
    atBottomRef.current = false;
    setSeeking(pinned.id);
  }

  // Outside pin cards (desktop side panel) ask for a jump by bumping `jumpToPinned`.
  const lastJump = useRef(jumpToPinned);
  useEffect(() => {
    if (jumpToPinned === undefined || jumpToPinned === lastJump.current) return;
    lastJump.current = jumpToPinned;
    jumpToPinnedMessage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToPinned]);

  // The found message glows for a moment.
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(t);
  }, [flash]);

  // Look for the pinned message on screen; load older pages until it's there.
  useEffect(() => {
    if (!seeking || loadingOlder) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(seeking)}"]`);
    if (el) {
      el.scrollIntoView({ block: "center" });
      if (listRef.current) syncAway(listRef.current);
      setSeeking(null);
      setFlash(seeking);
      return;
    }
    if (hasMore && onLoadOlder && seekPages.current < MAX_JUMP_PAGES) {
      seekPages.current += 1;
      requestOlder();
      return;
    }
    // Not reachable in this person's history: show it in a pop-up instead.
    setSeeking(null);
    setPinPeek(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeking, messages, loadingOlder, hasMore]);

  // After older messages are prepended, keep the reader on the message they
  // were looking at instead of jumping to the new top.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || loadingOlder || heightBeforeLoad.current === null) return;
    el.scrollTop += el.scrollHeight - heightBeforeLoad.current;
    heightBeforeLoad.current = null;
    // Still near the top (short posts, fast scrolling): fetch the next batch straight away.
    if (el.scrollTop < Math.max(1200, el.clientHeight * 2)) requestAnimationFrame(() => requestOlder());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingOlder, messages]);

  function pickFile(kind: "image" | "video", file: File | undefined) {
    if (!file) return;
    setError(null);
    // Say so before the upload even starts (the server refuses it too).
    const cap = kind === "image" ? maxImageBytes : maxVideoBytes;
    if (cap && file.size > cap) {
      setError(`${kind === "image" ? "Image" : "Video"} too large — the limit here is ${Math.round(cap / 1024 / 1024)} MB.`);
      return;
    }
    setPending({ file, kind, preview: URL.createObjectURL(file) });
  }

  /** Gallery picks. Admins may pick several: two or more become one multi-photo post. */
  function pickImages(files: FileList | null) {
    const list = files ? Array.from(files) : [];
    if (!list.length) return;
    if (!allowAlbum || (list.length === 1 && album.length === 0)) return pickFile("image", list[0]);
    setError(null);
    const tooBig = maxImageBytes ? list.filter((f) => f.size > maxImageBytes) : [];
    const ok = list.filter((f) => !tooBig.includes(f));
    // a single picture already waiting joins the post as its first photo
    const carried: AlbumPick[] = pending?.kind === "image" ? [{ id: `p${Date.now()}`, file: pending.file, preview: URL.createObjectURL(pending.file) }] : [];
    if (pending) setPending(null);
    const room = MAX_ALBUM - album.length - carried.length;
    const added = ok.slice(0, Math.max(0, room)).map((file, i) => ({ id: `${Date.now()}-${i}-${file.name}`, file, preview: URL.createObjectURL(file) }));
    setAlbum((a) => [...a, ...carried, ...added]);
    const notes = [
      tooBig.length ? `${tooBig.length} too large (limit ${Math.round((maxImageBytes ?? 0) / 1024 / 1024)} MB)` : "",
      ok.length > room ? `only ${MAX_ALBUM} photos fit in one post` : "",
    ].filter(Boolean);
    if (notes.length) setError(`Some photos were left out: ${notes.join(", ")}.`);
  }

  function removeFromAlbum(id: string) {
    setAlbum((a) => {
      const gone = a.find((x) => x.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return a.filter((x) => x.id !== id);
    });
  }

  function moveInAlbum(id: string, by: number) {
    setAlbum((a) => {
      const i = a.findIndex((x) => x.id === id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= a.length) return a;
      const next = [...a];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  function clearAlbum() {
    setAlbum((a) => { a.forEach((x) => URL.revokeObjectURL(x.preview)); return []; });
  }

  function autoGrow() {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  }

  async function send(payload: SendPayload) {
    setSending(true);
    setError(null);
    try {
      await onSend(replyTo ? { ...payload, replyTo } : payload);
      setReplyTo(null);
      atBottomRef.current = true;
      onTypingStop?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/permission|PERMISSION_DENIED/i.test(msg) ? "Message blocked — you may be muted or sending too fast." : describeStorageError(e));
      throw e;
    } finally {
      setSending(false);
    }
  }

  async function submit() {
    const body = text.trim();
    if (sending || (!body && !pending && album.length === 0)) return;
    if (blockLinks && containsLink(body)) {
      setError("Only admins can share links in the Community Room.");
      return;
    }
    try {
      let media: ChatMedia | undefined;
      let photos: ChatMedia[] | undefined;
      let kind: SendPayload["kind"] = "text";
      if (album.length > 0) {
        const { storage } = getFirebase();
        if (!storage) throw new Error("Uploads are unavailable in demo mode.");
        setSending(true);
        photos = [];
        for (let i = 0; i < album.length; i++) {
          setProgress(`Uploading ${i + 1} of ${album.length}…`);
          photos.push(await uploadChatImage(storage, uploaderUid, album[i].file, { keepOriginal, folder: uploadFolder, maxBytes: maxImageBytes }));
        }
        media = photos[0];
        kind = "image";
        if (photos.length < 2) photos = undefined;
      } else if (pending) {
        const { storage } = getFirebase();
        if (!storage) throw new Error("Uploads are unavailable in demo mode.");
        setSending(true);
        media = pending.kind === "image"
          ? await uploadChatImage(storage, uploaderUid, pending.file, { keepOriginal, folder: uploadFolder, maxBytes: maxImageBytes })
          : await uploadChatVideo(storage, uploaderUid, pending.file, { folder: uploadFolder, maxBytes: maxVideoBytes, maxSeconds: maxVideoSeconds });
        kind = pending.kind;
      }
      setProgress(null);
      await send({ kind, text: body || undefined, media, album: photos });
      setText("");
      setPending(null);
      clearAlbum();
      setTray(false);
      if (textRef.current) textRef.current.style.height = "auto";
    } catch (e) {
      if (!error) setError(describeStorageError(e));
      setSending(false);
      setProgress(null);
    }
  }

  async function sendSticker(key: string) {
    if (sending) return;
    if (!paskoGiftOf(key)) rememberSticker(key);
    try {
      await send({ kind: "sticker", sticker: key });
    } catch {
      /* shown in error */
    }
  }

  function sendLike() {
    if (sending) return;
    send({ kind: "text", text: "👍" }).catch(() => {});
  }

  function insertEmoji(emoji: string) {
    const el = textRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = (text.slice(0, start) + emoji + text.slice(end)).slice(0, maxText);
    setText(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
      autoGrow();
    });
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
    if (e.key === "Enter" && !e.shiftKey && !coarse) {
      e.preventDefault();
      submit();
    }
  }

  function react(item: ChatItem, emoji: string) {
    if (!onReact) return;
    const current = item.reactions?.[reactor];
    onReact(item, current === emoji ? null : emoji).catch(() => setError("Couldn't save your reaction."));
    setSheet(null);
    setHoverPicker(null);
  }

  function startReply(item: ChatItem) {
    if (onLockedTry) {
      setSheet(null);
      setHoverMenu(null);
      onLockedTry();
      return;
    }
    setReplyTo({ id: item.id, name: item.name, text: snippetOf(item).slice(0, 120) || undefined });
    setSheet(null);
    setHoverMenu(null);
    requestAnimationFrame(() => textRef.current?.focus());
  }

  function copyText(item: ChatItem) {
    if (item.text && typeof navigator !== "undefined" && navigator.clipboard) navigator.clipboard.writeText(item.text).catch(() => {});
    setSheet(null);
    setHoverMenu(null);
  }

  // Long-press (touch) opens the reaction sheet; a short tap toggles the time.
  function onPressStart(e: ReactPointerEvent, item: ChatItem) {
    // A mouse normally uses the hover toolbar — but that only exists from tablet
    // width up, so on a phone-sized window the mouse gets the long-press too.
    if (e.pointerType === "mouse" && window.matchMedia("(min-width: 768px)").matches) return;
    pressStart.current = { x: e.clientX, y: e.clientY };
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      if (navigator.vibrate) navigator.vibrate(10);
      setSheet({ item, picker: false });
    }, LONG_PRESS_MS);
  }
  function onPressMove(e: ReactPointerEvent) {
    if (!pressStart.current || !pressTimer.current) return;
    if (Math.abs(e.clientX - pressStart.current.x) > 10 || Math.abs(e.clientY - pressStart.current.y) > 10) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }
  function onPressEnd() {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
    pressStart.current = null;
  }

  const hasModeration = !!(onDelete || onPin || onMute);
  /** Pin / mute powers — i.e. the viewer is a moderator or admin. */
  const isModerator = !!(onPin || onMute);
  const canReact = !!onReact;

  /** "Mute Ana" or, once muted, "Unmute Ana" — null when neither applies to this message. */
  function muteAction(item: ChatItem): { label: string; run: () => void } | null {
    if (!onMute || item.senderId === meUid || item.admin) return null;
    const first = item.name.split(" ")[0];
    const fail = () => setError("Couldn't update the mute. Please try again.");
    if (mutedUids?.has(item.senderId) && onUnmute) return { label: `Unmute ${first}`, run: () => { onUnmute(item).catch(fail); } };
    return { label: `Mute ${first}`, run: () => { onMute(item).catch(fail); } };
  }

  /** One message with its bubble, reactions and (desktop) hover toolbar. */
  function renderMessage(m: ChatItem, first: boolean, last: boolean, inOverlay: boolean) {
    const own = m.senderId === meUid;
    const yt = youtubeId(m.text);
    const isPlaying = playing.has(m.id);
    const st = m.kind === "sticker" ? findSticker(m.sticker) : null;
    const gift = m.kind === "sticker" ? paskoGiftOf(m.sticker) : null;
    const rx = summarizeReactions(m.reactions, reactor, m.boost);
    const canRemove = !!onDelete && (own || hasModeration);

    // Picture and video bubbles are exactly as wide as the media (caption wraps under it),
    // sized from the stored proportions so nothing is cropped: up to 260 x 420 on phones,
    // 360 x 480 on wide screens (--mw / --mh below). Tall pictures get narrower instead.
    const ratio = m.media?.w && m.media?.h ? m.media.w / m.media.h : null;
    const photos = m.kind === "image" && m.album && m.album.length > 1 ? m.album : null;
    const mediaWidth = photos
      ? "var(--mw)"
      : (m.kind === "image" || m.kind === "video") && m.media
        ? (ratio ? `min(var(--mw), calc(var(--mh) * ${ratio.toFixed(4)}))` : "var(--mw)")
        : undefined;
    // Multi-photo grid: 2 side by side, 3 as one large + two small, 4+ as 2×2 with "+N".
    const tile = (list: ChatMedia[], i: number, cls?: string) => (
      <button key={i} onClick={(e) => { e.stopPropagation(); setLightbox({ list, i }); }} className={cn("relative block overflow-hidden bg-black/30 min-h-0", cls)} aria-label={`Open photo ${i + 1} of ${list.length}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={list[i].thumb ?? list[i].url} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
        {i === 3 && list.length > 4 && <span className="absolute inset-0 bg-black/55 text-white text-[22px] font-semibold flex items-center justify-center">+{list.length - 4}</span>}
      </button>
    );

    const radius = own
      ? cn("rounded-[18px]", first && !last && "rounded-br-[5px]", !first && !last && "rounded-r-[5px]", !first && last && "rounded-tr-[5px]")
      : cn("rounded-[18px]", first && !last && "rounded-bl-[5px]", !first && !last && "rounded-l-[5px]", !first && last && "rounded-tl-[5px]");

    const bubble = (
      <div
        className={cn(
          // Stickers may draw effects past their edges, so they are not clipped.
          "relative max-w-full [--mw:260px]", m.kind === "sticker" ? "overflow-visible" : "overflow-hidden", " [--mh:420px] lg:[--mw:360px] lg:[--mh:480px]",
          m.kind === "sticker" ? "" : cn(radius, own ? (skin ? "text-white" : "bg-[linear-gradient(135deg,#4F8EF7,#7B61FF)] text-white") : skin ? "bg-[rgba(20,28,26,0.84)] border border-[#F5C66B]/10 backdrop-blur-sm text-text" : "bg-[#232B45] text-text"),
        )}
        style={{ ...(mediaWidth ? { width: mediaWidth } : {}), ...(skin && own && m.kind !== "sticker" ? { background: skin.mine } : {}) }}
      >
        {m.replyTo && (
          <div className={cn("mx-3 mt-2 px-2.5 py-1.5 rounded-lg border-l-2 text-[11px] leading-snug", own ? "bg-white/15 border-white/60 text-white/90" : "bg-canvas/60 border-blue text-text-muted")}>
            <span className="font-semibold">{m.replyTo.name}</span>
            {m.replyTo.text && <span className="block truncate max-w-[240px]">{m.replyTo.text}</span>}
          </div>
        )}

        {m.kind === "sticker" && (
          gift ? (
            <PaskoGiftMessage messageId={m.id} sticker={gift} from={own ? "you" : m.name.split(" ")[0]} />
          ) : st && hasStickerFx(st.pack.id, st.sticker.id) ? (
            <AnimatedSticker messageId={m.id} at={m.at} id={st.sticker.id} src={stickerSrc(st.pack, st.sticker)} label={st.sticker.label} />
          ) : st ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={stickerSrc(st.pack, st.sticker)} alt={st.sticker.label} loading="lazy" className="block w-[132px] h-[132px] object-contain select-none" draggable={false} />
          ) : (
            <div className="w-[132px] h-[132px] rounded-2xl bg-[#232B45] flex items-center justify-center text-[11px] text-text-subtle">Sticker</div>
          )
        )}

        {photos && (
          photos.length === 2 ? (
            <div className="grid grid-cols-2 gap-[2px] aspect-[8/5]">{tile(photos, 0)}{tile(photos, 1)}</div>
          ) : photos.length === 3 ? (
            <div className="grid grid-cols-[2fr_1fr] grid-rows-2 gap-[2px] aspect-square">{tile(photos, 0, "row-span-2")}{tile(photos, 1)}{tile(photos, 2)}</div>
          ) : (
            <div className="grid grid-cols-2 grid-rows-2 gap-[2px] aspect-square">{[0, 1, 2, 3].map((i) => tile(photos, i))}</div>
          )
        )}

        {!photos && m.kind === "image" && m.media && (
          <button onClick={(e) => { e.stopPropagation(); setLightbox({ list: [m.media!], i: 0 }); }} className="block w-full" aria-label="Open image">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={m.media.thumb ?? m.media.url} alt="" loading="lazy" className={cn("block w-full h-auto", !ratio && "max-h-[var(--mh)] object-contain bg-black/20")} style={ratio ? { aspectRatio: `${m.media.w} / ${m.media.h}` } : undefined} />
          </button>
        )}

        {m.kind === "video" && m.media && (
          <div className="w-full bg-black">
            {isPlaying ? (
              <video src={m.media.url} poster={m.media.poster} controls autoPlay playsInline preload="none" className="block w-full max-h-[var(--mh)]" />
            ) : (
              <button onClick={(e) => { e.stopPropagation(); setPlaying((s) => new Set(s).add(m.id)); }} className="relative block w-full" aria-label="Play video">
                {m.media.poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.media.poster} alt="" loading="lazy" className="block w-full h-auto max-h-[var(--mh)] object-cover opacity-90" />
                ) : (
                  <div className="w-full h-[160px]" />
                )}
                <span className="absolute inset-0 flex items-center justify-center">
                  <span className="w-12 h-12 rounded-full bg-black/60 border border-white/30 flex items-center justify-center">
                    <Play className="w-5 h-5 text-white ml-0.5" fill="currentColor" />
                  </span>
                </span>
                {m.media.duration ? <span className="absolute bottom-1.5 right-1.5 text-[9px] bg-black/70 text-white px-1.5 py-0.5 rounded">0:{String(m.media.duration).padStart(2, "0")}</span> : null}
              </button>
            )}
          </div>
        )}

        {m.text && (
          <p className={cn("text-[14px] leading-[1.4] m-0 px-3 py-2 whitespace-pre-wrap break-words", /^\p{Extended_Pictographic}{1,3}$/u.test(m.text.trim()) && "text-[34px] leading-none py-1.5")}>
            <Linkified text={m.text} />
          </p>
        )}

        {yt && (
          <div className="w-[280px] max-w-full aspect-video bg-black">
            <iframe src={`https://www.youtube-nocookie.com/embed/${yt}`} title="YouTube video" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen className="w-full h-full border-0" />
          </div>
        )}
      </div>
    );

    return (
      <div className={cn("flex items-end gap-2 group", own ? "flex-row-reverse" : "flex-row", rx.total > 0 && "mb-5")}>
        {/* Avatar column (others only, on the last bubble of a group) */}
        {!own && <div className="w-[30px] shrink-0">{last && <Avatar item={m} />}</div>}

        <div className={cn("relative max-w-[78%] lg:max-w-[min(78%,560px)] min-w-0", own ? "flex justify-end" : "")}>
          <div
            className={cn("relative min-w-0 max-w-full", !inOverlay && "cursor-default select-none md:select-text")}
            onClick={() => !inOverlay && setShownTime((t) => (t === m.id ? null : m.id))}
            onPointerDown={(e) => !inOverlay && onPressStart(e, m)}
            onPointerMove={onPressMove}
            onPointerUp={onPressEnd}
            onPointerCancel={onPressEnd}
            onPointerLeave={onPressEnd}
            onContextMenu={(e) => { if (!inOverlay && pressStart.current) e.preventDefault(); }}
          >
            {bubble}

            {/* Reactions pill overlapping the bottom corner */}
            {rx.total > 0 && !inOverlay && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setSheet({ item: m, picker: false }); }}
                className={cn(
                  "absolute -bottom-4 flex items-center gap-0.5 pl-1.5 pr-2 py-0.5 rounded-full bg-card-elev border-2 border-card text-[12px] shadow-md shadow-black/40",
                  own ? "left-1" : "right-1",
                  rx.mine && "ring-1 ring-blue",
                )}
                aria-label={`${rx.total} reaction${rx.total === 1 ? "" : "s"}`}
              >
                {/* Telegram style: each emoji with its own count (a lone single reaction shows just the emoji). */}
                {rx.list.slice(0, 4).map((r, i) => (
                  <span key={r.emoji} className={cn("flex items-center gap-0.5 whitespace-nowrap", i > 0 && "ml-1.5")}>
                    {r.emoji}
                    {(r.count > 1 || rx.list.length > 1) && <span className="font-mono text-[10px] text-text-muted">{r.count.toLocaleString()}</span>}
                  </span>
                ))}
                {rx.list.length > 4 && <span className="font-mono text-[10px] text-text-muted ml-1">+{rx.list.length - 4}</span>}
              </button>
            )}
          </div>

          {/* Phone: moderators get a visible "more" button beside every message — the
              hover toolbar below doesn't exist at this width and a long-press is easy to miss. */}
          {!inOverlay && isModerator && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setSheet({ item: m, picker: false }); }}
              className={cn("md:hidden absolute top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-text-subtle active:bg-card-elev", own ? "right-full mr-0.5" : "left-full ml-0.5")}
              aria-label="Message actions"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          )}

          {/* Desktop hover toolbar: react / reply / more */}
          {!inOverlay && (canReact || hasModeration || canSend) && (
            <div className={cn("hidden md:flex absolute top-1/2 -translate-y-1/2 items-center gap-0.5 opacity-0 group-hover:opacity-100 transition", own ? "right-full mr-1.5" : "left-full ml-1.5")}>
              {canReact && (
                <div className="relative">
                  <button type="button" onClick={(e) => { e.stopPropagation(); setHoverPicker(hoverPicker === m.id ? null : m.id); setHoverMenu(null); }} className="w-7 h-7 rounded-full flex items-center justify-center text-text-subtle hover:text-text hover:bg-card-elev" aria-label="React">
                    <Smile className="w-4 h-4" />
                  </button>
                  {hoverPicker === m.id && (
                    <div className={cn("absolute bottom-full mb-1.5 z-30 flex items-center gap-0.5 px-1.5 py-1 rounded-full bg-[#1B2340] border border-border-strong shadow-xl shadow-black/50", own ? "right-0" : "left-0")} onClick={(e) => e.stopPropagation()}>
                      {QUICK_REACTIONS.map((e) => (
                        <button key={e} type="button" onClick={() => react(m, e)} className={cn("w-8 h-8 rounded-full text-[20px] leading-none hover:scale-125 transition", m.reactions?.[reactor] === e && "bg-blue/25")} aria-label={`React ${e}`}>{e}</button>
                      ))}
                      <button type="button" onClick={() => { setHoverPicker(null); setSheet({ item: m, picker: true }); }} className="w-7 h-7 rounded-full bg-card-elev flex items-center justify-center text-text-muted hover:text-text" aria-label="More reactions"><Plus className="w-3.5 h-3.5" /></button>
                    </div>
                  )}
                </div>
              )}
              {canSend && (
                <button type="button" onClick={(e) => { e.stopPropagation(); startReply(m); }} className="w-7 h-7 rounded-full flex items-center justify-center text-text-subtle hover:text-text hover:bg-card-elev" aria-label="Reply">
                  <Reply className="w-4 h-4" />
                </button>
              )}
              <div className="relative">
                <button type="button" onClick={(e) => { e.stopPropagation(); setHoverMenu(hoverMenu === m.id ? null : m.id); setHoverPicker(null); }} className="w-7 h-7 rounded-full flex items-center justify-center text-text-subtle hover:text-text hover:bg-card-elev" aria-label="More">
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {hoverMenu === m.id && (
                  <div className={cn("absolute bottom-full mb-1 z-30 bg-card border border-border-strong rounded-lg p-1 min-w-[150px] shadow-xl shadow-black/50", own ? "right-0" : "left-0")} onClick={(e) => e.stopPropagation()}>
                    {m.text && <MenuItem icon={Copy} label="Copy" onClick={() => copyText(m)} />}
                    {onPin && (pinned?.id === m.id ? <MenuItem icon={Pin} label="Unpin" onClick={() => { setHoverMenu(null); onPin(m); }} /> : canPinMessage(m) ? <MenuItem icon={Pin} label={`Pin until ${pinDate(pinEndsAt(m))}`} onClick={() => { setHoverMenu(null); onPin(m); }} /> : <MenuItem icon={Pin} label="Too old to pin (30 days)" disabled onClick={() => {}} />)}
                    {onChangeDate && <MenuItem icon={CalendarClock} label="Change date" onClick={() => { setHoverMenu(null); onChangeDate(m); }} />}
                    {(() => { const a = muteAction(m); return a && <MenuItem icon={a.label.startsWith("Unmute") ? Volume2 : VolumeX} label={a.label} onClick={() => { setHoverMenu(null); a.run(); }} />; })()}
                    {canRemove && <MenuItem icon={Trash2} label="Remove" danger onClick={() => { setHoverMenu(null); onDelete!(m); }} />}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("bg-card border border-border rounded-xl flex flex-col overflow-hidden", skin && "xmas-skin relative", className)}
      style={{ height: "calc(100dvh - var(--chat-offset, 235px))", minHeight: 460, ...(skin ? ({ "--xw": `url(${skin.wall})`, "--xwm": `url(${skin.wallM})` } as React.CSSProperties) : {}) }}
    >
      {header}

      {/* Pinned */}
      {pinned && (
        <div className="flex items-center gap-2 mx-3 mt-2 px-3 py-2 bg-canvas rounded-xl shrink-0">
          <button type="button" onClick={jumpToPinnedMessage} className="flex-1 min-w-0 flex items-center gap-2 text-left" aria-label="Go to the pinned message">
            <Pin className="w-3.5 h-3.5 text-[#F5C66B] shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-[9px] uppercase tracking-[0.1em] text-[#F5C66B] font-bold">
                {seeking ? "Finding message…" : "Pinned"}
                {onPin && !seeking && <span className="normal-case tracking-normal font-medium text-text-subtle"> · unpins {pinDate(pinEndsAt(pinned))}</span>}
              </span>
              <span className="block text-[11px] text-text truncate">
                <span className="text-text-muted">{pinned.name}: </span>
                {snippetOf(pinned)}
              </span>
            </span>
          </button>
          {onPin && (
            <button onClick={() => onPin(pinned)} className="text-text-subtle hover:text-text" aria-label="Unpin">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Messages */}
      <div className="relative flex-1 min-h-0 flex flex-col">
      {datePill && (
        <span aria-hidden className={cn("pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-10 px-3 py-0.5 rounded-full text-[11px] font-semibold text-text bg-card-elev/90 border border-border backdrop-blur-sm shadow-lg transition-opacity duration-300", datePill.on ? "opacity-100" : "opacity-0")}>{datePill.text}</span>
      )}
      <div ref={listRef} onScroll={onScroll} className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 [overflow-anchor:none]">
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <Loader2 className="w-5 h-5 text-blue animate-spin" />
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex items-center justify-center px-6">
            <p className="text-[12px] text-text-subtle text-center m-0">{emptyText}</p>
          </div>
        ) : (
          <>
            {hasMore ? (
              // Older posts load by themselves before the top; these shapes only show if you scroll faster than they arrive.
              <div aria-label="Loading older messages" role="status" className="pb-2">
                <div className="flex justify-center pt-9 pb-2"><Loader2 className="w-5 h-5 text-blue animate-spin" /></div>
                {[0, 1].map((k) => (
                  <div key={k} className="flex items-end gap-2 mt-2">
                    <span className="chat-skeleton w-7 h-7 rounded-full shrink-0" />
                    <span className={cn("chat-skeleton rounded-2xl", k === 0 ? "w-[190px] h-[240px] max-w-[60%]" : "w-[150px] h-[38px]")} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex justify-center pb-2">
                <span className="text-[9px] uppercase tracking-[0.14em] text-text-subtle">{historyStartLabel}</span>
              </div>
            )}

            {messages.map((m, i) => {
              const prev = messages[i - 1];
              const next = messages[i + 1];
              const own = m.senderId === meUid;
              const gap = !prev || m.at - prev.at > GAP_MS;
              const first = gap || !prev || prev.senderId !== m.senderId || m.at - prev.at > GROUP_MS;
              const last = !next || next.senderId !== m.senderId || next.at - m.at > GROUP_MS;
              return (
                <Fragment key={m.id}>
                  {gap && (
                    <div className="flex justify-center py-2.5">
                      <span className="text-[10px] font-semibold text-text-subtle">{formatChatStamp(m.at)}</span>
                    </div>
                  )}
                  {!own && first && (
                    <div className={cn("pl-[38px] text-[11px] text-text-muted mb-0.5 flex items-center gap-1.5", !gap && "mt-2")}>
                      {/* The team posts as "Admin": the gold pill IS the name, so a member who calls themselves "Admin" still looks different. */}
                      {!(m.admin && m.name === "Admin") && m.name}
                      {m.admin && <span className="text-[8px] font-extrabold uppercase tracking-[0.1em] text-[#F5C66B] bg-[#F5C66B]/15 px-1.5 py-px rounded-full">{m.mod ? "Mod" : "Admin"}</span>}
                      {!m.admin && m.tl && tlBadges?.has(m.senderId) && <span className="text-[8px] font-bold tracking-[0.06em] text-[#5CE0D2] bg-[#5CE0D2]/15 border border-[#5CE0D2]/40 px-1.5 py-px rounded-full">Team Leader</span>}
                    </div>
                  )}
                  <div data-mid={m.id} className={cn(first ? (own && !gap ? "mt-2" : "") : "mt-0.5", "rounded-2xl transition-colors duration-700", flash === m.id && "bg-[#F5C66B]/15")}>{renderMessage(m, first, last, false)}</div>
                  {shownTime === m.id && (
                    <p className={cn("text-[10px] text-text-subtle m-0 mt-0.5", own ? "text-right pr-1" : "pl-[38px]")}>{formatChatTime(m.at)}</p>
                  )}
                </Fragment>
              );
            })}

            {typingNames.length > 0 && (
              <div className="flex items-center gap-2 pl-[38px] mt-2">
                <div className="flex gap-1 px-3 py-2.5 rounded-[18px] bg-[#232B45]">
                  <span className="w-1.5 h-1.5 rounded-full bg-text-subtle animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-text-muted animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-text animate-bounce" />
                </div>
                <span className="text-[10px] text-text-subtle">{typingNames.length === 1 ? `${typingNames[0]} is typing` : `${typingNames.slice(0, 2).join(", ")}${typingNames.length > 2 ? " and others" : ""} are typing`}</span>
              </div>
            )}
          </>
        )}
      </div>
        {/* Back to latest */}
        <button
          type="button"
          onClick={backToLatest}
          aria-label={unseen ? `${unseen} new message${unseen === 1 ? "" : "s"}. Back to the latest` : "Back to the latest message"}
          className={cn(
            "absolute right-3 bottom-3 z-20 h-[38px] min-w-[38px] px-2.5 rounded-full flex items-center justify-center gap-1.5 text-[12px] font-semibold text-white shadow-[0_6px_18px_rgba(0,0,0,.45)] backdrop-blur-md transition duration-200",
            unseen ? "bg-blue border border-transparent" : "bg-[rgba(28,37,66,.92)] border border-white/10",
            away ? "opacity-100 translate-y-0 scale-100" : "opacity-0 translate-y-2 scale-90 pointer-events-none",
          )}
          tabIndex={away ? 0 : -1}
        >
          <ArrowDown className="w-[18px] h-[18px]" strokeWidth={2.4} />
          {unseen > 0 && <span>{unseen > 99 ? "99+" : unseen} new</span>}
        </button>
      </div>

      {/* Composer */}
      <div className={cn("border-t border-border shrink-0", skin && "xmas-glass")}>
        {!canSend ? (
          <p className="text-[11px] text-text-subtle text-center m-0 py-3 px-3">{sendDisabledReason ?? "You can't send messages here."}</p>
        ) : onLockedTry ? (
          // Same look as the real composer; any tap opens the chat-lock pop-up.
          <div className="flex items-end gap-0.5 p-2">
            {allowImage && (
              <button type="button" onClick={onLockedTry} className="w-9 h-9 rounded-full flex items-center justify-center text-blue hover:bg-card-elev transition shrink-0" aria-label="Attach image">
                <ImageIcon className="w-[22px] h-[22px]" />
              </button>
            )}
            <div className="flex-1 min-w-0 flex items-end bg-[#232B45] rounded-[20px] pl-3.5 pr-1 py-1 ml-1">
              <button type="button" onClick={onLockedTry} className="flex-1 min-w-0 text-left text-[15px] text-text-subtle leading-[1.4] py-1.5" aria-label="Message">Aa</button>
              <button type="button" onClick={onLockedTry} className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-blue hover:bg-blue/10 transition" aria-label="Stickers and emoji">
                <Smile className="w-[22px] h-[22px]" />
              </button>
            </div>
            <button type="button" onClick={onLockedTry} className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-blue hover:bg-card-elev transition" aria-label="Send a thumbs up">
              <ThumbsUp className="w-[22px] h-[22px]" fill="currentColor" />
            </button>
          </div>
        ) : (
          <>
            {replyTo && (
              <div className="flex items-center gap-2 px-3 pt-2">
                <Reply className="w-3.5 h-3.5 text-blue shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-[11px] text-text m-0">Replying to <span className="font-semibold">{replyTo.name}</span></p>
                  {replyTo.text && <p className="text-[10px] text-text-subtle m-0 truncate">{replyTo.text}</p>}
                </div>
                <button onClick={() => setReplyTo(null)} className="text-text-subtle hover:text-text" aria-label="Cancel reply"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}
            {pending && (
              <div className="flex items-center gap-2 px-3 pt-2">
                <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-canvas border border-border">
                  {pending.kind === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={pending.preview} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <video src={pending.preview} muted className="w-full h-full object-cover" />
                  )}
                  <button onClick={() => setPending(null)} className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center" aria-label="Remove attachment">
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
                <p className="text-[10px] text-text-subtle m-0 truncate">
                  {pending.file.name} · {(pending.file.size / 1024 / 1024).toFixed(1)} MB
                  {pending.kind === "image" && " · will be compressed"}
                </p>
              </div>
            )}
            {album.length > 0 && (
              <div className="px-3 pt-2">
                <div className="flex flex-wrap gap-1.5">
                  {album.map((a, i) => (
                    <div key={a.id} className="relative w-14 h-14 rounded-lg overflow-hidden bg-canvas border border-border">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={a.preview} alt="" className="w-full h-full object-cover" />
                      <button onClick={() => removeFromAlbum(a.id)} disabled={sending} className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center" aria-label={`Remove photo ${i + 1}`}>
                        <X className="w-2.5 h-2.5" />
                      </button>
                      {i > 0 && (
                        <button onClick={() => moveInAlbum(a.id, -1)} disabled={sending} className="absolute bottom-0.5 left-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center" aria-label={`Move photo ${i + 1} earlier`}>
                          <ChevronLeft className="w-3 h-3" />
                        </button>
                      )}
                      <span className="absolute bottom-0.5 right-1 text-[9px] text-white font-semibold drop-shadow">{i + 1}</span>
                    </div>
                  ))}
                  {album.length < MAX_ALBUM && (
                    <button onClick={() => imgInput.current?.click()} disabled={sending} className="w-14 h-14 rounded-lg border border-dashed border-border-strong text-text-subtle hover:text-text flex items-center justify-center" aria-label="Add more photos">
                      <Plus className="w-5 h-5" />
                    </button>
                  )}
                </div>
                <p className="text-[10px] text-text-subtle m-0 mt-1">
                  {progress ?? `${album.length} photo${album.length === 1 ? "" : "s"} in one post · ${album.length > 1 ? "‹ moves a photo earlier · " : ""}will be compressed`}
                </p>
              </div>
            )}
            {error && <p className="text-[10px] text-red m-0 px-3 pt-2">{error}</p>}

            <div className="flex items-end gap-0.5 p-2">
              {allowImage && (
                <>
                  <input ref={imgInput} type="file" accept="image/*" multiple={allowAlbum} hidden onChange={(e) => { pickImages(e.target.files); e.target.value = ""; }} />
                  <input ref={camInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { if (album.length > 0) pickImages(e.target.files); else pickFile("image", e.target.files?.[0]); e.target.value = ""; }} />
                  <button onClick={() => imgInput.current?.click()} className="w-9 h-9 rounded-full flex items-center justify-center text-blue hover:bg-card-elev transition shrink-0" aria-label="Attach image" disabled={sending}>
                    <ImageIcon className="w-[22px] h-[22px]" />
                  </button>
                  <button onClick={() => camInput.current?.click()} className="w-9 h-9 rounded-full md:hidden flex items-center justify-center text-blue hover:bg-card-elev transition shrink-0" aria-label="Take a photo" disabled={sending}>
                    <Camera className="w-[22px] h-[22px]" />
                  </button>
                </>
              )}
              {allowVideo && (
                <>
                  <input ref={vidInput} type="file" accept="video/mp4,video/webm,video/quicktime" hidden onChange={(e) => { pickFile("video", e.target.files?.[0]); e.target.value = ""; }} />
                  <button onClick={() => vidInput.current?.click()} className="w-9 h-9 rounded-full flex items-center justify-center text-blue hover:bg-card-elev transition shrink-0" aria-label="Attach video" disabled={sending}>
                    <VideoIcon className="w-[22px] h-[22px]" />
                  </button>
                </>
              )}
              <div className="flex-1 min-w-0 flex items-end bg-[#232B45] rounded-[20px] pl-3.5 pr-1 py-1 ml-1">
                <textarea
                  ref={textRef}
                  value={text}
                  onChange={(e) => { setText(e.target.value.slice(0, maxText)); autoGrow(); onTyping?.(); }}
                  onKeyDown={onKey}
                  onFocus={() => setTray(false)}
                  rows={1}
                  placeholder="Aa"
                  aria-label="Message"
                  className="flex-1 min-w-0 bg-transparent text-[15px] text-text outline-none placeholder:text-text-subtle resize-none leading-[1.4] py-1.5"
                  style={{ maxHeight: 120 }}
                />
                <button type="button" onClick={() => { setTray((t) => !t); textRef.current?.blur(); }} className={cn("w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition", tray ? "bg-blue/20 text-blue" : "text-blue hover:bg-blue/10")} aria-label={tray ? "Close stickers" : "Stickers and emoji"}>
                  <Smile className="w-[22px] h-[22px]" />
                </button>
              </div>
              {text.trim() || pending || album.length > 0 ? (
                <button onClick={submit} disabled={sending} className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-blue hover:bg-card-elev transition disabled:opacity-50" aria-label="Send">
                  {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-[22px] h-[22px]" />}
                </button>
              ) : (
                <button onClick={sendLike} disabled={sending} className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-blue hover:bg-card-elev transition disabled:opacity-50" aria-label="Send a thumbs up">
                  {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <ThumbsUp className="w-[22px] h-[22px]" fill="currentColor" />}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {tray && canSend && <StickerTray onSticker={sendSticker} onEmoji={insertEmoji} />}

      {overlay}

      {/* Lightbox */}
      {/* The pinned message, when it's older than this person's chat history goes back. */}
      {pinPeek && pinned && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4" onClick={() => setPinPeek(false)} role="dialog" aria-label="Pinned message">
          <div className="w-full max-w-[420px] bg-card border border-border rounded-2xl p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-3">
              <Pin className="w-3.5 h-3.5 text-[#F5C66B]" />
              <p className="text-[11px] uppercase tracking-[0.1em] text-[#F5C66B] font-bold m-0 flex-1">Pinned message</p>
              <button type="button" onClick={() => setPinPeek(false)} className="text-text-subtle hover:text-text" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-[11px] text-text-muted m-0 mb-1">{pinned.name} · {formatChatStamp(pinned.at)}</p>
            <div className="max-h-[60dvh] overflow-y-auto">{renderMessage(pinned, true, true, true)}</div>
          </div>
        </div>
      )}

      {lightbox && (() => {
        const cur = lightbox.list[lightbox.i];
        const many = lightbox.list.length > 1;
        const go = (by: number) => setLightbox((l) => l && { ...l, i: (l.i + by + l.list.length) % l.list.length });
        return (
          <div
            className="fixed inset-0 z-[80] bg-black/92 flex flex-col items-center justify-center p-3"
            onClick={() => setLightbox(null)}
            onTouchStart={(e) => { swipeX.current = e.touches[0]?.clientX ?? null; }}
            onTouchEnd={(e) => {
              const start = swipeX.current;
              swipeX.current = null;
              const end = e.changedTouches[0]?.clientX;
              if (!many || start == null || end == null || Math.abs(end - start) < 40) return;
              go(end < start ? 1 : -1);
            }}
          >
            <button className="absolute top-3 right-3 p-2 text-white/80 hover:text-white" aria-label="Close">
              <X className="w-6 h-6" />
            </button>
            {many && <p className="absolute top-4 left-4 m-0 text-[12px] text-white/80 font-mono">{lightbox.i + 1} / {lightbox.list.length}</p>}
            {many && (
              <>
                <button onClick={(e) => { e.stopPropagation(); go(-1); }} className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center" aria-label="Previous photo"><ChevronLeft className="w-6 h-6" /></button>
                <button onClick={(e) => { e.stopPropagation(); go(1); }} className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center" aria-label="Next photo"><ChevronRight className="w-6 h-6" /></button>
              </>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img key={cur.url} src={cur.url} alt="" className="max-w-[96vw] max-h-[80dvh] object-contain rounded-md" onClick={(e) => e.stopPropagation()} />
            {many && (
              <div className="mt-3 flex gap-1.5">
                {lightbox.list.map((_, i) => <span key={i} className={cn("w-1.5 h-1.5 rounded-full", i === lightbox.i ? "bg-white" : "bg-white/30")} />)}
              </div>
            )}
            {cur.original && (
              <a href={cur.original} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-white/80 hover:text-white underline">
                <ExternalLink className="w-3.5 h-3.5" /> View full quality
              </a>
            )}
          </div>
        );
      })()}

      {/* Hold-a-message sheet: reactions + actions (Messenger style) */}
      {sheet && (
        <div className="fixed inset-0 z-[85] bg-black/65 backdrop-blur-[2px] flex flex-col" onClick={() => setSheet(null)} role="dialog" aria-label="Message actions">
          {/* Empty dark space closes the sheet; the reaction bar and the message preview inside it do not. */}
          <div className="flex-1 flex flex-col justify-center px-4 gap-2.5 min-h-0" onClick={(e) => { if (e.target === e.currentTarget) setSheet(null); else e.stopPropagation(); }}>
            {canReact && (
              sheet.picker ? (
                <div className="bg-card border border-border-strong rounded-2xl overflow-hidden shadow-2xl shadow-black/60 self-stretch" style={{ height: "min(340px, 42dvh)" }}>
                  <FullEmojiPicker onPick={(e) => react(sheet.item, e)} />
                </div>
              ) : (
                <div className={cn("flex items-center gap-1 px-2 py-1.5 rounded-full bg-[#1B2340] border border-border-strong shadow-2xl shadow-black/60", sheet.item.senderId === meUid ? "self-end" : "self-start ml-[38px]")}>
                  {QUICK_REACTIONS.map((e) => (
                    <button key={e} type="button" onClick={() => react(sheet.item, e)} className={cn("w-10 h-10 rounded-full text-[26px] leading-none active:scale-90 transition", sheet.item.reactions?.[reactor] === e && "bg-blue/25")} aria-label={`React ${e}`}>{e}</button>
                  ))}
                  <button type="button" onClick={() => setSheet({ ...sheet, picker: true })} className="w-8 h-8 rounded-full bg-card-elev flex items-center justify-center text-text" aria-label="More reactions"><Plus className="w-4 h-4" /></button>
                </div>
              )
            )}
            <div className="max-h-[40dvh] overflow-hidden">
              {sheet.item.senderId !== meUid && <p className="pl-[38px] text-[11px] text-text-muted m-0 mb-0.5">{sheet.item.name}</p>}
              {renderMessage(sheet.item, true, true, true)}
              <p className={cn("text-[10px] text-text-subtle m-0 mt-1.5", sheet.item.senderId === meUid ? "text-right" : "pl-[38px]")}>{formatChatStamp(sheet.item.at)}</p>
            </div>
            {summarizeReactions(sheet.item.reactions, reactor, sheet.item.boost).total > 0 && (
              <div className={cn("flex flex-wrap gap-1.5", sheet.item.senderId === meUid ? "justify-end" : "pl-[38px]")}>
                {summarizeReactions(sheet.item.reactions, reactor, sheet.item.boost).list.map((r) => (
                  <span key={r.emoji} className="text-[11px] px-2 py-0.5 rounded-full bg-card-elev border border-border text-text">{r.emoji} <span className="font-mono text-text-muted">{r.count}</span></span>
                ))}
              </div>
            )}
          </div>
          <div className="bg-card rounded-t-2xl px-2 pt-2 pb-[max(env(safe-area-inset-bottom),16px)] shadow-[0_-12px_40px_rgba(0,0,0,0.5)]" onClick={(e) => e.stopPropagation()}>
            <div className="w-9 h-1 rounded-full bg-border-strong mx-auto mb-2" />
            {canSend && <SheetItem icon={Reply} label="Reply" onClick={() => startReply(sheet.item)} />}
            {sheet.item.text && <SheetItem icon={Copy} label="Copy" onClick={() => copyText(sheet.item)} />}
            {onPin && (pinned?.id === sheet.item.id
              ? <SheetItem icon={Pin} label="Unpin" tag="Mods" onClick={() => { setSheet(null); onPin(sheet.item); }} />
              : canPinMessage(sheet.item)
                ? <SheetItem icon={Pin} label={`Pin until ${pinDate(pinEndsAt(sheet.item))}`} tag="Mods" onClick={() => { setSheet(null); onPin(sheet.item); }} />
                : <SheetItem icon={Pin} label="Too old to pin (30 days)" tag="Mods" disabled onClick={() => {}} />)}
            {onChangeDate && <SheetItem icon={CalendarClock} label="Change date" tag="Admin" onClick={() => { setSheet(null); onChangeDate(sheet.item); }} />}
            {(() => { const a = muteAction(sheet.item); return a && <SheetItem icon={a.label.startsWith("Unmute") ? Volume2 : VolumeX} label={a.label} tag="Mods" onClick={() => { setSheet(null); a.run(); }} />; })()}
            {onBoost && (
              <SheetItem
                icon={Heart}
                label="Add reactions"
                tag="Mods"
                onClick={() => {
                  const counts: Record<string, string> = {};
                  for (const k of BOOST_KEYS) counts[k] = String(sheet.item.boost?.[k] ?? 0);
                  setBoosting({ item: sheet.item, counts, busy: false, error: null });
                  setSheet(null);
                }}
              />
            )}
            {onDelete && (sheet.item.senderId === meUid || hasModeration) && <SheetItem icon={Trash2} label="Remove" danger onClick={() => { setSheet(null); onDelete(sheet.item); }} />}
            {!canSend && !sheet.item.text && !onPin && !onDelete && <p className="text-[11px] text-text-subtle text-center m-0 py-2">Tap a reaction above.</p>}
            {/* A clear way out, so an accidental long-press never forces a choice (tapping the dark area closes it too). */}
            <button type="button" onClick={() => setSheet(null)} className="w-full mt-1.5 py-3 rounded-xl text-[14px] font-medium text-text-muted bg-canvas border border-border hover:text-text">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Moderators: team-added reactions on a room message */}
      {boosting && onBoost && (
        <div className="fixed inset-0 z-[86] bg-black/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !boosting.busy && setBoosting(null)} role="dialog" aria-label="Add reactions">
          <div className="w-full sm:max-w-sm bg-card rounded-t-2xl sm:rounded-2xl px-4 pt-3 pb-[max(env(safe-area-inset-bottom),16px)] shadow-2xl shadow-black/60" onClick={(e) => e.stopPropagation()}>
            <div className="w-9 h-1 rounded-full bg-border-strong mx-auto mb-3 sm:hidden" />
            <p className="text-[14px] font-semibold m-0 flex items-center gap-2">Add reactions <span className="text-[9px] font-bold uppercase tracking-[0.1em] text-[#F5C66B]">Mods</span></p>
            <p className="text-[11px] text-text-muted m-0 mt-1 mb-3">Reactions shown on this message, on top of real ones. Set a number to 0 to take them back.</p>
            <div className="grid grid-cols-3 gap-2">
              {BOOST_KEYS.map((k) => (
                <label key={k} className="flex items-center gap-1.5">
                  <span className="text-[22px] leading-none">{BOOST_EMOJI[k]}</span>
                  <input
                    type="number"
                    min={0}
                    max={MAX_BOOST}
                    inputMode="numeric"
                    value={boosting.counts[k]}
                    onChange={(e) => setBoosting({ ...boosting, counts: { ...boosting.counts, [k]: e.target.value }, error: null })}
                    className="w-full min-w-0 bg-canvas border border-border rounded-lg px-2 py-1.5 text-[13px] font-mono text-text text-right outline-none focus:border-gold/40"
                    aria-label={`${BOOST_EMOJI[k]} count`}
                  />
                </label>
              ))}
            </div>
            {boosting.error && <p className="text-[11px] text-red m-0 mt-2">{boosting.error}</p>}
            <div className="flex gap-2 mt-3">
              <button type="button" onClick={() => setBoosting(null)} disabled={boosting.busy} className="flex-1 py-2.5 rounded-xl border border-border text-[13px] text-text-muted hover:text-text disabled:opacity-50">Cancel</button>
              <button
                type="button"
                disabled={boosting.busy}
                onClick={async () => {
                  const boost: Boost = {};
                  for (const k of BOOST_KEYS) {
                    const n = Math.floor(Number(boosting.counts[k] || 0));
                    if (!Number.isFinite(n) || n < 0 || n > MAX_BOOST) return setBoosting({ ...boosting, error: `Each number is 0 to ${MAX_BOOST.toLocaleString()}.` });
                    boost[k] = n;
                  }
                  setBoosting({ ...boosting, busy: true, error: null });
                  try {
                    await onBoost(boosting.item, boost);
                    setBoosting(null);
                  } catch (e) {
                    setBoosting({ ...boosting, busy: false, error: friendlyError(e, "Could not save. Please try again.") });
                  }
                }}
                className="flex-1 py-2.5 rounded-xl bg-gold text-gold-dark text-[13px] font-semibold disabled:opacity-50"
              >
                {boosting.busy ? "Saving…" : "Apply"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger, disabled }: { icon: typeof Copy; label: string; onClick: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className={cn("w-full flex items-center gap-2 px-2.5 py-1.5 text-[11px] rounded-md", disabled ? "text-text-subtle cursor-default" : danger ? "text-red hover:bg-red/10" : "text-text hover:bg-card-elev")}>
      <Icon className="w-3.5 h-3.5" /> {label}
    </button>
  );
}

function SheetItem({ icon: Icon, label, onClick, danger, tag, disabled }: { icon: typeof Copy; label: string; onClick: () => void; danger?: boolean; tag?: string; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className={cn("w-full flex items-center gap-3.5 px-3 py-3 text-[14px] rounded-xl text-left", disabled ? "text-text-subtle cursor-default" : danger ? "text-red hover:bg-red/10" : "text-text hover:bg-card-elev")}>
      <Icon className="w-5 h-5" /> {label}
      {tag && <span className="ml-auto text-[9px] font-bold uppercase tracking-[0.1em] text-[#F5C66B]">{tag}</span>}
    </button>
  );
}
