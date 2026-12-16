import nodemailer from "nodemailer";

export interface SmtpSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
}

/** Escapes HTML special characters for safe interpolation inside email templates. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Dispatches the 6-digit verification code via SMTP using Nodemailer.
 */
export async function sendOtpEmail(
  smtp: SmtpSettings,
  recipientEmail: string,
  recipientName: string,
  otpCode: string
): Promise<void> {
  const cleanPass = smtp.pass.replace(/\s+/g, "").trim();
  if (!smtp.user || !cleanPass) {
    throw new Error("SMTP credentials (SMTP_USER / SMTP_PASS) are not configured.");
  }

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    auth: {
      user: smtp.user,
      pass: cleanPass,
    },
  });

  const safeName = escapeHtml(recipientName);
  const safeCode = escapeHtml(otpCode);

  const html = `
    <div style="font-family: Arial, sans-serif; background-color: #07090e; color: #f8fafc; padding: 25px; border-radius: 12px; max-width: 500px; border: 1px solid #38bdf8;">
      <h2 style="color: #38bdf8; margin-top: 0;">NEURA-SHIELD AI Security Clearance</h2>
      <p>Hello <strong>${safeName}</strong>,</p>
      <p>Your one-time verification code to access the <strong>NEURA-SHIELD AI Live Threat Intelligence Scanner</strong> is:</p>
      <div style="background: #0d121f; border: 2px dashed #38bdf8; padding: 15px; text-align: center; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #38bdf8; border-radius: 8px; margin: 20px 0;">
        ${safeCode}
      </div>
      <p style="color: #94a3b8; font-size: 13px;">This verification code expires in 10 minutes. Up to 3 verification attempts are permitted.</p>
      <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.1); margin: 20px 0;" />
      <p style="color: #64748b; font-size: 11px;">M. Charan Teja &mdash; Portfolio Live Demo Firebase Authentication</p>
    </div>
  `;

  const text = [
    `NEURA-SHIELD AI Security Clearance`,
    ``,
    `Hello ${recipientName},`,
    `Your 6-digit verification code is: ${otpCode}`,
    `This code expires in 10 minutes (max 3 attempts).`,
  ].join("\n");

  await transporter.sendMail({
    from: `NEURA-SHIELD AI Security <${smtp.user}>`,
    to: recipientEmail,
    subject: `[NEURA-SHIELD AI] Your Verification Code: ${otpCode}`,
    text,
    html,
  });
}
