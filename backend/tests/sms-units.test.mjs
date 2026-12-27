// Pure unit tests for the SMS engine: unit counting, three-language assembly, templates, token vault.
//   node --experimental-strip-types --no-warnings --test tests/sms-units.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { countSms } from '../lib/sms/units.ts'
import { assemble, renderTemplate, unknownVars, SMS_EVENTS, SAMPLE_VARS, categoryOf, cleanVar, parseLangs } from '../lib/sms/templates.ts'
import { encryptSecret, decryptSecret, maskSecret, scrubSecret } from '../lib/sms/tokenVault.ts'

test('English (GSM-7): 160 in one unit, 153 per unit after that', () => {
  assert.deepEqual(countSms('a'.repeat(160)), { encoding: 'gsm7', length: 160, units: 1, perUnit: 160 })
  assert.equal(countSms('a'.repeat(161)).units, 2)
  assert.equal(countSms('a'.repeat(306)).units, 2)
  assert.equal(countSms('a'.repeat(307)).units, 3)
  assert.equal(countSms('').units, 0)
})
test('GSM extension characters count 2 (€ { } [ ] ~ ^ | \\)', () => {
  assert.equal(countSms('€'.repeat(80)).length, 160)
  assert.equal(countSms('€'.repeat(80)).units, 1)
  assert.equal(countSms('€'.repeat(81)).units, 2)
})
test('Tamil, Sinhala and emoji force UCS-2: 70 in one unit, 67 per unit after that', () => {
  const ta = 'வ'.repeat(70), si = 'ස'.repeat(70)
  assert.deepEqual(countSms(ta), { encoding: 'ucs2', length: 70, units: 1, perUnit: 70 })
  assert.equal(countSms(si).units, 1)
  assert.equal(countSms('வ'.repeat(71)).units, 2)
  assert.equal(countSms('ස'.repeat(134)).units, 2)
  assert.equal(countSms('ස'.repeat(135)).units, 3)
  assert.equal(countSms('😀'.repeat(35)).units, 1)   // 35 emoji = 70 UTF-16 units
  assert.equal(countSms('😀'.repeat(36)).units, 2)
})
test('ONE Tamil or Sinhala character turns an otherwise English message into 70-per-unit', () => {
  assert.equal(countSms('a'.repeat(100)).units, 1)
  const mixed = countSms('a'.repeat(100) + 'ස')
  assert.equal(mixed.encoding, 'ucs2')
  assert.equal(mixed.units, 2)
})

test('every default template: by default one message = English, then Tamil (Sinhala is left out)', () => {
  for (const e of SMS_EVENTS) {
    const a = assemble(e.defaults, SAMPLE_VARS)
    assert.deepEqual(a.missing, [], `${e.key} has a variable the sample does not supply`)
    const lines = a.text.split('\n')
    assert.equal(lines.length, 2, e.key)
    assert.equal(lines[0], a.parts.en); assert.equal(lines[1], a.parts.ta)
    assert.match(lines[0], /^[\x00-\x7f]*$/, `${e.key}: first line is English`)
    assert.match(lines[1], /[\u0B80-\u0BFF]/, `${e.key}: second line is Tamil`)
    assert.ok(!/[\u0D80-\u0DFF]/.test(a.text), `${e.key}: no Sinhala by default`)
    assert.ok(a.parts.si, `${e.key}: the Sinhala template is still kept`)
  }
})
test('with Sinhala switched on: English, then Tamil, then Sinhala, in that order', () => {
  for (const e of SMS_EVENTS) {
    const a = assemble(e.defaults, SAMPLE_VARS, ['en', 'ta', 'si'])
    const lines = a.text.split('\n')
    assert.equal(lines.length, 3, e.key)
    assert.equal(lines[0], a.parts.en); assert.equal(lines[1], a.parts.ta); assert.equal(lines[2], a.parts.si)
    assert.match(lines[0], /^[\x00-\x7f]*$/, `${e.key}: first line is English`)
    assert.match(lines[1], /[\u0B80-\u0BFF]/, `${e.key}: second line is Tamil`)
    assert.match(lines[2], /[\u0D80-\u0DFF]/, `${e.key}: third line is Sinhala`)
    assert.equal(countSms(a.text).encoding, 'ucs2')
  }
})
test('the combined message is counted as ONE UCS-2 message (not three), and the English line is not cheaper', () => {
  const a = assemble({ en: 'Order ONL-1 is confirmed.', ta: 'ஆர்டர் ONL-1 உறுதிசெய்யப்பட்டது.', si: 'ඇණවුම ONL-1 තහවුරු කර ඇත.' }, {}, ['en', 'ta', 'si'])
  const c = countSms(a.text)
  assert.equal(c.length, a.text.length)
  assert.equal(c.units, Math.ceil(a.text.length / 67) || 1)
  const separately = countSms(a.parts.en).units + countSms(a.parts.ta).units + countSms(a.parts.si).units
  assert.ok(c.units <= separately, 'one combined message never costs more than three')
})
test('the delivery-code message: English + Tamil (default) is cheaper than all three languages', () => {
  const d = SMS_EVENTS.find(e => e.key === 'delivery_code')
  const two = countSms(assemble(d.defaults, { order: 'ONL-1023', code: '4821' }).text)
  const three = countSms(assemble(d.defaults, { order: 'ONL-1023', code: '4821' }, ['en', 'ta', 'si']).text)
  assert.ok(two.units < three.units || two.units === three.units && two.units === 1, `two ${two.units} three ${three.units}`)
  assert.ok(two.units >= 1 && two.units <= 3, `units ${two.units}`)
  const a = assemble(d.defaults, { order: 'ONL-1023', code: '4821' }, ['en', 'ta', 'si'])
  const c = countSms(a.text)
  assert.equal(c.encoding, 'ucs2')
  assert.ok(c.units >= 2 && c.units <= 4, `units ${c.units}`)
  assert.ok(a.text.includes('4821'))
})
test('an empty language field is left out of the message', () => {
  const a = assemble({ en: 'Hello {name}', ta: '', si: 'ආයුබෝවන් {name}' }, { name: 'Ann' }, ['en', 'ta', 'si'])
  assert.equal(a.text, 'Hello Ann\nආයුබෝවන් Ann')
  assert.equal(assemble({ en: 'Hello {name}', ta: '', si: 'ආයුබෝවන් {name}' }, { name: 'Ann' }).text, 'Hello Ann', 'Sinhala left out by default')
})
test('parseLangs: default English + Tamil, fixed order, junk ignored', () => {
  assert.deepEqual(parseLangs(undefined), ['en', 'ta'])
  assert.deepEqual(parseLangs(''), ['en', 'ta'])
  assert.deepEqual(parseLangs('si,en'), ['en', 'si'])
  assert.deepEqual(parseLangs(['ta', 'xx']), ['ta'])
  assert.deepEqual(parseLangs('xx'), ['en', 'ta'])
})

test('template variables: replaced, cleaned, and missing ones reported (never printed as {name})', () => {
  assert.deepEqual(renderTemplate('Order {order} for {name}', { order: 'ONL-9', name: 'Ann' }), { text: 'Order ONL-9 for Ann', missing: [] })
  const r = renderTemplate('Order {order} Rs {amount}', { order: 'ONL-9' })
  assert.equal(r.text, 'Order ONL-9 Rs')
  assert.deepEqual(r.missing, ['amount'])
  assert.equal(cleanVar('a\nb\r\nc'), 'a b c')
  assert.equal(cleanVar('x'.repeat(100)).length, 60)
  assert.deepEqual(unknownVars('Hi {name} {ordr}', ['name', 'order']), ['ordr'])
})

test('categories: delivery code, bill, order status and payment receipt are transactional; reminders and winner honour opt-out', () => {
  for (const k of ['delivery_code', 'bill_sent', 'payment_received', 'order_placed', 'order_confirmed', 'order_packed', 'order_out_for_delivery', 'order_delivered', 'order_cancelled'])
    assert.equal(categoryOf(k), 'transactional', k)
  for (const k of ['payment_due', 'payment_overdue', 'sb_contribution_due', 'sb_contribution_overdue', 'sb_winner', 'sb_prize_ready', 'sb_cycle_update', 'broadcast'])
    assert.equal(categoryOf(k), 'optout_honoured', k)
})

test('token vault: encrypted (not readable), round-trips, masked, and never in a scrubbed error', () => {
  const token = '12|AbCdEf0123456789SECRETtoken'
  const enc = encryptSecret(token)
  assert.ok(!enc.includes('SECRETtoken') && !enc.includes('AbCdEf'))
  assert.notEqual(enc, encryptSecret(token), 'a fresh IV each time')
  assert.equal(decryptSecret(enc), token)
  assert.equal(decryptSecret(enc.slice(0, -4) + 'AAAA'), null, 'tampering is detected')
  assert.equal(decryptSecret(null), null)
  const m = maskSecret(token)
  assert.ok(m.endsWith('oken') && !m.includes('SECRET') && !m.includes('AbCdEf'))
  assert.ok(!scrubSecret(`401 for Bearer ${token}`, token).includes('SECRET'))
  assert.ok(!scrubSecret('Authorization: Bearer abcdef123456789', null).includes('abcdef123456789'))
})
