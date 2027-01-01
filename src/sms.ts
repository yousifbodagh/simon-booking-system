import { now } from "./db.ts";
import type { Env } from "./env.ts";

export type SmsKind = "code" | "confirmation" | "rescheduled" | "cancelled" | "reminder_24h" | "reminder_1h";

/** Sends a text through Twilio. Returns false (and logs why) instead of throwing. */
export async function sendSms(env: Env, to: string, body: string, kind: SmsKind): Promise<boolean> {
  let status = "sent";
  let detail = "";
  // [user, password] for Twilio. The account SID is still needed in the address when using an API key.
  const [user, secret] = env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET
    ? [env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET]
    : [env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN];
  if (env.SMS_MODE === "log") {
    status = "logged";
    detail = body; // test mode only: real message bodies (and codes) are never stored
  } else if (!env.TWILIO_ACCOUNT_SID || !user || !secret || !(env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID)) {
    status = "failed";
    detail = "Twilio is not configured";
  } else {
    const params = new URLSearchParams({ To: to, Body: body });
    if (env.TWILIO_MESSAGING_SERVICE_SID) params.set("MessagingServiceSid", env.TWILIO_MESSAGING_SERVICE_SID);
    else params.set("From", env.TWILIO_FROM!);
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${user}:${secret}`)}` },
        body: params,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
        status = "failed";
        detail = `Twilio ${res.status}: ${err.code ?? ""} ${err.message ?? ""}`.trim();
      }
    } catch (e) {
      status = "failed";
      detail = `Could not reach Twilio: ${(e as Error).message}`;
    }
  }
  await env.DB.prepare("INSERT INTO sms_log (created_at, phone, kind, status, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(now(), to, kind, status, detail).run();
  return status !== "failed";
}
