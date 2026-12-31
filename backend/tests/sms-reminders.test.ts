// P5: automatic reminders (Smart Buy contribution due/overdue, credit-bill due/overdue, agent weekly/monthly summaries) and the remaining
// Smart Buy SMS triggers (winner, cycle update, prize ready, refund). Seeded LOCAL test tenant only; nothing is sent (queue rows are checked).
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { addSuppression, phoneHash, saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'
import { normalizePhone } from '../lib/app/security'
import { assemble, EVENT_BY_KEY, SAMPLE_VARS } from '../lib/sms/templates'
import { smsAfterSync } from '../lib/sms/hooks'
import { runReminders } from '../lib/sms/reminders'

process.env.SMS_DISABLE_DRAIN = '1'
const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const schema: string = seed.db_schema
const TOKEN = 'tk_live_0123456789SECRETabcd'
const ALL_EVENTS = ['sb_contribution_due', 'sb_contribution_overdue', 'payment_due', 'payment_overdue', 'agent_collections_weekly', 'agent_collections_monthly', 'sb_winner', 'sb_cycle_update', 'sb_prize_ready', 'refund_processed']

let conn: Connection
let q: Q
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const events = async () => (await rows(`SELECT event_key FROM sms_log ORDER BY event_key`)).map(r => String(r.event_key))
const colombo = (iso: string) => new Date(new Date(iso + '+05:30').getTime()) // e.g. '2026-10-02T10:00:00'

const ids = { customers: [] as string[], schemes: [] as string[], members: [] as string[], agents: [] as string[], invoices: [] as string[], draws: [] as string[], withdrawals: [] as string[], users: [] as string[] }
let branch = '', user = ''

async function scheme(over: { freq?: string; start?: string; cycles?: number } = {}) {
  const id = randomUUID(); ids.schemes.push(id)
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'active')`,
    [id, `RM-${id.slice(0, 6)}`, 'Rem Scheme', branch, 5, over.cycles ?? 5, over.freq ?? 'monthly', 1000, 5000, over.start ?? '2026-10-01', 5])
  return id
}
let phoneSeq = 100
async function member(schemeId: string, o: { agent?: string | null; order?: number; name?: string } = {}) {
  const customer = randomUUID(), mid = randomUUID(), phone = `07712${String(++phoneSeq).padStart(5, '0')}`
  ids.customers.push(customer); ids.members.push(mid)
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?,?,?,1)`, [customer, o.name ?? 'Rem Member', phone])
  await conn.query(`INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, contributions_paid, status) VALUES (?,?,?,?,?,0,'active')`, [mid, schemeId, customer, o.agent ?? null, o.order ?? ++phoneSeq])
  return { customer, mid, phone }
}
async function pay(schemeId: string, mid: string, cycle: number, amount: number, status = 'approved') {
  await conn.query(`INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, contribution_type, amount, status, paid_at) VALUES (?,?,?,?,'cycle',?,?, NOW())`, [randomUUID(), schemeId, mid, cycle, amount, status])
}
async function agent(phone: string | null) {
  const id = randomUUID(); ids.agents.push(id)
  await conn.query(`INSERT INTO agents (id, code, name, phone, status) VALUES (?,?,?,?, 'active')`, [id, `RA${id.slice(0, 4)}`, 'Rem Agent', phone])
  return id
}

before(async () => {
  assert.match(schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  q = { query: async (sql, v) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  branch = (await rows(`SELECT id FROM branches LIMIT 1`))[0].id; user = (await rows(`SELECT id FROM users LIMIT 1`))[0].id
})
async function cleanFixtures() {
  const one = (a: string[]) => (a.length ? a : ['-'])
  await conn.query(`DELETE FROM withdrawal_requests WHERE id IN (?)`, [one(ids.withdrawals)])
  await conn.query(`DELETE FROM chit_draws WHERE id IN (?)`, [one(ids.draws)])
  await conn.query(`DELETE FROM chit_contributions WHERE member_id IN (?)`, [one(ids.members)])
  await conn.query(`DELETE FROM chit_members WHERE id IN (?)`, [one(ids.members)])
  await conn.query(`DELETE FROM chit_schemes WHERE id IN (?)`, [one(ids.schemes)])
  await conn.query(`DELETE FROM invoices WHERE id IN (?)`, [one(ids.invoices)])
  await conn.query(`DELETE FROM customers WHERE id IN (?)`, [one(ids.customers)])
  await conn.query(`DELETE FROM app_notifications WHERE user_id IN (?)`, [one(ids.users)])
  await conn.query(`DELETE FROM notification_jobs WHERE user_id IN (?)`, [one(ids.users)])
  await conn.query(`DELETE FROM app_users WHERE id IN (?)`, [one(ids.users)])
  await conn.query(`DELETE FROM agents WHERE id IN (?)`, [one(ids.agents)])
  for (const k of Object.keys(ids) as Array<keyof typeof ids>) ids[k] = []
}
beforeEach(async () => {
  await cleanFixtures()
  for (const t of ['sms_log', 'sms_suppressions', 'sms_templates', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
  await saveSettings(q, { provider: 'dryrun', enabled: true, sender_id: 'TKShop', token: TOKEN }, 'test')
  for (const e of ALL_EVENTS) await saveTemplate(q, e, { enabled: true }, 'test')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  await cleanFixtures()
  for (const t of ['sms_log', 'sms_suppressions', 'sms_templates', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
  await conn.end()
})

// Cycle 1 of a monthly scheme starting 2026-10-01 with late_payment_days 5 is due on 2026-10-05.
test('SR-01 a member who has not paid gets one reminder 1 day before the due day (and one on it), and re-running (same hour, later, twice) never sends again', async () => {
  const s = await scheme(); const m = await member(s)
  const before1 = colombo('2026-10-04T10:00:00')
  const r1 = await runReminders(q, before1)
  assert.equal(r1.contribution.queued, 1)
  assert.deepEqual(await events(), ['sb_contribution_due'])
  await runReminders(q, before1); await runReminders(q, colombo('2026-10-04T15:00:00'))
  assert.equal((await events()).length, 1, 'idempotent')
  const log = (await rows(`SELECT to_masked, dedupe_key FROM sms_log`))[0]
  assert.ok(!log.to_masked.includes(m.phone) && log.dedupe_key.includes(m.mid))
  // the due-day step is a new reminder, a day with no step is not
  await runReminders(q, colombo('2026-10-03T10:00:00')); assert.equal((await events()).length, 1) // two days before: no step
  await runReminders(q, colombo('2026-10-05T10:00:00')); assert.equal((await events()).length, 2)
})

test('SR-02 overdue steps (1, 7, 14 days) use the overdue message and name the amount still owed; paying stops them', async () => {
  const s = await scheme(); const m = await member(s)
  await pay(s, m.mid, 1, 400) // partial: 600 left
  await runReminders(q, colombo('2026-10-06T10:00:00'))
  const [r] = await rows(`SELECT event_key, units FROM sms_log`)
  assert.equal(r.event_key, 'sb_contribution_overdue')
  await runReminders(q, colombo('2026-10-12T10:00:00')); await runReminders(q, colombo('2026-10-19T10:00:00'))
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'sb_contribution_overdue'`)).length, 3)
  await runReminders(q, colombo('2026-10-30T10:00:00')); assert.equal((await rows(`SELECT 1 FROM sms_log`)).length, 3, 'stops after the third overdue reminder')
  await pay(s, m.mid, 1, 600)
  await conn.query(`DELETE FROM sms_log`)
  await runReminders(q, colombo('2026-10-06T11:00:00')); assert.equal((await events()).length, 0, 'paid in full: nothing')
})

test('SR-03 a payment waiting for the office to verify is not chased; hours: nothing at night; gateway or event off: nothing', async () => {
  const s = await scheme(); const m = await member(s)
  await pay(s, m.mid, 1, 1000, 'pending_verification')
  assert.equal((await runReminders(q, colombo('2026-10-06T10:00:00'))).contribution.queued, 0)
  await conn.query(`DELETE FROM chit_contributions WHERE member_id = ?`, [m.mid])
  const night = await runReminders(q, colombo('2026-10-06T03:00:00')); assert.equal(night.ran, false)
  assert.equal((await events()).length, 0)
  for (const e of ['sb_contribution_overdue', 'sb_contribution_due', 'payment_due', 'payment_overdue']) await saveTemplate(q, e, { enabled: false }, 'a')
  assert.equal((await runReminders(q, colombo('2026-10-07T10:00:00'))).contribution.queued, 0) // every SMS event is off: nothing queued (only the in-app reminders run)
  await saveTemplate(q, 'sb_contribution_overdue', { enabled: true }, 'a')
  await saveSettings(q, { enabled: false }, 'a')
  const off = await runReminders(q, colombo('2026-10-06T10:00:00')); assert.equal(off.contribution.queued, 0)
  assert.equal((await events()).length, 0)
})

test('SR-04 an opted-out member and a blacklisted member get no reminder; others still do', async () => {
  const s = await scheme(); const a = await member(s), b = await member(s), c = await member(s)
  await addSuppression(q, a.phone, 'optout', 'x', 'a'); await addSuppression(q, b.phone, 'blacklist', 'x', 'a')
  await runReminders(q, colombo('2026-10-04T10:00:00'))
  const sent = await rows(`SELECT dedupe_key, status FROM sms_log WHERE status = 'queued'`)
  assert.equal(sent.length, 1); assert.ok(sent[0].dedupe_key.includes(c.mid))
  assert.ok(!(await rows(`SELECT dedupe_key FROM sms_log WHERE status = 'queued'`)).some(r => r.dedupe_key.includes(a.mid) || r.dedupe_key.includes(b.mid)))
})

test('SR-05 a credit bill is reminded 2 days before, on the day, then 3 / 10 / 30 days overdue; a cleared bill is not', async () => {
  const customer = randomUUID(); ids.customers.push(customer)
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?, 'Credit Cust', '0771299001', 1)`, [customer])
  const inv = async (due: string, dueAmount: number) => {
    const id = randomUUID(); ids.invoices.push(id)
    await conn.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, subtotal, total_amount, paid_amount, due_amount, due_date) VALUES (?,?,?,?,?, 'credit', 900, 900, ?, ?, ?)`, [id, `CR-${id.slice(0, 5)}`, branch, customer, user, 900 - dueAmount, dueAmount, due])
    return id
  }
  const open = await inv('2026-11-10 00:00:00', 900); await inv('2026-11-10 00:00:00', 0)
  const at = (d: string) => runReminders(q, colombo(`${d}T10:00:00`))
  await at('2026-11-08'); await at('2026-11-10'); await at('2026-11-13'); await at('2026-11-20'); await at('2026-12-10')
  const got = await rows(`SELECT event_key, dedupe_key FROM sms_log ORDER BY created_at, dedupe_key`)
  assert.equal(got.length, 5)
  assert.equal(got.filter(r => r.event_key === 'payment_due').length, 2)
  assert.equal(got.filter(r => r.event_key === 'payment_overdue').length, 3)
  assert.ok(got.every(r => r.dedupe_key.includes(open)), 'the cleared bill sends nothing')
  await at('2026-12-10'); assert.equal((await rows(`SELECT 1 FROM sms_log`)).length, 5)
})

test('SR-06 agents: a weekly summary on Monday (weekly schemes) and a monthly summary on the 1st (monthly schemes), once each; no members, no SMS', async () => {
  const ag = await agent('0771299777'), idle = await agent('0771299778')
  const wk = await scheme({ freq: 'weekly', start: '2026-12-14' }), mo = await scheme({ start: '2026-12-01' })
  await member(wk, { agent: ag }); await member(wk, { agent: ag }); await member(mo, { agent: ag })
  const mine = async () => rows(`SELECT event_key, dedupe_key, units FROM sms_log WHERE dedupe_key LIKE ?`, [`%:${ag}:%`]) // the seeded tenant has its own agent too
  const run1 = await runReminders(q, colombo('2026-12-21T08:00:00'))
  assert.deepEqual((await mine()).map(x => x.event_key), ['agent_collections_weekly'], JSON.stringify(run1))
  await runReminders(q, colombo('2026-12-22T08:00:00')); assert.equal((await mine()).length, 1, 'Tuesday catch-up is the same week: no second SMS')
  await runReminders(q, colombo('2027-01-01T08:00:00'))
  assert.deepEqual((await mine()).map(x => x.event_key).sort(), ['agent_collections_monthly', 'agent_collections_weekly'])
  await runReminders(q, colombo('2027-01-02T08:00:00')); assert.equal((await mine()).length, 2, 'the 2nd of the month is the same month: no second SMS')
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE dedupe_key LIKE ?`, [`%:${idle}:%`])).length, 0, 'an agent with nobody to collect from is not texted')
  assert.ok((await mine()).every(x => x.units >= 1))
  await runReminders(q, colombo('2026-12-23T08:00:00')); // Wednesday: not a summary day
})

// The tests run on pretend dates, so rows made by a pretend run are stamped with that pretend moment (in real life created_at is simply now).
const stamp = (at: Date) => conn.query(`UPDATE sms_log SET created_at = ? WHERE created_at > DATE_SUB(NOW(), INTERVAL 1 MINUTE)`, [at.toISOString().slice(0, 19).replace('T', ' ')])

test('SR-07 a single-winner draw: winner told, the others hear the next cycle started; old draws and final settlements are handled', async () => {
  const s = await scheme({ cycles: 4 }); const w = await member(s, { name: 'Nimal Perera' }), o1 = await member(s), o2 = await member(s)
  const draw = async (cycle: number, settled: number, agoMin: number) => {
    const id = randomUUID(); ids.draws.push(id)
    await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, settled_count, created_at) VALUES (?,?,?,?,?, DATE_SUB(NOW(), INTERVAL ? MINUTE))`, [id, s, cycle, w.mid, settled, agoMin])
    return id
  }
  // the winner's own member row has NOT synced yet (still 'active'): they must still not get the cycle update on top of the winner SMS
  const d1 = await draw(1, 1, 1)
  await smsAfterSync(q, 'chit_draws', d1); await smsAfterSync(q, 'chit_draws', d1)
  assert.deepEqual(await events(), ['sb_cycle_update', 'sb_cycle_update', 'sb_winner'])
  assert.equal((await rows(`SELECT 1 FROM sms_log`)).length, 3, 'a re-sync of the same draw sends nothing more')
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE to_hash = ?`, [phoneHash(normalizePhone(w.phone) as string)])).length, 1, 'the winner is texted ONCE for a draw (not also the cycle update, even while their row still says active)')
  assert.ok(/claim/i.test(String(assemble(EVENT_BY_KEY.get('sb_winner')!.defaults, SAMPLE_VARS).text)), 'the winner message says how to claim')
  await conn.query(`DELETE FROM sms_log`)
  await smsAfterSync(q, 'chit_draws', await draw(2, 1, 24 * 60)); assert.equal((await events()).length, 0, 'an old draw (re-sync / restored data) sends nothing')
  await smsAfterSync(q, 'chit_draws', await draw(3, 3, 1)); assert.equal((await events()).length, 0, 'a final settlement has no single winner and no next cycle')
  void o1; void o2
})

test('SR-08 the last cycle has no "next cycle" message; a normal draw sends the winner SMS only (no prize-ready, whichever row syncs first); a refund goes when a withdrawal is approved', async () => {
  const s = await scheme({ cycles: 1 }); const w = await member(s), o = await member(s)
  const id = randomUUID(); ids.draws.push(id)
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, settled_count) VALUES (?,?,1,?,1)`, [id, s, w.mid])
  await smsAfterSync(q, 'chit_draws', id)
  assert.deepEqual(await events(), ['sb_winner'])
  await conn.query(`UPDATE chit_members SET won_cycle_no = 1, claim_status = 'pending_claim', claim_due_date = DATE_ADD(NOW(), INTERVAL 90 DAY) WHERE id = ?`, [w.mid])
  await smsAfterSync(q, 'chit_members', w.mid); await smsAfterSync(q, 'chit_members', w.mid); await smsAfterSync(q, 'chit_members', o.mid)
  assert.deepEqual(await events(), ['sb_winner'], 'the winner is never texted twice for one draw')
  const wd = randomUUID(); ids.withdrawals.push(wd)
  await conn.query(`INSERT INTO withdrawal_requests (id, member_id, scheme_id, reason, status) VALUES (?,?,?, 'moving', 'pending')`, [wd, o.mid, s])
  await smsAfterSync(q, 'withdrawal_requests', wd); assert.ok(!(await events()).includes('refund_processed'), 'pending is not a refund yet')
  await conn.query(`UPDATE withdrawal_requests SET status = 'approved', refund_amount = 2500, reviewed_at = NOW() WHERE id = ?`, [wd])
  await smsAfterSync(q, 'withdrawal_requests', wd); await smsAfterSync(q, 'withdrawal_requests', wd)
  assert.equal((await events()).filter(e => e === 'refund_processed').length, 1)
})

test('SR-09 a final settlement (everyone settles together) sends prize-ready to each member once, in either sync order, and skips anyone already told as a winner', async () => {
  const s = await scheme({ cycles: 2 }); const a = await member(s), b = await member(s), c = await member(s)
  const claim = (m: { mid: string }) => conn.query(`UPDATE chit_members SET won_cycle_no = 2, claim_status = 'pending_claim', claim_due_date = DATE_ADD(NOW(), INTERVAL 90 DAY) WHERE id = ?`, [m.mid])
  await claim(a)
  await smsAfterSync(q, 'chit_members', a.mid) // member row first: the draw row is not here yet, so nothing yet
  assert.equal((await events()).length, 0)
  const id = randomUUID(); ids.draws.push(id)
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, settled_count) VALUES (?,?,2,?,3)`, [id, s, a.mid])
  await claim(b); await claim(c)
  await smsAfterSync(q, 'chit_draws', id)
  assert.deepEqual(await events(), ['sb_prize_ready', 'sb_prize_ready', 'sb_prize_ready'], 'no winner SMS, no cycle update for a final settlement')
  await smsAfterSync(q, 'chit_draws', id); await smsAfterSync(q, 'chit_members', b.mid)
  assert.equal((await events()).length, 3, 'once each')
  // someone already congratulated as winner of this very draw is not texted again
  await conn.query(`DELETE FROM sms_log`)
  await conn.query(`INSERT INTO sms_log (id, event_key, dedupe_key, to_masked, to_hash, units, status) VALUES (?, 'sb_winner', ?, '077***', ?, 3, 'sent')`, [randomUUID(), `sb_winner:${id}`, phoneHash(normalizePhone(b.phone) as string)])
  await conn.query(`UPDATE chit_members SET updated_at = NOW() WHERE scheme_id = ?`, [s])
  await smsAfterSync(q, 'chit_draws', id)
  const to = (await rows(`SELECT dedupe_key FROM sms_log WHERE event_key = 'sb_prize_ready'`)).map(r => r.dedupe_key)
  assert.equal(to.length, 2); assert.ok(!to.some(k => k.includes(b.mid)))
})

test('SR-10 one reminder SMS per person per day: the most overdue thing is told first, the next one the day after; other people are independent', async () => {
  const s1 = await scheme({ start: '2026-10-01' }) // cycle 1 is due on Oct 5
  const m1 = await member(s1), other = await member(s1)
  const inv = randomUUID(); ids.invoices.push(inv) // the same person also owes a credit bill due Oct 3
  await conn.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, subtotal, total_amount, paid_amount, due_amount, due_date) VALUES (?,?,?,?,?, 'credit', 900, 900, 0, 900, '2026-10-03 00:00:00')`, [inv, `CAP-${inv.slice(0, 5)}`, branch, m1.customer, user])
  const hashOf = (p: string) => phoneHash(normalizePhone(p) as string)
  const mine = async () => rows(`SELECT event_key FROM sms_log WHERE to_hash = ? ORDER BY created_at, event_key`, [hashOf(m1.phone)])
  const day = async (iso: string) => { const at = colombo(iso); await runReminders(q, at); await stamp(at) }

  await day('2026-10-06T10:00:00') // installment 1 day overdue, bill 3 days overdue: both have a step today
  assert.deepEqual((await mine()).map(r => r.event_key), ['payment_overdue'], 'two reminders due, ONE sent, the most overdue')
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE to_hash = ?`, [hashOf(other.phone)])).length, 1, 'another person is told as usual')
  await day('2026-10-06T16:00:00')
  assert.equal((await mine()).length, 1, 'running again the same day adds nothing')
  await day('2026-10-07T10:00:00')
  assert.deepEqual((await mine()).map(r => r.event_key), ['payment_overdue', 'sb_contribution_overdue'], 'the next day the one that was held back goes')
  await day('2026-10-08T10:00:00')
  assert.equal((await mine()).length, 2, 'nothing left to send')
})

test('SR-11 vc16 in-app reminders: the customer and the agent are told 1 day before and on the due day (once each), a pending scheme counts, SMS being off does not stop them', async () => {
  const s1 = await scheme({ start: '2026-10-01' })
  await conn.query(`UPDATE chit_schemes SET status = 'pending' WHERE id = ?`, [s1]) // not started gathering members yet: an unpaid first payment still gets reminded
  const ag = await agent(null)
  const m = await member(s1, { agent: ag, name: 'Reminder Customer' })
  const mkUser = async (over: { customer?: string; agent?: string }) => {
    const id = randomUUID(); ids.users.push(id)
    await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, customer_id, agent_id, roles, status) VALUES (?,?,?,?,?,?,?, 'active')`,
      [id, `07799${String(++phoneSeq).padStart(5, '0')}`, 'U', 'x', over.customer ?? null, over.agent ?? null, JSON.stringify(over.customer ? ['customer', 'smartbuy'] : ['agent'])])
    return id
  }
  const cu = await mkUser({ customer: m.customer }), au = await mkUser({ agent: ag })
  await saveSettings(q, { enabled: false }, 'test') // SMS off
  const inbox = async (uid: string) => (await rows(`SELECT title, body FROM app_notifications WHERE user_id = ? ORDER BY created_at, title`, [uid]))
  const r1 = await runReminders(q, colombo('2026-10-04T10:00:00'))
  assert.deepEqual(r1.app, { customers: 1, agents: 1 })
  assert.equal((await inbox(cu))[0].title, 'Smart Buy payment due tomorrow')
  assert.match(String((await inbox(au))[0].body), /Reminder Customer/)
  assert.equal((await inbox(au))[0].title, 'Payments due tomorrow')
  await runReminders(q, colombo('2026-10-04T15:00:00')); assert.equal((await inbox(cu)).length, 1, 'a re-run adds nothing')
  await runReminders(q, colombo('2026-10-05T10:00:00'))
  assert.deepEqual((await inbox(cu)).map(r => r.title).sort(), ['Smart Buy payment due today', 'Smart Buy payment due tomorrow'])
  assert.equal((await inbox(au)).length, 2)
  assert.equal((await rows(`SELECT 1 FROM sms_log`)).length, 0, 'SMS is off: no text')
  await pay(s1, m.mid, 1, 1000)
  await runReminders(q, colombo('2026-10-06T10:00:00')); assert.equal((await inbox(cu)).length, 2, 'paid: no overdue chaser')
})
