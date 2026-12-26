/**
 * Plain-language error text for anything a member sees. Never shows the names
 * of the services behind the app, rule names, codes or programmer messages.
 * Our own server sentences ("Not enough points", "You've been muted") pass
 * through unchanged; everything technical becomes an everyday sentence.
 */

export const ERR = {
  generic: "Something went wrong. Please try again.",
  offline: "Can't connect right now. Check your internet and try again.",
  signIn: "Please sign in again to continue.",
  notAllowed: "You can't do that right now. If you think this is a mistake, message the admin.",
  busy: "Too many tries. Please wait a moment and try again.",
  missing: "We couldn't find that. It may have been removed.",
  upload: "That file couldn't be sent. It may be too big or a type that isn't allowed.",
  cancelled: "Cancelled.",
} as const;

const BY_CODE: Record<string, string> = {
  unauthenticated: ERR.signIn,
  "user-token-expired": ERR.signIn,
  "requires-recent-login": ERR.signIn,
  "network-request-failed": ERR.offline,
  unavailable: ERR.offline,
  "deadline-exceeded": ERR.offline,
  "retry-limit-exceeded": ERR.offline,
  "resource-exhausted": ERR.busy,
  "too-many-requests": ERR.busy,
  "quota-exceeded": ERR.busy,
  "permission-denied": ERR.notAllowed,
  unauthorized: ERR.notAllowed,
  "not-found": ERR.missing,
  "object-not-found": ERR.missing,
  canceled: ERR.cancelled,
  cancelled: ERR.cancelled,
};

/** Words that only ever come from the machinery, never from our own sentences. */
const TECH = /firebase|firestore|google|gcloud|\b(auth|storage|functions|firestore|app-check)\/|insufficient permissions|permission[_ ]denied|app ?check|recaptcha|\bcors\b|\bhttps?\b|\b[45]\d\d\b|typeerror|referenceerror|syntaxerror|cannot read|is not a function|undefined|\bnull\b|not initiali[sz]ed|callable|invalid[_ ]argument|failed[_ ]precondition|\bjson\b|websocket|econn|fetch failed|failed to fetch|load failed|chunk/i;

/** A sentence a member can understand, for any error. */
export function friendlyError(e: unknown, fallback: string = ERR.generic): string {
  const rawCode = String((e as { code?: unknown } | null)?.code ?? "").toLowerCase();
  const fromServer = rawCode.startsWith("functions/");
  const code = rawCode.replace(/^(functions|firestore|storage|auth)\//, "");
  let msg = (e instanceof Error ? e.message : typeof e === "string" ? e : "").trim();
  msg = msg.replace(/^(FirebaseError|Firebase|Error)\s*:\s*/i, "").replace(/\s*\((auth|storage|functions|firestore)\/[^)]+\)\.?$/, "").trim();

  // A bare code as the message ("internal", "NOT_FOUND", "permission-denied")
  const asCode = /^[a-z_-]+$/i.test(msg) ? msg.toLowerCase().replace(/_/g, "-") : "";
  if (asCode && (BY_CODE[asCode] || /^(internal|unknown|aborted|data-loss|unimplemented|out-of-range|already-exists|invalid-argument|failed-precondition)$/.test(asCode))) {
    return BY_CODE[asCode] ?? fallback;
  }
  if (/not connected|offline|network/i.test(msg) && !fromServer) return ERR.offline;

  // Our own server sentence: show it as is (unless it slipped in something technical)
  if (fromServer && msg && !TECH.test(msg)) return msg;
  if (code && BY_CODE[code]) return BY_CODE[code];
  if (code === "internal" || code === "unknown") return fallback;
  return msg && !TECH.test(msg) ? msg : fallback;
}
