const enc = new TextEncoder();

export async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two equal-length hex digests. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function sixDigitCode(): string {
  const buf = new Uint32Array(1);
  const max = Math.floor(0x100000000 / 1_000_000) * 1_000_000; // avoid modulo bias
  do crypto.getRandomValues(buf); while (buf[0] >= max);
  return String(buf[0] % 1_000_000).padStart(6, "0");
}

export const randomId = () => crypto.randomUUID().replace(/-/g, "");
