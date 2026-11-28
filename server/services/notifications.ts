import nodemailer from 'nodemailer';

export interface EmailConfigStatus {
  configured: boolean;
  host: string;
  port: number;
  secure: boolean;
  from: string;
}

export interface SmsConfigStatus {
  configured: boolean;
  provider: string;
  senderId: string;
}

export interface WhatsAppConfigStatus {
  configured: boolean;
  phoneNumberIdSet: boolean;
}

export function getEmailConfigStatus(): EmailConfigStatus {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const port = Number(process.env.SMTP_PORT || '587');
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const from = (process.env.SMTP_FROM || user || 'noreply@mabirasecondary.ac.tz').trim();

  return {
    configured: Boolean(host && user && pass),
    host,
    port: Number.isFinite(port) ? port : 587,
    secure,
    from,
  };
}

export function getSmsConfigStatus(): SmsConfigStatus {
  const provider = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
  const apiKey = (process.env.SMS_API_KEY || '').trim();
  const senderId = (process.env.SMS_SENDER_ID || 'MABIRA SEC').trim();
  return {
    configured: Boolean(provider && apiKey),
    provider: provider || 'unconfigured',
    senderId,
  };
}

export function getWhatsAppConfigStatus(): WhatsAppConfigStatus {
  const token = (process.env.WHATSAPP_TOKEN || '').trim();
  const phoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  return {
    configured: Boolean(token && phoneId),
    phoneNumberIdSet: Boolean(phoneId),
  };
}

function createTransporter() {
  const cfg = getEmailConfigStatus();
  if (!cfg.configured) return null;
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: process.env.SMTP_USER!,
      pass: process.env.SMTP_PASS!,
    },
  });
}

export async function verifySmtpTransport(): Promise<{ ok: boolean; error?: string }> {
  const transporter = createTransporter();
  if (!transporter) {
    return {
      ok: false,
      error: 'SMTP credentials (SMTP_HOST, SMTP_USER, SMTP_PASS) are not configured in server environment.',
    };
  }
  try {
    await transporter.verify();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'SMTP connection verification failed.',
    };
  }
}

export async function sendRealEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ delivered: boolean; messageId?: string; error?: string }> {
  const cfg = getEmailConfigStatus();
  const transporter = createTransporter();
  if (!transporter) {
    return {
      delivered: false,
      error: 'SMTP provider not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS in server environment.',
    };
  }
  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return { delivered: true, messageId: info.messageId };
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message : 'Email dispatch failed.',
    };
  }
}

export async function sendRealSms(params: {
  to: string;
  message: string;
}): Promise<{ delivered: boolean; messageId?: string; error?: string }> {
  const provider = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
  const apiKey = (process.env.SMS_API_KEY || '').trim();
  const apiSecret = (process.env.SMS_API_SECRET || '').trim();
  const username = (process.env.SMS_USERNAME || '').trim();
  const senderId = (process.env.SMS_SENDER_ID || 'MABIRA SEC').trim();

  if (!provider || !apiKey) {
    return {
      delivered: false,
      error: 'SMS gateway not configured. Set SMS_PROVIDER and SMS_API_KEY in server environment.',
    };
  }

  try {
    if (provider === 'africastalking') {
      const form = new URLSearchParams({
        username: username || 'sandbox',
        to: params.to,
        message: params.message,
        from: senderId,
      });
      const resp = await fetch('https://api.africastalking.com/version1/messaging', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          apiKey,
        },
        body: form.toString(),
      });
      const data = (await resp.json()) as { SMSMessageData?: { Recipients?: Array<{ messageId?: string; status?: string }> } };
      if (!resp.ok) {
        return { delivered: false, error: `Africa's Talking HTTP ${resp.status}` };
      }
      const recipient = data.SMSMessageData?.Recipients?.[0];
      return {
        delivered: true,
        messageId: recipient?.messageId || 'at-dispatched',
      };
    }

    if (provider === 'beem') {
      const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
      const resp = await fetch('https://apisms.beem.africa/v1/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify({
          source_addr: senderId,
          schedule_time: '',
          encoding: 0,
          message: params.message,
          recipients: [{ recipient_id: 1, dest_addr: params.to.replace(/^\+/, '') }],
        }),
      });
      const data = (await resp.json()) as { request_id?: string | number; message?: string };
      if (!resp.ok) {
        return { delivered: false, error: data.message || `Beem Africa HTTP ${resp.status}` };
      }
      return { delivered: true, messageId: String(data.request_id || 'beem-dispatched') };
    }

    if (provider === 'twilio') {
      const sid = username;
      const auth = Buffer.from(`${sid}:${apiKey}`).toString('base64');
      const form = new URLSearchParams({
        To: params.to,
        From: senderId,
        Body: params.message,
      });
      const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const data = (await resp.json()) as { sid?: string; message?: string };
      if (!resp.ok) {
        return { delivered: false, error: data.message || `Twilio HTTP ${resp.status}` };
      }
      return { delivered: true, messageId: data.sid || 'twilio-dispatched' };
    }

    return { delivered: false, error: `Unsupported SMS_PROVIDER: ${provider}` };
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message : 'SMS request failed.',
    };
  }
}

export async function sendRealWhatsApp(params: {
  to: string;
  bodyText: string;
}): Promise<{ delivered: boolean; messageId?: string; error?: string }> {
  const token = (process.env.WHATSAPP_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  if (!token || !phoneNumberId) {
    return {
      delivered: false,
      error: 'WhatsApp Cloud API not configured. Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID in server environment.',
    };
  }
  try {
    const cleanPhone = params.to.replace(/[^0-9]/g, '');
    const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanPhone,
        type: 'text',
        text: { body: params.bodyText },
      }),
    });
    const data = (await resp.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!resp.ok) {
      return { delivered: false, error: data.error?.message || `WhatsApp API HTTP ${resp.status}` };
    }
    return { delivered: true, messageId: data.messages?.[0]?.id || 'wa-dispatched' };
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message : 'WhatsApp delivery failed.',
    };
  }
}
