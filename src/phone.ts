/**
 * Normalises to E.164. Only Canadian/US (+1) numbers are accepted, which also
 * limits "SMS pumping" fraud to premium international numbers.
 */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string" || !/^[\d\s()+.\-]+$/.test(input)) return null;
  let digits = input.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  else if (input.trim().startsWith("+")) return null;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits}` : null;
}
