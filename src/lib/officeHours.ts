// Office hours maths (Philippine time). Pure: shared word-for-word with functions/src/officeHoursCore.ts.
export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const DAY_KEYS: DayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const DAY_LABEL: Record<DayKey, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
export type DayHours = { open: boolean; start: string; end: string };
export type OfficeHoursConfig = {
  /** Send the automatic reply outside office hours. */
  enabled: boolean;
  /** Show "Back tomorrow at 9:00 AM" / "Online now" in the member's Admin chat. */
  showHours: boolean;
  days: Record<DayKey, DayHours>;
  /** Whole days closed (YYYY-MM-DD, Manila). */
  closed: string[];
  text: string;
};
export const DEFAULT_OFFICE_HOURS_TEXT =
  "Hi {name}! 😊 Thank you so much for reaching out to Investure Capital.\n\nOur support team is offline right now, but your message is safe with us. We'll get back to you {opens}.\n\nWishing you a wonderful day ahead! 💙";
const DEFAULT_DAY: DayHours = { open: true, start: "09:00", end: "18:00" };
export const DEFAULT_OFFICE_HOURS: OfficeHoursConfig = {
  enabled: false,
  showHours: true,
  days: { mon: DEFAULT_DAY, tue: DEFAULT_DAY, wed: DEFAULT_DAY, thu: DEFAULT_DAY, fri: DEFAULT_DAY, sat: DEFAULT_DAY, sun: DEFAULT_DAY },
  closed: [],
  text: DEFAULT_OFFICE_HOURS_TEXT,
};

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const minutesOf = (hm: string) => (HM.test(hm) ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) : -1);

export function officeHoursOf(raw: unknown): OfficeHoursConfig {
  const c = (raw ?? {}) as Partial<Record<keyof OfficeHoursConfig, unknown>>;
  const d = (c.days ?? {}) as Partial<Record<DayKey, Partial<DayHours>>>;
  const days = {} as Record<DayKey, DayHours>;
  for (const k of DAY_KEYS) {
    const x = d[k] ?? {};
    const start = typeof x.start === "string" && HM.test(x.start) ? x.start : DEFAULT_DAY.start;
    const end = typeof x.end === "string" && HM.test(x.end) ? x.end : DEFAULT_DAY.end;
    days[k] = { open: typeof x.open === "boolean" ? x.open : true, start, end: minutesOf(end) > minutesOf(start) ? end : DEFAULT_DAY.end };
  }
  return {
    enabled: c.enabled === true,
    showHours: c.showHours !== false,
    days,
    closed: Array.isArray(c.closed) ? c.closed.filter((x): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x)).slice(0, 60) : [],
    text: typeof c.text === "string" && c.text.trim() ? c.text.slice(0, 800) : DEFAULT_OFFICE_HOURS_TEXT,
  };
}

const MANILA = 8 * 3_600_000;
const DAY = 86_400_000;
/** Manila calendar date and minute of day for a moment. */
function manila(ms: number) {
  const d = new Date(ms + MANILA);
  const date = d.toISOString().slice(0, 10);
  const dow = DAY_KEYS[(d.getUTCDay() + 6) % 7];
  return { date, dow, minute: d.getUTCHours() * 60 + d.getUTCMinutes(), midnight: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - MANILA };
}
export function timeLabel(hm: string): string {
  const m = minutesOf(hm);
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}

export type OfficeStatus =
  | { open: true; closesAt: number; closesLabel: string }
  | { open: false; opensAt: number | null; opensLabel: string; when: "today" | "tomorrow" | "later" ; dayName: string };

/** Open right now? If not, when do we open next (skips closed dates; looks 2 weeks ahead). */
export function officeStatus(cfg: OfficeHoursConfig, now: number): OfficeStatus {
  const t = manila(now);
  const today = cfg.days[t.dow];
  if (today.open && !cfg.closed.includes(t.date) && t.minute >= minutesOf(today.start) && t.minute < minutesOf(today.end)) {
    return { open: true, closesAt: t.midnight + minutesOf(today.end) * 60_000, closesLabel: timeLabel(today.end) };
  }
  for (let i = 0; i <= 14; i++) {
    const m = manila(t.midnight + i * DAY + 12 * 3_600_000); // noon of that Manila day
    const h = cfg.days[m.dow];
    if (!h.open || cfg.closed.includes(m.date)) continue;
    const at = m.midnight + minutesOf(h.start) * 60_000;
    if (at <= now) continue;
    return { open: false, opensAt: at, opensLabel: timeLabel(h.start), when: i === 0 ? "today" : i === 1 ? "tomorrow" : "later", dayName: DAY_LABEL[m.dow] };
  }
  return { open: false, opensAt: null, opensLabel: "", when: "later", dayName: "" };
}

/** "later today from 9:00 AM" / "tomorrow from 9:00 AM" / "on Monday from 9:00 AM" / "as soon as we're back". */
export function opensPhrase(s: OfficeStatus): string {
  if (s.open) return "shortly";
  if (s.opensAt === null) return "as soon as we're back";
  return s.when === "today" ? `later today from ${s.opensLabel}` : s.when === "tomorrow" ? `tomorrow from ${s.opensLabel}` : `on ${s.dayName} from ${s.opensLabel}`;
}

/** "every day, 9:00 AM–6:00 PM" or "Mon 9:00 AM–6:00 PM, Tue …". */
export function hoursSummary(cfg: OfficeHoursConfig): string {
  const open = DAY_KEYS.filter((k) => cfg.days[k].open);
  if (open.length === 0) return "";
  const same = open.every((k) => cfg.days[k].start === cfg.days[open[0]].start && cfg.days[k].end === cfg.days[open[0]].end);
  if (same && open.length === 7) return `every day, ${timeLabel(cfg.days.mon.start)}–${timeLabel(cfg.days.mon.end)}`;
  return open.map((k) => `${DAY_LABEL[k].slice(0, 3)} ${timeLabel(cfg.days[k].start)}–${timeLabel(cfg.days[k].end)}`).join(", ");
}
