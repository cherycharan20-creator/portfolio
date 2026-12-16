import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth, UserRecord } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { onRequest } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { logger } from "firebase-functions";
import {
  clearStoredOtp,
  createAndStoreOtp,
  createFirestoreOtpAdapter,
  createLocalEmulatorOtpAdapter,
  normalizeEmail,
  OtpError,
  OtpStoreAdapter,
  sanitizeName,
  verifyAndConsumeOtp,
} from "./otpService";
import { sendOtpEmail } from "./mailer";

if (getApps().length === 0) {
  initializeApp();
}

const adminAuth = getAuth();
const useLocalEmulatorFileStore =
  process.env.FUNCTIONS_EMULATOR === "true" && !process.env.FIRESTORE_EMULATOR_HOST;
const otpStore: OtpStoreAdapter = useLocalEmulatorFileStore
  ? createLocalEmulatorOtpAdapter()
  : createFirestoreOtpAdapter(getFirestore());

const smtpHostParam = defineString("SMTP_HOST", { default: "smtp.gmail.com" });
const smtpPortParam = defineString("SMTP_PORT", { default: "587" });
const smtpUserParam = defineString("SMTP_USER", { default: "cherycharan20@gmail.com" });
const smtpPassSecret = defineSecret("SMTP_PASS");

const CLEARANCE_LEVEL = "Level 3 - Enterprise AI Threat Intelligence";

interface JsonResponse {
  status(code: number): { json(body: unknown): void };
}

/** Sends a consistent JSON error response from an OtpError or unexpected exception. */
function handleEndpointError(res: JsonResponse, err: unknown): void {
  if (err instanceof OtpError) {
    res.status(err.statusCode).json({ success: false, message: err.message });
    return;
  }
  logger.error("Unhandled OTP Cloud Function error", err);
  res.status(500).json({
    success: false,
    message: "Internal authentication service error. Please try again.",
  });
}

/** Looks up or provisions a verified Firebase Auth user for the given email. */
async function ensureVerifiedFirebaseUser(email: string, name: string): Promise<UserRecord> {
  try {
    const existing = await adminAuth.getUserByEmail(email);
    if (!existing.emailVerified || (!existing.displayName && name)) {
      return await adminAuth.updateUser(existing.uid, {
        emailVerified: true,
        ...(existing.displayName ? {} : { displayName: name }),
      });
    }
    return existing;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "auth/user-not-found") {
      return await adminAuth.createUser({
        email,
        emailVerified: true,
        displayName: name,
      });
    }
    throw err;
  }
}

/**
 * Cloud Function 1: Generates a random 6-digit numeric OTP, stores its salted
 * hash temporarily in Firestore, and sends it to the user's email via SMTP.
 */
export const sendEmailOtp = onRequest(
  {
    region: "us-central1",
    cors: true,
    secrets: [smtpPassSecret],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ success: false, message: "Method not allowed. Use POST." });
      return;
    }

    let normalizedEmail = "";
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      normalizedEmail = normalizeEmail(body.email);
      const displayName = sanitizeName(body.name, normalizedEmail);

      const { otpCode, expiresInSeconds } = await createAndStoreOtp(
        otpStore,
        normalizedEmail,
        displayName
      );

      const smtpUser = process.env.SMTP_USER || smtpUserParam.value();
      const smtpPass = process.env.SMTP_PASS || smtpPassSecret.value();
      const smtpHost = process.env.SMTP_HOST || smtpHostParam.value();
      const smtpPort = Number(process.env.SMTP_PORT || smtpPortParam.value() || "587");

      try {
        await sendOtpEmail(
          { host: smtpHost, port: smtpPort, user: smtpUser, pass: smtpPass },
          normalizedEmail,
          displayName,
          otpCode
        );
      } catch (mailErr) {
        await clearStoredOtp(otpStore, normalizedEmail).catch(() => undefined);
        logger.error("Failed to dispatch OTP email", mailErr);
        res.status(502).json({
          success: false,
          email_sent: false,
          message: "Could not deliver verification email. Check SMTP configuration.",
        });
        return;
      }

      logger.info(`Email OTP dispatched to ${normalizedEmail}`);
      res.status(200).json({
        success: true,
        email_sent: true,
        email: normalizedEmail,
        expiresInSeconds,
        message: `Verification code sent to ${normalizedEmail}.`,
      });
    } catch (err) {
      handleEndpointError(res, err);
    }
  }
);

/**
 * Cloud Function 2: Validates the submitted OTP against the temporary Firestore
 * record and, upon success, authenticates the user via Firebase Admin SDK by
 * issuing a Firebase Custom Auth Token.
 */
export const verifyEmailOtp = onRequest(
  {
    region: "us-central1",
    cors: true,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ success: false, message: "Method not allowed. Use POST." });
      return;
    }

    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const normalizedEmail = normalizeEmail(body.email);
      const { name } = await verifyAndConsumeOtp(otpStore, normalizedEmail, body.otp);

      const userRecord = await ensureVerifiedFirebaseUser(normalizedEmail, name);
      const customToken = await adminAuth.createCustomToken(userRecord.uid, {
        email: normalizedEmail,
        verifiedVia: "email_otp",
        clearance: CLEARANCE_LEVEL,
      });

      logger.info(`Email OTP verified and custom token minted for UID ${userRecord.uid}`);
      res.status(200).json({
        success: true,
        customToken,
        uid: userRecord.uid,
        email: userRecord.email || normalizedEmail,
        displayName: userRecord.displayName || name,
        clearance: CLEARANCE_LEVEL,
        message: "Identity verified. Firebase custom token issued.",
      });
    } catch (err) {
      handleEndpointError(res, err);
    }
  }
);
