"use client";

import {
  deleteObject,
  getDownloadURL,
  ref as storageRef,
  uploadBytes,
  type FirebaseStorage,
} from "firebase/storage";
import { MAX_QR_BYTES, type PaymentMethodId } from "./settings";
import { ERR, friendlyError } from "@/lib/errors";

export type UploadedQr = {
  url: string;
  path: string;
};

/**
 * Turn a Firebase Storage failure into an actionable message. Most "can't
 * upload" cases are a 403 from Storage rules (not signed in as admin) or from
 * App Check being *enforced* on Cloud Storage while the client sends no token.
 */
export function describeStorageError(e: unknown): string {
  // the details stay in the console for us; the screen gets a plain sentence
  console.warn("upload failed", e);
  const code = String((e as { code?: string })?.code ?? "").toLowerCase();
  const msg = e instanceof Error ? e.message : String(e);
  const hay = `${code} ${msg}`.toLowerCase();
  if (hay.includes("canceled") || hay.includes("cancelled")) return ERR.cancelled;
  if (hay.includes("unauthenticated")) return ERR.signIn;
  if (hay.includes("retry-limit") || hay.includes("network")) return ERR.offline;
  if (hay.includes("quota")) return "Sending files is paused right now. Please try again later.";
  if (hay.includes("unauthorized") || hay.includes("403") || hay.includes("permission") || hay.includes("app-check") || hay.includes("appcheck")) return ERR.upload;
  return friendlyError(e, "That file couldn't be sent. Please try again.");
}

const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];

/** Upload a QR image for a payment method. Returns the download URL + storage path. */
export async function uploadPaymentMethodQr(
  storage: FirebaseStorage,
  method: PaymentMethodId,
  file: File
): Promise<UploadedQr> {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    throw new Error("QR must be a PNG, JPG, WebP, or GIF image");
  }
  if (file.size > MAX_QR_BYTES) {
    throw new Error(`QR image too large (max ${MAX_QR_BYTES / 1024 / 1024} MB)`);
  }
  const ext = (file.name.split(".").pop() || "png").toLowerCase();
  const path = `payment-methods/${method}-${Date.now()}.${ext}`;
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file, { contentType: file.type });
  const url = await getDownloadURL(ref);
  return { url, path };
}

/** Delete a previously uploaded QR. Safe to call with an undefined/missing path. */
export async function deletePaymentMethodQr(
  storage: FirebaseStorage,
  path: string | undefined
): Promise<void> {
  if (!path) return;
  try {
    await deleteObject(storageRef(storage, path));
  } catch {
    // file may already be gone — ignore
  }
}

// Keep in step with storage.rules (/fish and /rewards).
const MAX_GAME_IMAGE_BYTES: Record<"fish" | "rewards", number> = {
  fish: 2 * 1024 * 1024,
  rewards: 5 * 1024 * 1024,
};

/** Upload a fish or reward image under /fish/* or /rewards/*. Admin-only per rules. */
export async function uploadGameImage(
  storage: FirebaseStorage,
  folder: "fish" | "rewards",
  file: File
): Promise<UploadedQr> {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    throw new Error("Image must be a PNG, JPG, WebP, or GIF");
  }
  const max = MAX_GAME_IMAGE_BYTES[folder];
  if (file.size > max) {
    throw new Error(`Image too large (max ${max / 1024 / 1024} MB)`);
  }
  const ext = (file.name.split(".").pop() || "png").toLowerCase();
  const path = `${folder}/${Date.now()}.${ext}`;
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file, { contentType: file.type });
  const url = await getDownloadURL(ref);
  return { url, path };
}

const MAX_ASSET_BYTES = 25 * 1024 * 1024; // 25 MB — allows short video/audio loops

/**
 * Upload a game skin asset (image, video, or audio) under /game-assets/*.
 * Admin-only per Storage rules.
 */
export async function uploadGameAsset(
  storage: FirebaseStorage,
  file: File
): Promise<UploadedQr> {
  const ok =
    file.type.startsWith("image/") ||
    file.type.startsWith("video/") ||
    file.type.startsWith("audio/");
  if (!ok) throw new Error("Must be an image, video, or audio file");
  if (file.size > MAX_ASSET_BYTES) {
    throw new Error(`File too large (max ${MAX_ASSET_BYTES / 1024 / 1024} MB)`);
  }
  const ext = (file.name.split(".").pop() || "bin").toLowerCase();
  const path = `game-assets/${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file, { contentType: file.type });
  const url = await getDownloadURL(ref);
  return { url, path };
}

/** Default when the admin hasn't set one (Admin › Settings › Payment methods). */
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

/**
 * Upload a top-up payment receipt under /receipts/{userId}/{timestamp}.{ext}.
 * Path is namespaced by userId so Storage rules can enforce ownership.
 */
export async function uploadReceipt(
  storage: FirebaseStorage,
  userId: string,
  file: File,
  /** The admin-set limit (receiptLimitMB); the Storage rule enforces the same. */
  maxBytes: number = MAX_RECEIPT_BYTES,
): Promise<UploadedQr> {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    throw new Error("Receipt must be a PNG, JPG, WebP, or GIF image");
  }
  if (file.size > maxBytes) {
    throw new Error(`Receipt too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)`);
  }
  const ext = (file.name.split(".").pop() || "png").toLowerCase();
  const path = `receipts/${userId}/${Date.now()}.${ext}`;
  const ref = storageRef(storage, path);
  await uploadBytes(ref, file, { contentType: file.type });
  const url = await getDownloadURL(ref);
  return { url, path };
}
