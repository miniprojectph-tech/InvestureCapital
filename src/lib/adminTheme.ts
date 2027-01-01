"use client";

/**
 * Admin Day / Night mode. Only admin pages can be Day: the choice is kept on this
 * device (localStorage "adminTheme") and put on <html data-theme="day"> while an
 * admin page is open. Members' pages are always Night. Default: Night.
 */
import { useEffect, useSyncExternalStore } from "react";

export type AdminTheme = "day" | "night";
const KEY = "adminTheme";
const listeners = new Set<() => void>();

function read(): AdminTheme {
  try { return window.localStorage.getItem(KEY) === "day" ? "day" : "night"; } catch { return "night"; }
}
function apply(t: AdminTheme) {
  const el = document.documentElement;
  if (t === "day") el.setAttribute("data-theme", "day"); else el.removeAttribute("data-theme");
}
function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) l(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(l); window.removeEventListener("storage", onStorage); };
}

export function setAdminTheme(t: AdminTheme) {
  try { window.localStorage.setItem(KEY, t); } catch { /* private mode: this visit only */ }
  apply(t);
  listeners.forEach((l) => l());
}

export function useAdminTheme(): AdminTheme {
  return useSyncExternalStore(subscribe, read, () => "night");
}

/** Admin layout: shows the admin's choice, and goes back to Night when they leave the admin pages. */
export function useApplyAdminTheme() {
  const t = useAdminTheme();
  useEffect(() => {
    apply(t);
    return () => { document.documentElement.removeAttribute("data-theme"); };
  }, [t]);
}
