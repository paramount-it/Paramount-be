import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../http/ApiError.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export const mailConfigured = () => Boolean(env.SMTP_USER && env.SMTP_PASS);

let transport: Transporter | null = null;
const getTransport = () => {
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    // Sign-in waits on this send; nodemailer's defaults (2 min connect) hang the login when SMTP is blocked.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transport;
};

async function smtpSend(msg: MailMessage) {
  if (!mailConfigured()) {
    if (env.isProd) throw ApiError.unavailable('Email is not set up on the server. Contact your administrator.');
    logger.warn({ to: msg.to, subject: msg.subject, text: msg.text }, 'SMTP not configured — email printed instead of sent');
    return;
  }
  const started = Date.now();
  try {
    await getTransport().sendMail({ from: env.MAIL_FROM || `Paramount ERP <${env.SMTP_USER}>`, ...msg });
    const ms = Date.now() - started;
    if (ms > 3000) logger.warn({ ms, host: env.SMTP_HOST }, 'Slow email send');
  } catch (err) {
    logger.error({ err, to: msg.to, host: env.SMTP_HOST, port: env.SMTP_PORT, ms: Date.now() - started }, 'Email send failed');
    throw ApiError.unavailable('We could not send the email right now. Please try again in a minute.');
  }
}

/** Swappable so tests can capture outgoing mail. */
export const mailer = { send: smtpSend };
