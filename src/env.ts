export interface Env {
  DB: D1Database;
  CF_VERSION_METADATA?: { id: string };
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  SMS_MODE?: string;
  TWILIO_ACCOUNT_SID?: string;
  // Sign in with an API key (preferred) or the account's auth token.
  TWILIO_API_KEY_SID?: string;
  TWILIO_API_KEY_SECRET?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
  TWILIO_MESSAGING_SERVICE_SID?: string;
}
