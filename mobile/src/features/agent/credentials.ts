/** WhatsApp fallback for handing over a new customer's login. Pure helpers; the password never leaves memory (no store, no log). */

/** 07XXXXXXXX / +94... / 94... -> digits for wa.me (94XXXXXXXXX), or null when it is not a Sri Lankan mobile. */
export function toWhatsAppNumber(phone: string): string | null {
  const d = phone.replace(/[^\d]/g, '');
  if (/^0\d{9}$/.test(d)) return `94${d.slice(1)}`;
  if (/^94\d{9}$/.test(d)) return d;
  return null;
}

export function whatsAppLoginUrl(phone: string, message: string): string | null {
  const n = toWhatsAppNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(message)}` : null;
}

/** "••••••••" the same length as the password (never the password itself). */
export const maskPassword = (p: string): string => '•'.repeat(Math.max(8, p.length));
