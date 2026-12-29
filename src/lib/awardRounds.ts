// Award Winners wizard: which scheme rounds can be worked, and what to tell the user when none can.
type Row = Record<string, unknown>

/**
 * A draw / final-batch winner receives their full entitlement as a POS voucher immediately (chits:draws:conduct), so there is nothing left
 * for the wizard to do for them. Only a member who still needs a specific product picked against their balance (early redemption, before
 * the voucher model) - no invoice AND no voucher yet - belongs on the "pending" list.
 */
export function needsProductPick(w: Row): boolean {
  return !w.redemption_invoice_id && !w.voucher_code
}

export interface AwardRound extends Row { key: string; total: number; pending: number; awarded: number; vouchers: number }

/** One card per scheme round, newest draw first. `awarded` = invoiced product, `vouchers` = paid out as a voucher, `pending` = still needs a product. */
export function groupRounds(winners: Row[]): AwardRound[] {
  const map = new Map<string, AwardRound>()
  for (const w of winners) {
    const key = `${w.scheme_id}__${w.cycle_no}`
    let g = map.get(key)
    if (!g) {
      g = {
        key, scheme_id: w.scheme_id, scheme_name: w.scheme_name, scheme_number: w.scheme_number,
        branch_name: w.branch_name, cycle_no: w.cycle_no, draw_date: w.draw_date, chit_value: w.chit_value,
        total: 0, pending: 0, awarded: 0, vouchers: 0,
      }
      map.set(key, g)
    }
    g.total += 1
    if (needsProductPick(w)) g.pending += 1
    else if (w.redemption_invoice_id) g.awarded += 1
    else g.vouchers += 1
  }
  return Array.from(map.values()).sort((a, b) => String(b.draw_date || '').localeCompare(String(a.draw_date || '')))
}

/** Why the first step has nothing to pick, in words the cashier can act on. */
export function awardEmptyReason(rounds: AwardRound[]): 'no_draws' | 'nothing_pending' | null {
  if (rounds.length === 0) return 'no_draws'
  return rounds.every(r => r.pending === 0) ? 'nothing_pending' : null
}

/** The badge on a round card. */
export function roundBadge(r: AwardRound): string {
  if (r.pending > 0) return `${r.pending} awaiting product`
  if (r.vouchers > 0 && r.awarded === 0) return r.vouchers === 1 ? 'Voucher issued' : `${r.vouchers} vouchers issued`
  if (r.vouchers > 0) return `${r.awarded} awarded, ${r.vouchers} by voucher`
  return 'All awarded'
}
