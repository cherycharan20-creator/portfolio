/**
 * NEURA-SHIELD AI - Free 24/7 Gmail OTP Web App (Google Apps Script)
 * ------------------------------------------------------------------
 * Deploy on https://script.google.com signed in as cherycharan20@gmail.com:
 *   1. Create a new project at https://script.google.com
 *   2. Paste this entire file into Code.gs and save.
 *   3. Click Deploy > New deployment > Type: Web app
 *      - Execute as: Me (cherycharan20@gmail.com)
 *      - Who has access: Anyone
 *   4. Authorize Gmail sending when prompted and copy the Web App URL (.../exec).
 *   5. Paste that URL into PUBLIC_OTP_WEBAPP_URL in neura-shield-demo.html.
 *
 * Security: Contains ZERO passwords or API keys. Stores only salted SHA-256
 * hashes in CacheService for 10 minutes with 30s cooldown & 5-attempt limit.
 */

var OTP_TTL_SECONDS = 600;
var COOLDOWN_SECONDS = 30;
var MAX_VERIFY_ATTEMPTS = 5;

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function sha256Hex(input) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    input,
    Utilities.Charset.UTF_8
  );
  return bytes.map(function (b) {
    var v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function handleSendOtp(email, name) {
  var cache = CacheService.getScriptCache();
  var emailKey = 'otp_' + sha256Hex(email);
  var cooldownKey = 'cd_' + sha256Hex(email);

  if (cache.get(cooldownKey)) {
    return jsonResponse({
      success: false,
      email_sent: false,
      statusCode: 429,
      message: 'Please wait 30 seconds before requesting another verification code.'
    });
  }

  // Generate random 6-digit numeric code (100000 - 999999)
  var otpCode = String(Math.floor(100000 + Math.random() * 900000));
  var salt = Utilities.getUuid().replace(/-/g, '');
  var otpHash = sha256Hex(salt + ':' + otpCode);

  var record = {
    email: email,
    name: name,
    otpHash: otpHash,
    salt: salt,
    attempts: 0,
    expiresAt: Date.now() + OTP_TTL_SECONDS * 1000
  };

  cache.put(emailKey, JSON.stringify(record), OTP_TTL_SECONDS);
  cache.put(cooldownKey, '1', COOLDOWN_SECONDS);

  var safeName = escapeHtml(name);
  var htmlBody =
    '<div style="font-family: Arial, sans-serif; background-color: #07090e; color: #f8fafc; padding: 25px; border-radius: 12px; max-width: 500px; border: 1px solid #38bdf8;">' +
      '<h2 style="color: #38bdf8; margin-top: 0;">NEURA-SHIELD AI Security Clearance</h2>' +
      '<p>Hello <strong>' + safeName + '</strong>,</p>' +
      '<p>Your one-time verification code to access the <strong>NEURA-SHIELD AI Live Threat Intelligence Scanner</strong> is:</p>' +
      '<div style="background: #0d121f; border: 2px dashed #38bdf8; padding: 15px; text-align: center; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #38bdf8; border-radius: 8px; margin: 20px 0;">' +
        otpCode +
      '</div>' +
      '<p style="color: #94a3b8; font-size: 13px;">This passcode is valid for 10 minutes (max ' + MAX_VERIFY_ATTEMPTS + ' attempts).</p>' +
      '<hr style="border: none; border-top: 1px solid rgba(255,255,255,0.1); margin: 20px 0;" />' +
      '<p style="color: #64748b; font-size: 11px;">M. Charan Teja &mdash; Portfolio Live Demo Security</p>' +
    '</div>';

  var textBody =
    'NEURA-SHIELD AI Security Clearance\n\n' +
    'Hello ' + name + ',\n' +
    'Your 6-digit verification code is: ' + otpCode + '\n\n' +
    'Valid for 10 minutes (max ' + MAX_VERIFY_ATTEMPTS + ' attempts).';

  MailApp.sendEmail({
    to: email,
    subject: '[NEURA-SHIELD AI] Your Verification Passcode: ' + otpCode,
    body: textBody,
    htmlBody: htmlBody,
    name: 'NEURA-SHIELD AI Security'
  });

  return jsonResponse({
    success: true,
    email_sent: true,
    email: email,
    message: 'Verification code dispatched from cherycharan20@gmail.com to ' + email + '.'
  });
}

function handleVerifyOtp(email, rawOtp) {
  var otp = String(rawOtp || '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(otp)) {
    return jsonResponse({
      success: false,
      statusCode: 400,
      message: 'Please enter a valid 6-digit verification code.'
    });
  }

  var cache = CacheService.getScriptCache();
  var emailKey = 'otp_' + sha256Hex(email);
  var cooldownKey = 'cd_' + sha256Hex(email);
  var raw = cache.get(emailKey);

  if (!raw) {
    return jsonResponse({
      success: false,
      statusCode: 400,
      message: 'No active verification session found. Please request a new code.'
    });
  }

  var record = JSON.parse(raw);
  if (Date.now() > record.expiresAt) {
    cache.remove(emailKey);
    return jsonResponse({
      success: false,
      statusCode: 400,
      message: 'Verification passcode has expired (10-minute limit). Please request a fresh code.'
    });
  }

  var candidateHash = sha256Hex(record.salt + ':' + otp);
  if (candidateHash !== record.otpHash) {
    record.attempts = (record.attempts || 0) + 1;
    var remaining = MAX_VERIFY_ATTEMPTS - record.attempts;
    if (remaining <= 0) {
      cache.remove(emailKey);
      cache.remove(cooldownKey);
      return jsonResponse({
        success: false,
        statusCode: 400,
        message: 'Incorrect passcode. Maximum attempts exceeded. This verification code has been revoked — please click Resend to get a fresh code.'
      });
    }
    var ttlLeft = Math.max(30, Math.floor((record.expiresAt - Date.now()) / 1000));
    cache.put(emailKey, JSON.stringify(record), ttlLeft);
    return jsonResponse({
      success: false,
      statusCode: 400,
      message: 'Incorrect verification passcode. ' + remaining + ' attempt(s) remaining.'
    });
  }

  cache.remove(emailKey);
  return jsonResponse({
    success: true,
    email: email,
    name: record.name || 'Evaluator',
    clearance: 'Level 3 - Enterprise AI Threat Intelligence',
    message: 'Identity verified successfully.'
  });
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(body.action || '').trim();
    var email = String(body.email || '').trim().toLowerCase();
    var name = String(body.name || email.split('@')[0] || 'Evaluator').trim().slice(0, 80);

    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
      return jsonResponse({
        success: false,
        statusCode: 400,
        message: 'Please enter a valid email address.'
      });
    }

    if (action === 'send-otp') {
      return handleSendOtp(email, name);
    }
    if (action === 'verify-otp') {
      return handleVerifyOtp(email, body.otp);
    }
    return jsonResponse({ success: false, statusCode: 400, message: 'Unknown action.' });
  } catch (err) {
    return jsonResponse({
      success: false,
      statusCode: 500,
      message: 'OTP service error: ' + err.message
    });
  }
}

function doGet() {
  return jsonResponse({ status: 'ok', service: 'NEURA-SHIELD AI Gmail OTP Web App' });
}
