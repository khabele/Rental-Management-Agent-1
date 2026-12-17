// Optional email delivery. Configure SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/SMTP_FROM to enable.
// Without SMTP, messages are written to the server log (and links are shown on screen in development only).
import nodemailer, { type Transporter } from 'nodemailer';

let transport: Transporter | null = null;

export function emailConfigured() {
  return Boolean(process.env.SMTP_HOST);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (!emailConfigured()) {
    console.log(`[email not configured] To: ${to}\nSubject: ${subject}\n${text}\n`);
    return false;
  }
  transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  await transport.sendMail({ from: process.env.SMTP_FROM || 'TaxPilot SA <no-reply@localhost>', to, subject, text });
  return true;
}

/** Show one-time links on screen only outside production (so a stranger can never reset someone else's password). */
export function showLinksOnScreen() {
  return process.env.NODE_ENV !== 'production';
}
