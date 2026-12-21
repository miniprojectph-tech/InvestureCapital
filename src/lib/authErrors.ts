/** Words a member name can't contain (staff titles; the Firestore rules refuse them too). */
const STAFF_WORDS = /(^|[^a-z])(team leader|teamleader|admin|moderator)([^a-z]|$)/;
export const hasStaffWord = (name: string) => STAFF_WORDS.test(name.toLowerCase());
export const STAFF_NAME_MESSAGE = "Names can't include the words Admin, Team Leader or Moderator. Please use your real name, like “Maria Santos”.";

const BY_CODE: Record<string, string> = {
  "auth/email-already-in-use": "This email already has an account. Tap “Sign in” at the top and use your password, or tap “Forgot?” to reset it.",
  "auth/invalid-email": "That email address doesn't look right. Please check it and try again.",
  "auth/missing-email": "Please type your email address.",
  "auth/weak-password": "That password is too easy to guess. Use at least 6 characters, mixing letters and numbers.",
  "auth/missing-password": "Please type your password.",
  "auth/wrong-password": "The email or password is not correct. Please try again, or tap “Forgot?” to reset your password.",
  "auth/invalid-credential": "The email or password is not correct. Please try again, or tap “Forgot?” to reset your password.",
  "auth/invalid-login-credentials": "The email or password is not correct. Please try again, or tap “Forgot?” to reset your password.",
  "auth/user-not-found": "We couldn't find an account with that email. Check the spelling, or tap “Create account”.",
  "auth/too-many-requests": "Too many tries in a row. Please wait a few minutes, then try again.",
  "auth/network-request-failed": "No internet connection. Please check your connection and try again.",
  "auth/popup-blocked": "Your browser blocked the Google window. Please allow pop-ups for this site and try again.",
  "auth/account-exists-with-different-credential": "This email already has an account with a password. Sign in with your email and password instead.",
  "auth/operation-not-allowed": "This way of signing in is turned off right now. Please use another way or message us.",
  "auth/requires-recent-login": "For your safety, please sign out and sign in again, then try once more.",
  "permission-denied": "We couldn't finish setting up your account. Please check your name (no Admin, Team Leader or Moderator), then sign in again.",
  "unavailable": "We couldn't reach our server. Please check your internet connection and try again.",
};

/** A plain-language message for any sign-in / sign-up error. Never just "Error". */
export function friendlyAuthError(err: unknown, fallback = "Something went wrong. Please try again, or message us if it keeps happening."): string {
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code: unknown }).code) : "";
  if (code && BY_CODE[code]) return BY_CODE[code];
  const raw = err instanceof Error ? err.message : "";
  const m = raw.match(/\((auth\/[^)]+)\)/);
  if (m && BY_CODE[m[1]]) return BY_CODE[m[1]];
  const cleaned = raw.replace("Firebase: ", "").replace(/\(auth\/[^)]+\)\.?$/, "").replace(/^Error\.?$/, "").trim();
  // Our own plain sentences pass through; Firebase jargon doesn't.
  return cleaned && !/firebase|auth\/|insufficient permissions|^error/i.test(cleaned) ? cleaned : fallback;
}
