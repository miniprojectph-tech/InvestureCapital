/**
 * Sticker packs are static files under /public/stickers/<pack>/<id>.<ext>,
 * served by Vercel's CDN. A sticker message stores only "<pack>/<id>", so
 * nothing is uploaded per send and Firebase never sees the image.
 *
 * To add art: drop 512×512 transparent WebP/PNG/SVG files into the pack folder
 * and list them here. Keep each under ~60 KB.
 */

export type Sticker = { id: string; file: string; label: string };
export type StickerPack = { id: string; name: string; icon: string; stickers: Sticker[] };

export const STICKER_PACKS: StickerPack[] = [
  {
    id: "investure",
    name: "Investure pack",
    icon: "coin.webp",
    stickers: [
      { id: "coin", file: "coin.webp", label: "Peso coin" },
      { id: "rocket", file: "rocket.webp", label: "Rocket" },
      { id: "vault", file: "vault.webp", label: "Vault" },
      { id: "chart", file: "chart.webp", label: "Growing" },
      { id: "fire", file: "fire.webp", label: "On fire" },
      { id: "diamond", file: "diamond.webp", label: "Diamond" },
      { id: "gp100", file: "gp100.webp", label: "100 GP" },
      { id: "trophy", file: "trophy.webp", label: "Winner" },
      { id: "eye", file: "eye.webp", label: "Watching" },
      { id: "chat", file: "chat.webp", label: "Let's talk" },
      { id: "smile", file: "smile.webp", label: "Cool" },
      { id: "heart", file: "heart.webp", label: "Love it" },
    ],
  },
];

/** Matches the RTDB rule for the `sticker` field: "<pack>/<id>". */
export const STICKER_KEY_RE = /^[a-z0-9-]+\/[a-z0-9-]+$/;

export function findSticker(key: string | undefined): { pack: StickerPack; sticker: Sticker } | null {
  if (!key || !STICKER_KEY_RE.test(key)) return null;
  const [packId, id] = key.split("/");
  const pack = STICKER_PACKS.find((p) => p.id === packId);
  const sticker = pack?.stickers.find((s) => s.id === id);
  return pack && sticker ? { pack, sticker } : null;
}

export function stickerSrc(pack: StickerPack, sticker: Sticker): string {
  return `/stickers/${pack.id}/${sticker.file}`;
}

/** Quick-reaction bar (Messenger's six, with two Investure ones). The full
 * catalogue behind "+" and the Emoji tab comes from emoji-picker-react. */
export const QUICK_REACTIONS = ["❤️", "😆", "😮", "🔥", "💰", "👍"];

/* ===== Pasko surprise gift =====
 * A gift is an ordinary sticker message whose key is "pasko-gift/<sticker id>".
 * The sticker inside is picked at random by the sender's app when it is sent,
 * so everyone who opens that gift sees the same one. Same database shape and
 * rules as any sticker; the chat shows it wrapped until each viewer taps it. */

export const PASKO_GIFT_PACK = "pasko-gift";
export const PASKO_DIR = "/stickers/pasko";
export const PASKO_GIFT_IMG = `${PASKO_DIR}/gift.webp`;
export const PASKO_GIFT_ICON = `${PASKO_DIR}/gift-icon.webp`;

export type PaskoSticker = { id: string; label: string };

export const PASKO_STICKERS: PaskoSticker[] = [
  { id: "santa", label: "Merry Christmas po!" },
  { id: "parol", label: "Ilaw ng Pasko!" },
  { id: "gingerbread", label: "Sino kumain?!" },
  { id: "reindeer", label: "Tulong po!" },
  { id: "simbang-gabi", label: "Simbang Gabi tayo!" },
  { id: "peso-coin", label: "13th month na!" },
  { id: "party-tree", label: "Party party!" },
  { id: "sleepy-santa", label: "Pagod si Santa" },
  { id: "hamon", label: "Ready na hamon!" },
  { id: "new-year", label: "Happy New Year!" },
];

export function paskoSrc(id: string): string {
  return `${PASKO_DIR}/${id}.webp`;
}

/** A new gift key with a random sticker inside (equal chance each). */
export function randomPaskoGiftKey(): string {
  let i = Math.floor(Math.random() * PASKO_STICKERS.length);
  try {
    const b = new Uint32Array(1);
    crypto.getRandomValues(b);
    i = b[0] % PASKO_STICKERS.length;
  } catch {
    /* Math.random fallback */
  }
  return `${PASKO_GIFT_PACK}/${PASKO_STICKERS[i].id}`;
}

/** The sticker inside a gift, or null when the key is not a Pasko gift. */
export function paskoGiftOf(key: string | undefined): PaskoSticker | null {
  if (!key || !STICKER_KEY_RE.test(key)) return null;
  const [pack, id] = key.split("/");
  if (pack !== PASKO_GIFT_PACK) return null;
  return PASKO_STICKERS.find((s) => s.id === id) ?? null;
}

/** Chat-list preview for a sticker message. */
export function stickerPreview(key: string | undefined): string {
  return paskoGiftOf(key) ? "🎁 Pasko gift" : "Sticker";
}
