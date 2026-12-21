"use client";

import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { collection, getDocs, query, where } from "firebase/firestore";
import { getFirebase } from "@/lib/firebase";

export type TeamAdmin = { uid: string; name: string; email: string; photo: string | null; owner: boolean; since: number | null; lastSignIn: number | null };
export type FormerAdmin = { uid: string; name: string; email: string; removedAt: number | null };
export type AdminTeam = { me: { uid: string; owner: boolean }; admins: TeamAdmin[]; former: FormerAdmin[] };
export type ActivityRow = { id: string; at: number; by: string; what: string; member: string };

function fns() {
  const { functions } = getFirebase();
  if (!functions) throw new Error("Not connected. Please refresh.");
  return functions;
}
export async function loadAdminTeam(): Promise<AdminTeam> {
  return (await httpsCallable<unknown, AdminTeam>(fns(), "adminTeamList")({})).data;
}
export async function setAdminAccess(uid: string, admin: boolean): Promise<void> {
  await httpsCallable<{ uid: string; admin: boolean }, { ok: boolean }>(fns(), "adminTeamSet")({ uid, admin });
}
export async function loadAdminActivity(): Promise<{ rows: ActivityRow[]; names: Record<string, string> }> {
  return (await httpsCallable<unknown, { rows: ActivityRow[]; names: Record<string, string> }>(fns(), "adminActivity")({})).data;
}

/** uid → name of everyone who is or was an admin (for "Approved by …" lines). */
let cache: Map<string, string> | null = null;
export function useAdminNames(): Map<string, string> {
  const [names, setNames] = useState<Map<string, string>>(() => cache ?? new Map());
  useEffect(() => {
    if (cache) return;
    const { db } = getFirebase();
    if (!db) return;
    Promise.all([
      getDocs(query(collection(db, "users"), where("isAdmin", "==", true))),
      getDocs(query(collection(db, "users"), where("adminSince", ">", 0))),
    ]).then(([a, b]) => {
      const m = new Map<string, string>();
      for (const d of [...a.docs, ...b.docs]) {
        const p = (d.data().profile ?? {}) as { name?: string; email?: string };
        m.set(d.id, String(p.name || p.email || "Admin"));
      }
      cache = m;
      setNames(m);
    }).catch(() => {});
  }, []);
  return names;
}
export const firstWord = (n: string | undefined) => (n ? n.trim().split(/\s+/)[0] : "");
