"use client";

import { collection, getDocs, type Firestore } from "firebase/firestore";
import { deleteObject, getDownloadURL, ref as storageRef, uploadBytes } from "firebase/storage";
import { getFirebase } from "@/lib/firebase";

/**
 * Manual activation records (admins only): who activated a placement by hand and
 * the optional proof of payment. Pictures live in Storage manual-proofs/{userId}/.
 */
export type ManualMethod = "gcash" | "bank" | "cash" | "other";
export const MANUAL_METHOD_LABEL: Record<ManualMethod, string> = { gcash: "GCash", bank: "Bank", cash: "Cash", other: "Other" };
export type ManualProofInput = { paths: string[]; method: ManualMethod | ""; ref: string; note: string };
export type ManualActivation = {
  placementId: string;
  userId: string;
  amount: number;
  by: string;
  at: number;
  paths: string[];
  method: ManualMethod | "";
  ref: string;
  note: string;
};

export const MAX_PROOF_PICTURES = 3;
const MAX_BYTES = 10 * 1024 * 1024;

/** Upload one proof picture for a member; returns its Storage path. */
export async function uploadManualProof(userId: string, file: File): Promise<string> {
  const { storage } = getFirebase();
  if (!storage) throw new Error("Not connected");
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Use a PNG, JPG or WebP picture.");
  if (file.size >= MAX_BYTES) throw new Error("Each picture must be under 10 MB.");
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const path = `manual-proofs/${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await uploadBytes(storageRef(storage, path), file, { contentType: file.type });
  return path;
}

/** Remove pictures that were uploaded but not used (the activation failed). */
export async function deleteManualProofs(paths: string[]): Promise<void> {
  const { storage } = getFirebase();
  if (!storage) return;
  await Promise.all(paths.map((p) => deleteObject(storageRef(storage, p)).catch(() => undefined)));
}

export async function manualProofUrl(path: string): Promise<string> {
  const { storage } = getFirebase();
  if (!storage) throw new Error("Not connected");
  return getDownloadURL(storageRef(storage, path));
}

/** Every manual activation record, keyed by placement id. */
export async function listManualActivations(db: Firestore): Promise<Map<string, ManualActivation>> {
  const snap = await getDocs(collection(db, "manual_activations"));
  return new Map(snap.docs.map((d) => {
    const x = d.data() as Partial<ManualActivation>;
    return [d.id, { placementId: d.id, userId: String(x.userId ?? ""), amount: Number(x.amount) || 0, by: String(x.by ?? ""), at: Number(x.at) || 0, paths: Array.isArray(x.paths) ? x.paths : [], method: (x.method ?? "") as ManualMethod | "", ref: String(x.ref ?? ""), note: String(x.note ?? "") }];
  }));
}
