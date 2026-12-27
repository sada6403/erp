// P6c addition: the POS-only pay record of a staff member (salary, bank, target ...). Pure validation for the edit form. These values exist only in the
// local staff_payroll table; nothing in this file or its callers sends them to the cloud, the app or a log.
export const PAY_FIELDS = ['address', 'bank', 'bank_branch', 'account_no', 'basic_salary', 'total_sales', 'target', 'completion', 'allowances', 'traveling', 'car_tender', 'total_salary'] as const
export type PayField = typeof PAY_FIELDS[number]
export type PayEdit = Partial<Record<PayField, string | number | null>>
const TEXT: PayField[] = ['address', 'bank', 'bank_branch', 'account_no']

/** Keeps only known fields; text is trimmed, money must be a number >= 0 (empty clears it); anything else is refused. */
export function cleanPayEdit(input: Record<string, unknown>): PayEdit {
  const out: PayEdit = {}
  for (const k of Object.keys(input)) if (!(PAY_FIELDS as readonly string[]).includes(k)) throw new Error(`Unknown pay field: ${k}`)
  for (const f of PAY_FIELDS) {
    if (!(f in input)) continue
    const v = input[f]
    if (TEXT.includes(f)) {
      const s = String(v ?? '').replace(/\s+/g, ' ').trim()
      if (s.length > 300) throw new Error(`${f.replace(/_/g, ' ')} is too long`)
      out[f] = s || null
    } else {
      if (v === null || v === undefined || String(v).trim() === '') { out[f] = null; continue }
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, '').replace(/^rs\.?/i, ''))
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) throw new Error(`${f.replace(/_/g, ' ')} must be a number, zero or more`)
      out[f] = Math.round(n * 100) / 100
    }
  }
  return out
}
