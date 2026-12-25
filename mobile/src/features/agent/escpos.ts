/** ESC/POS bytes for a 58mm thermal printer (32 columns). Pure: the receipt text is already laid out in columns, so this only frames it. */
const ESC = 0x1b;
const GS = 0x1d;

/** Printable ASCII only (thermal printers differ in code pages): anything else becomes "?" so a receipt never prints garbage. */
export function toAscii(s: string): number[] {
  const out: number[] = [];
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    const c = ch.codePointAt(0) ?? 63;
    out.push(c === 10 || (c >= 32 && c < 127) ? c : 63);
  }
  return out;
}

/** Initialise, the text, a few blank lines to clear the tear bar, then a partial cut (printers without a cutter ignore it). */
export function receiptToEscPos(text: string, opts: { feed?: number; cut?: boolean } = {}): Uint8Array {
  const feed = Math.max(0, Math.min(10, opts.feed ?? 3));
  const bytes = [ESC, 0x40, ...toAscii(text.replace(/\n+$/, '')), 0x0a, ...Array<number>(feed).fill(0x0a)];
  if (opts.cut !== false) bytes.push(GS, 0x56, 0x42, 0x00);
  return Uint8Array.from(bytes);
}
