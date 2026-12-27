// SMS unit counting. Pure: no imports, so it is unit-tested without a database.
//
// A message is "GSM-7" when every character is in the GSM 03.38 basic set or its extension table, otherwise it is sent as
// UCS-2 (Unicode). Any Tamil, Sinhala or emoji therefore makes the WHOLE message UCS-2.
//   GSM-7: 160 characters in one SMS, 153 per part once it needs several (extension characters such as { } [ ] ~ ^ | \ € count 2).
//   UCS-2:  70 characters in one SMS,  67 per part once it needs several (an emoji is a surrogate pair = 2).
// Text.lk's docs state the 160 / 70 single-SMS limits; the 153 / 67 multipart sizes are the carrier standard.
export type SmsEncoding = 'gsm7' | 'ucs2'
export type SmsCount = { encoding: SmsEncoding; length: number; units: number; perUnit: number }

const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
const GSM_EXT = '^{}\\[~]|€\f'
const basic = new Set(GSM_BASIC)
const ext = new Set(GSM_EXT)

export const SINGLE = { gsm7: 160, ucs2: 70 } as const
export const MULTI = { gsm7: 153, ucs2: 67 } as const

export function countSms(text: string): SmsCount {
  let septets = 0
  let gsm = true
  for (const ch of text) {
    if (basic.has(ch)) septets += 1
    else if (ext.has(ch)) septets += 2
    else { gsm = false; break }
  }
  if (gsm) {
    return { encoding: 'gsm7', length: septets, units: septets === 0 ? 0 : septets <= SINGLE.gsm7 ? 1 : Math.ceil(septets / MULTI.gsm7), perUnit: septets <= SINGLE.gsm7 ? SINGLE.gsm7 : MULTI.gsm7 }
  }
  const len = text.length // UTF-16 code units: an emoji is 2
  return { encoding: 'ucs2', length: len, units: len === 0 ? 0 : len <= SINGLE.ucs2 ? 1 : Math.ceil(len / MULTI.ucs2), perUnit: len <= SINGLE.ucs2 ? SINGLE.ucs2 : MULTI.ucs2 }
}
