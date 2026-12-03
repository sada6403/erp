/** Calculated balances and lifecycle flags never belong to a profile DTO. */
export function supplierProfile(input: Record<string, unknown>) {
  if (['due_balance', 'credit_balance', 'opening_balance'].some(key => Object.prototype.hasOwnProperty.call(input, key))) throw new Error('Supplier balances require a ledger-backed accounting operation')
  const allowed = ['name','contact','phone','email','address','tax_number','first_name','last_name','middle_name','business_name','mobile_number','alt_mobile','landline','pay_terms','city','state','country','zip_code']
  const result: Record<string, string | null> = {}
  for (const key of allowed) if (Object.prototype.hasOwnProperty.call(input, key)) {
    if (input[key] != null && typeof input[key] !== 'string') throw new Error('Invalid supplier contact field: ' + key)
    const value = String(input[key] || '').trim()
    if (value.length > 2000) throw new Error('Supplier contact field is too long: ' + key)
    result[key] = value || null
  }
  if ('name' in result && !result.name) throw new Error('Supplier name is required')
  return result
}
