import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Firestore, Timestamp } from "firebase-admin/firestore";

export const OTP_COLLECTION = "otp_codes";
export const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
export const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_REQUESTS_PER_WINDOW = 5;
export const MAX_VERIFY_ATTEMPTS = 3;

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export interface OtpDocument {
  email: string;
  name: string;
  otpHash: string;
  salt: string;
  createdAt: Timestamp;
  expiresAt: Timestamp;
  lastSentAt: Timestamp;
  windowStart: Timestamp;
  requestCount: number;
  attempts: number;
  maxAttempts: number;
}

export class OtpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "OtpError";
    this.statusCode = statusCode;
  }
}

/** Normalizes and validates an email address. */
export function normalizeEmail(rawEmail: unknown): string {
  if (typeof rawEmail !== "string") {
    throw new OtpError(400, "Email address is required.");
  }
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw new OtpError(400, "Please enter a valid email address.");
  }
  return email;
}

/** Sanitizes a display name derived from input or email local-part. */
export function sanitizeName(rawName: unknown, email: string): string {
  if (typeof rawName === "string" && rawName.trim().length > 0) {
    return rawName.trim().slice(0, 80);
  }
  return email.split("@")[0].slice(0, 80);
}

/** Computes a deterministic Firestore document ID for a normalized email. */
export function emailDocId(email: string): string {
  return crypto.createHash("sha256").update(email).digest("hex");
}

/** Computes a salted SHA-256 hex digest for an OTP code. */
function hashOtp(otpCode: string, salt: string): string {
  return crypto
    .createHash("sha256")
    .update(`${salt}:${otpCode}`)
    .digest("hex");
}

/** Performs constant-time comparison of two hex digests. */
function verifyOtpHash(candidateOtp: string, salt: string, expectedHash: string): boolean {
  const candidateHash = hashOtp(candidateOtp, salt);
  const a = Buffer.from(candidateHash, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export interface OtpStoreAdapter {
  runTransaction<T>(fn: (tx: OtpTransaction) => Promise<T>): Promise<T>;
  deleteDoc(docId: string): Promise<void>;
}

export interface OtpTransaction {
  get(docId: string): Promise<OtpDocument | null>;
  set(docId: string, data: OtpDocument): void;
  update(docId: string, patch: Partial<OtpDocument>): void;
  delete(docId: string): void;
}

/** Production & Firestore Emulator adapter backed by Cloud Firestore. */
export function createFirestoreOtpAdapter(db: Firestore): OtpStoreAdapter {
  const col = db.collection(OTP_COLLECTION);
  return {
    async deleteDoc(docId: string): Promise<void> {
      await col.doc(docId).delete();
    },
    async runTransaction<T>(fn: (tx: OtpTransaction) => Promise<T>): Promise<T> {
      return db.runTransaction(async (fsTx) => {
        const tx: OtpTransaction = {
          async get(docId: string) {
            const snap = await fsTx.get(col.doc(docId));
            return snap.exists ? (snap.data() as OtpDocument) : null;
          },
          set(docId: string, data: OtpDocument) {
            fsTx.set(col.doc(docId), data);
          },
          update(docId: string, patch: Partial<OtpDocument>) {
            fsTx.update(col.doc(docId), patch);
          },
          delete(docId: string) {
            fsTx.delete(col.doc(docId));
          },
        };
        return fn(tx);
      });
    },
  };
}

/** Local file-backed emulator adapter shared across Functions worker processes when Java Firestore Emulator is unavailable. */
export function createLocalEmulatorOtpAdapter(
  filePath = path.join(os.tmpdir(), "neura_shield_emulator_otps.json")
): OtpStoreAdapter {
  type StoredDoc = Omit<OtpDocument, "createdAt" | "expiresAt" | "lastSentAt" | "windowStart"> & {
    createdAtMs: number;
    expiresAtMs: number;
    lastSentAtMs: number;
    windowStartMs: number;
  };

  function readAll(): Record<string, StoredDoc> {
    try {
      if (!fs.existsSync(filePath)) return {};
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, StoredDoc>;
    } catch {
      return {};
    }
  }

  function writeAll(data: Record<string, StoredDoc>): void {
    fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
  }

  function hydrate(raw: StoredDoc): OtpDocument {
    return {
      email: raw.email,
      name: raw.name,
      otpHash: raw.otpHash,
      salt: raw.salt,
      createdAt: Timestamp.fromMillis(raw.createdAtMs),
      expiresAt: Timestamp.fromMillis(raw.expiresAtMs),
      lastSentAt: Timestamp.fromMillis(raw.lastSentAtMs),
      windowStart: Timestamp.fromMillis(raw.windowStartMs),
      requestCount: raw.requestCount,
      attempts: raw.attempts,
      maxAttempts: raw.maxAttempts,
    };
  }

  function serialize(doc: OtpDocument): StoredDoc {
    return {
      email: doc.email,
      name: doc.name,
      otpHash: doc.otpHash,
      salt: doc.salt,
      createdAtMs: doc.createdAt.toMillis(),
      expiresAtMs: doc.expiresAt.toMillis(),
      lastSentAtMs: doc.lastSentAt.toMillis(),
      windowStartMs: doc.windowStart.toMillis(),
      requestCount: doc.requestCount,
      attempts: doc.attempts,
      maxAttempts: doc.maxAttempts,
    };
  }

  return {
    async deleteDoc(docId: string): Promise<void> {
      const store = readAll();
      delete store[docId];
      writeAll(store);
    },
    async runTransaction<T>(fn: (tx: OtpTransaction) => Promise<T>): Promise<T> {
      const store = readAll();
      const tx: OtpTransaction = {
        async get(docId: string) {
          return store[docId] ? hydrate(store[docId]) : null;
        },
        set(docId: string, data: OtpDocument) {
          store[docId] = serialize(data);
        },
        update(docId: string, patch: Partial<OtpDocument>) {
          const prev = store[docId];
          if (prev) {
            store[docId] = serialize({ ...hydrate(prev), ...patch });
          }
        },
        delete(docId: string) {
          delete store[docId];
        },
      };
      const result = await fn(tx);
      writeAll(store);
      return result;
    },
  };
}

function toAdapter(store: Firestore | OtpStoreAdapter): OtpStoreAdapter {
  return "runTransaction" in store && "deleteDoc" in store
    ? (store as OtpStoreAdapter)
    : createFirestoreOtpAdapter(store as Firestore);
}

/**
 * Generates a cryptographically random 6-digit numeric OTP, enforces per-email
 * cooldown and sliding-window rate limits, and stores the salted hash temporarily.
 */
export async function createAndStoreOtp(
  store: Firestore | OtpStoreAdapter,
  email: string,
  name: string
): Promise<{ otpCode: string; expiresInSeconds: number }> {
  const adapter = toAdapter(store);
  const docId = emailDocId(email);
  const otpCode = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString("hex");
  const otpHash = hashOtp(otpCode, salt);
  const nowMs = Date.now();

  await adapter.runTransaction(async (tx) => {
    const existing = await tx.get(docId);
    let requestCount = 1;
    let windowStartMs = nowMs;

    if (existing) {
      const lastSentMs = existing.lastSentAt?.toMillis() ?? 0;
      const prevWindowStartMs = existing.windowStart?.toMillis() ?? 0;

      if (nowMs - lastSentMs < RESEND_COOLDOWN_MS) {
        const waitSeconds = Math.ceil((RESEND_COOLDOWN_MS - (nowMs - lastSentMs)) / 1000);
        throw new OtpError(
          429,
          `Please wait ${waitSeconds}s before requesting another verification code.`
        );
      }

      if (nowMs - prevWindowStartMs < RATE_LIMIT_WINDOW_MS) {
        windowStartMs = prevWindowStartMs;
        requestCount = (existing.requestCount ?? 0) + 1;
        if (requestCount > MAX_REQUESTS_PER_WINDOW) {
          throw new OtpError(
            429,
            "Too many OTP requests for this email. Please try again in 15 minutes."
          );
        }
      }
    }

    const record: OtpDocument = {
      email,
      name,
      otpHash,
      salt,
      createdAt: Timestamp.fromMillis(nowMs),
      expiresAt: Timestamp.fromMillis(nowMs + OTP_EXPIRY_MS),
      lastSentAt: Timestamp.fromMillis(nowMs),
      windowStart: Timestamp.fromMillis(windowStartMs),
      requestCount,
      attempts: 0,
      maxAttempts: MAX_VERIFY_ATTEMPTS,
    };

    tx.set(docId, record);
  });

  return { otpCode, expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000) };
}

/** Removes the active OTP hash if email delivery failed so the user is not locked out. */
export async function clearStoredOtp(
  store: Firestore | OtpStoreAdapter,
  email: string
): Promise<void> {
  await toAdapter(store).deleteDoc(emailDocId(email));
}

/**
 * Validates the submitted 6-digit OTP against the temporary stored record.
 * Enforces expiry, attempt throttling, constant-time hash comparison, and single-use deletion.
 */
export async function verifyAndConsumeOtp(
  store: Firestore | OtpStoreAdapter,
  email: string,
  rawOtp: unknown
): Promise<{ email: string; name: string }> {
  if (typeof rawOtp !== "string" || !/^\d{6}$/.test(rawOtp.trim())) {
    throw new OtpError(400, "Please enter a valid 6-digit numeric verification code.");
  }

  const candidateOtp = rawOtp.trim();
  const adapter = toAdapter(store);
  const docId = emailDocId(email);
  const nowMs = Date.now();

  let failureError: OtpError | null = null;
  let verifiedName = email.split("@")[0];

  await adapter.runTransaction(async (tx) => {
    const record = await tx.get(docId);
    if (!record) {
      failureError = new OtpError(
        400,
        "No active verification code found for this email. Please request a new code."
      );
      return;
    }

    if (nowMs > record.expiresAt.toMillis()) {
      tx.delete(docId);
      failureError = new OtpError(
        400,
        "Verification code has expired (10-minute limit). Please request a fresh code."
      );
      return;
    }

    if (record.attempts >= record.maxAttempts) {
      tx.delete(docId);
      failureError = new OtpError(
        429,
        "Maximum incorrect attempts exceeded. This code has been revoked. Please request a new code."
      );
      return;
    }

    const isMatch = verifyOtpHash(candidateOtp, record.salt, record.otpHash);
    if (!isMatch) {
      const nextAttempts = record.attempts + 1;
      const remaining = record.maxAttempts - nextAttempts;
      if (remaining <= 0) {
        tx.delete(docId);
        failureError = new OtpError(
          429,
          "Incorrect code. Maximum attempts exceeded and this code has been revoked."
        );
      } else {
        tx.update(docId, { attempts: nextAttempts });
        failureError = new OtpError(
          400,
          `Incorrect verification code. ${remaining} attempt(s) remaining.`
        );
      }
      return;
    }

    // Single-use invalidation on successful match
    verifiedName = record.name || verifiedName;
    tx.delete(docId);
  });

  if (failureError) {
    throw failureError;
  }

  return { email, name: verifiedName };
}
