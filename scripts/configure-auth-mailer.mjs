#!/usr/bin/env node
/**
 * Point Supabase Auth at a mail server you already own, so StudioForge can email sign-in codes.
 *
 * Supabase is the login service; your existing mailbox is the mail carrier. This script sets the
 * SMTP connection through Supabase's Management API, raises the project email limit to 30/hour,
 * sets a one-hour code expiry, and makes sure both the Magic Link and Confirm signup templates
 * contain {{ .Token }} so the email shows a code instead of only a link.
 *
 * No new email-provider account is needed: Gmail, Outlook, Yahoo and iCloud all work with an
 * app password, and nothing is sent anywhere except the addresses that request a code.
 *
 * Credentials are read from auth-mailer.env (gitignored) or from the environment. They are never
 * printed. Use a Supabase personal access token and revoke it after setup, or a fine-grained token
 * with auth_config_read, auth_config_write, and project_admin_write.
 *
 * Usage:
 *   node scripts/configure-auth-mailer.mjs
 *   node scripts/configure-auth-mailer.mjs --check
 *   node scripts/configure-auth-mailer.mjs --test you@example.com
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, "auth-mailer.env");
const API = "https://api.supabase.com/v1";
const DEFAULT_PROJECT_REF = "ednggklylktsbrnccjyh";
const DEFAULT_RATE_LIMIT = 30;
const DEFAULT_OTP_EXPIRY = 3600;
const SUBJECT = "Your StudioForge sign-in code";
const CODE_TOKEN = "{{ .Token }}";

const PRESETS = {
  gmail: { host: "smtp.gmail.com", port: "587", label: "Gmail", dailyCap: 500 },
  workspace: { host: "smtp.gmail.com", port: "587", label: "Google Workspace", dailyCap: 2000 },
  outlook: { host: "smtp-mail.outlook.com", port: "587", label: "Outlook" },
  yahoo: { host: "smtp.mail.yahoo.com", port: "587", label: "Yahoo Mail" },
  icloud: { host: "smtp.mail.me.com", port: "587", label: "iCloud Mail" },
  brevo: { host: "smtp-relay.brevo.com", port: "587", label: "Brevo" },
  custom: { host: "", port: "587", label: "custom" },
};

function loadEnv(file) {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    if (!key || key in process.env) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return true;
}

function clean(value) {
  return String(value ?? "")
    .replace(/[A-Za-z0-9_-]{28,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const HELP = `
Point Supabase Auth at a mail server you already own, so StudioForge can email sign-in codes.

  node scripts/configure-auth-mailer.mjs            apply SMTP and templates
  node scripts/configure-auth-mailer.mjs --check    read current config, change nothing
  node scripts/configure-auth-mailer.mjs --test EMAIL
                                                    send a real test code and exit

Credentials are read from auth-mailer.env (gitignored) or the environment:
  SUPABASE_ACCESS_TOKEN   Supabase personal access token (or fine-grained auth_config_read/write + project_admin_write)
  MAIL_PROVIDER           gmail | workspace | outlook | yahoo | icloud | brevo | custom
                          (default: custom when MAIL_SMTP_HOST is set)
  MAIL_SMTP_HOST          optional for a preset, required for custom
  MAIL_SMTP_PORT          optional, defaults to the preset port or 587
  MAIL_SMTP_USER          mailbox login you already use
  MAIL_SMTP_PASS          app password for that mailbox (not your normal login password)
  MAIL_SENDER_EMAIL       optional for gmail/workspace/outlook/yahoo/icloud (defaults to MAIL_SMTP_USER)
  MAIL_SENDER_NAME        optional, defaults to StudioForge

  SUPABASE_PROJECT_REF    optional, defaults to ${DEFAULT_PROJECT_REF}
  SUPABASE_EMAIL_RATE_LIMIT optional, defaults to ${DEFAULT_RATE_LIMIT}
  SUPABASE_OTP_EXPIRY     optional seconds, defaults to ${DEFAULT_OTP_EXPIRY}
`;

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(HELP.trim());
  process.exit(0);
}

const CHECK_ONLY = process.argv.includes("--check");
const testIndex = process.argv.indexOf("--test");
const TEST_EMAIL = testIndex >= 0 ? (process.argv[testIndex + 1] || "").trim() : "";
if (testIndex >= 0 && !TEST_EMAIL) fail("--test needs an email address.");

const loadedFile = loadEnv(ENV_FILE);
const token = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
const projectRef = (process.env.SUPABASE_PROJECT_REF || DEFAULT_PROJECT_REF).trim();
const providerKey =
  (process.env.MAIL_PROVIDER || "").trim().toLowerCase() ||
  ((process.env.MAIL_SMTP_HOST || "").trim() ? "custom" : "");
const preset = PRESETS[providerKey];
const smtpHost = ((process.env.MAIL_SMTP_HOST || "").trim() || (preset ? preset.host : "")).trim();
const smtpPort = String(((process.env.MAIL_SMTP_PORT || "").trim() || (preset ? preset.port : "587")).trim());
const smtpUser = (process.env.MAIL_SMTP_USER || "").trim();
const smtpPass = (process.env.MAIL_SMTP_PASS || "").trim();
/** These providers only send as the signed-in mailbox, so the sender defaults to it. */
const SELF_SENDER = ["gmail", "workspace", "outlook", "yahoo", "icloud"];
let senderEmail = (process.env.MAIL_SENDER_EMAIL || "").trim();
if (!senderEmail && smtpUser && SELF_SENDER.includes(providerKey)) senderEmail = smtpUser;
const senderName = (process.env.MAIL_SENDER_NAME || "StudioForge").trim() || "StudioForge";
const rateLimit = Number(process.env.SUPABASE_EMAIL_RATE_LIMIT || DEFAULT_RATE_LIMIT);
const otpExpiry = Number(process.env.SUPABASE_OTP_EXPIRY || DEFAULT_OTP_EXPIRY);
/** Google shows app passwords in groups of four; the real password has no spaces. */
const smtpSecret = providerKey === "gmail" ? smtpPass.replace(/\s+/g, "") : smtpPass;

if (!CHECK_ONLY && providerKey && !preset) {
  fail(
    `MAIL_PROVIDER must be one of ${Object.keys(PRESETS).join(", ")} (got "${clean(providerKey)}").`,
  );
}

const missing = [];
if (!token) missing.push("SUPABASE_ACCESS_TOKEN");
if (!CHECK_ONLY) {
  if (!providerKey) missing.push("MAIL_PROVIDER");
  if (!smtpHost) missing.push("MAIL_SMTP_HOST");
  if (!smtpUser) missing.push("MAIL_SMTP_USER");
  if (!smtpSecret) missing.push("MAIL_SMTP_PASS");
  if (!senderEmail) missing.push("MAIL_SENDER_EMAIL");
}
if (missing.length > 0) {
  fail(
    `Missing ${missing.join(", ")}.\n` +
      (loadedFile
        ? `Fill ${missing.join(", ")} in ${ENV_FILE}, then run this again.`
        : `Copy auth-mailer.env.example to auth-mailer.env, fill in ${missing.join(", ")}, then run this again.`),
  );
}
if (!CHECK_ONLY && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
  fail("MAIL_SENDER_EMAIL is not a valid email address.");
}
if (!CHECK_ONLY && ["gmail", "workspace", "outlook", "yahoo", "icloud"].includes(providerKey)) {
  if (smtpUser.toLowerCase() !== senderEmail.toLowerCase()) {
    fail(
      `${preset.label} only lets you send as the mailbox you sign in with.\n` +
        `Set MAIL_SENDER_EMAIL to ${smtpUser || "the same address as MAIL_SMTP_USER"}.`,
    );
  }
}
if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 1000) {
  fail("SUPABASE_EMAIL_RATE_LIMIT must be a whole number between 1 and 1000.");
}
if (!Number.isInteger(otpExpiry) || otpExpiry < 60 || otpExpiry > 86400) {
  fail("SUPABASE_OTP_EXPIRY must be between 60 and 86400 seconds.");
}

async function api(pathname, init = {}) {
  const response = await fetch(`${API}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object"
        ? body.message || body.error_description || body.error || `HTTP ${response.status}`
        : body || `HTTP ${response.status}`;
    throw new Error(`Supabase API ${response.status}: ${clean(message)}`);
  }
  return body;
}

const CODE_BLOCK = `
  <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;margin:24px 0;padding:18px 20px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;text-align:center;">
    <p style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#374151;">Your StudioForge sign-in code:</p>
    <p style="margin:0;font-size:32px;font-weight:700;letter-spacing:8px;color:#111827;">${CODE_TOKEN}</p>
    <p style="margin:12px 0 0;font-size:13px;line-height:1.5;color:#6b7280;">This code expires in about an hour. If you didn't ask for it, you can ignore this email.</p>
  </div>
`;

const FULL_TEMPLATE = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f4f4f5;">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#111827;">
      <h1 style="margin:0 0 8px;font-size:22px;line-height:1.3;">Your StudioForge sign-in code</h1>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">Enter this code in StudioForge to finish signing in:</p>
      <div style="margin:0 0 20px;padding:18px 20px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;text-align:center;">
        <p style="margin:0;font-size:32px;font-weight:700;letter-spacing:8px;color:#111827;">${CODE_TOKEN}</p>
      </div>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#6b7280;">This code expires in about an hour. If you didn't ask for it, you can ignore this email.</p>
    </div>
  </body>
</html>
`;

const hasToken = (value) => /\{\{\s*\.Token\s*\}\}/.test(String(value || ""));

/** Keep an existing template's content, but guarantee the code is visible in it. */
function ensureCode(value) {
  const html = typeof value === "string" ? value : "";
  if (hasToken(html)) return html;
  if (!html.trim()) return FULL_TEMPLATE;
  const bodyEnd = html.search(/<\/body\s*>/i);
  if (bodyEnd >= 0) return `${html.slice(0, bodyEnd)}${CODE_BLOCK}${html.slice(bodyEnd)}`;
  return `${html}${CODE_BLOCK}`;
}

function publicSupabaseConfig() {
  const file = path.join(ROOT, "electron", "supabaseConfig.ts");
  const text = fs.readFileSync(file, "utf8");
  return {
    url: /SUPABASE_URL\s*=\s*"([^"]+)"/.exec(text)?.[1] || "",
    key: /SUPABASE_PUBLISHABLE_KEY\s*=\s*"([^"]+)"/.exec(text)?.[1] || "",
  };
}

async function sendTestCode(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("--test needs a valid email address.");
  const { url, key } = publicSupabaseConfig();
  if (!url || !key) fail("Could not read the public Supabase settings from electron/supabaseConfig.ts.");
  console.log(`\nRequesting a real sign-in code for ${email}...`);
  console.log("This may create a StudioForge account for that address. Codes expire after about an hour.");
  const response = await fetch(`${url}/auth/v1/otp`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ email, create_user: true, gotrue_meta_security: {} }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object"
        ? body.msg || body.message || body.error_description || body.error || `HTTP ${response.status}`
        : body || `HTTP ${response.status}`;
    fail(`Test email failed with ${response.status}: ${clean(message)}`);
  }
  console.log("Test code requested. Check the inbox and spam folder; then enter it in StudioForge.");
  console.log("If it does not arrive, check that the mailbox allows SMTP sign-in with an app password.");
}

console.log(
  `${CHECK_ONLY ? "Checking" : "Configuring"} Supabase project ${projectRef}` +
    `${loadedFile ? ` (credentials from ${path.basename(ENV_FILE)})` : " (credentials from the environment)"}...`,
);

let before;
try {
  before = await api(`/projects/${projectRef}/config/auth`);
} catch (error) {
  fail(
    `${error instanceof Error ? error.message : String(error)}\n` +
      "Check that the token is valid and has access to this project (auth_config_read for --check; auth_config_write + project_admin_write to apply).",
  );
}

const templateReady =
  hasToken(before.mailer_templates_magic_link_content) &&
  hasToken(before.mailer_templates_confirmation_content);
const currentRate = Number(before.rate_limit_email_sent);
const smtpReady =
  Boolean(before.smtp_host) &&
  Boolean(before.smtp_admin_email) &&
  Number.isFinite(currentRate) &&
  currentRate >= rateLimit;

console.log(`  SMTP host: ${before.smtp_host ? before.smtp_host : "(not set)"}`);
console.log(`  SMTP port: ${before.smtp_port ? before.smtp_port : "(not set)"}`);
console.log(`  Sender: ${before.smtp_admin_email ? before.smtp_admin_email : "(not set)"}`);
console.log(`  Email rate limit: ${Number.isFinite(currentRate) ? `${currentRate}/hour` : "(default)"}`);
console.log(`  Magic Link code: ${hasToken(before.mailer_templates_magic_link_content) ? "present" : "missing"}`);
console.log(`  Confirm signup code: ${hasToken(before.mailer_templates_confirmation_content) ? "present" : "missing"}`);

if (CHECK_ONLY) {
  const ready = smtpReady && templateReady;
  console.log(`\n${ready ? "A mail server and the sign-in templates are configured." : "A mail server or the sign-in templates are not fully configured yet."}`);
  if (TEST_EMAIL) await sendTestCode(TEST_EMAIL);
  process.exit(ready ? 0 : 1);
}

const patch = {
  smtp_host: smtpHost,
  smtp_port: smtpPort,
  smtp_user: smtpUser,
  smtp_pass: smtpSecret,
  smtp_admin_email: senderEmail,
  smtp_sender_name: senderName,
  smtp_max_frequency: 60,
  rate_limit_email_sent: rateLimit,
  mailer_otp_exp: otpExpiry,
  mailer_subjects_magic_link: SUBJECT,
  mailer_subjects_confirmation: SUBJECT,
  mailer_templates_magic_link_content: ensureCode(before.mailer_templates_magic_link_content),
  mailer_templates_confirmation_content: ensureCode(before.mailer_templates_confirmation_content),
};

console.log(
  `\nApplying ${preset ? preset.label : "custom"} SMTP, ${rateLimit}/hour email limit, one-hour codes, and templates...`,
);
try {
  await api(`/projects/${projectRef}/config/auth`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
} catch (error) {
  fail(
    `${error instanceof Error ? error.message : String(error)}\n` +
      "Nothing was changed if Supabase rejected the request. Check the token permissions and mail server details.",
  );
}

let after;
try {
  after = await api(`/projects/${projectRef}/config/auth`);
} catch (error) {
  fail(`SMTP was updated, but verification failed: ${error instanceof Error ? error.message : String(error)}`);
}

const checks = [
  ["SMTP host", after.smtp_host === smtpHost],
  ["SMTP port", String(after.smtp_port) === smtpPort],
  ["Sender address", after.smtp_admin_email === senderEmail],
  [`Email rate limit at least ${rateLimit}/hour`, Number(after.rate_limit_email_sent) >= rateLimit],
  ["Per-user resend interval 60 seconds", Number(after.smtp_max_frequency) === 60],
  ["Code expiry one hour", Number(after.mailer_otp_exp) === otpExpiry],
  ["Magic Link template has {{ .Token }}", hasToken(after.mailer_templates_magic_link_content)],
  ["Confirm signup template has {{ .Token }}", hasToken(after.mailer_templates_confirmation_content)],
];

console.log("");
for (const [label, ok] of checks) console.log(`  ${ok ? "OK" : "FAILED"}  ${label}`);
const allOk = checks.every(([, ok]) => ok);

console.log(
  allOk
    ? `\nMail is wired. Supabase can send up to ${rateLimit} auth emails/hour through ${smtpHost}:${smtpPort}.`
    : "\nSome settings did not verify. Re-run with --check, or set them in the Supabase dashboard.",
);
if (preset && preset.dailyCap) {
  console.log(
    `${preset.label} allows about ${preset.dailyCap} recipients/day, so that daily ceiling is the real limit` +
      ` (this ${rateLimit}/hour cap can only be used in bursts).`,
  );
}
console.log("Supabase's own servers send the codes, so no computer of yours has to be on.");
console.log("Next: request a sign-in code in StudioForge. Use --test EMAIL for a direct test.");

if (TEST_EMAIL) await sendTestCode(TEST_EMAIL);
if (!allOk) process.exitCode = 1;
