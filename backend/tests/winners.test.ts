// v1.4 winners: the POS announces a draw winner (members are notified, the winner sees the award on their dashboard) and an admin
// approval credits the winner's wallet exactly once (ledger-authoritative). FAKE people and money; a throw-away test tenant.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
let conn: Connection
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { token?: string; body?: unknown; pos?: boolean; key?: string } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip() }
  if (o.pos) h['x-api-key'] = o.key ?? seed.pos_api_key; else h['x-app-key'] = seed.app_key
  if (o.token) h.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const made = { draws: [] as string[], members: [] as string[], anns: [] as string[] }
let scheme = '', winnerMember = '', otherMember = '', redeemedMember = '', draw1 = '', draw2 = '', winnerTok = '', otherTok = ''
let winnerCust = '', otherCust = ''

async function memberOf(customerId: string): Promise<string> {
  const r = await rows(`SELECT id FROM chit_members WHERE scheme_id = ? AND customer_id = ? LIMIT 1`, [scheme, customerId])
  if (r[0]) return r[0].id
  const id = randomUUID(); made.members.push(id)
  const order = Number((await rows(`SELECT COALESCE(MAX(join_order),0)+1 n FROM chit_members WHERE scheme_id = ?`, [scheme]))[0].n)
  await conn.query(`INSERT INTO chit_members (id, scheme_id, customer_id, join_order, status) VALUES (?,?,?,?, 'active')`, [id, scheme, customerId, order])
  return id
}
const login = async (who: { identifier: string; password: string }) => {
  const r = await call('POST', '/auth/login', { body: { identifier: who.identifier, password: who.password } })
  assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.tokens.access_token as string
}
const walletLines = (cust: string) => rows(`SELECT id, amount, source, redemption_id FROM smartbuy_wallet_transactions WHERE customer_id = ? AND source = 'winner_award'`, [cust])
const walletBal = async (cust: string) => Number((await rows(`SELECT balance FROM smartbuy_wallet WHERE customer_id = ?`, [cust]))[0]?.balance ?? 0)

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  await call('GET', '/admin/winners', { pos: true }) // first touch of the schema (creates winner_announcements)
  scheme = seed.scheme_id
  winnerCust = seed.logins.customer_smartbuy.customer_id; otherCust = seed.logins.other_customer.customer_id
  winnerMember = await memberOf(winnerCust); otherMember = await memberOf(otherCust)
  redeemedMember = otherMember
  draw1 = randomUUID(); draw2 = randomUUID(); made.draws.push(draw1, draw2)
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, method) VALUES (?,?,?,?, 'manual_pick')`, [draw1, scheme, 91, winnerMember])
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, method) VALUES (?,?,?,?, 'manual_pick')`, [draw2, scheme, 92, otherMember])
  winnerTok = await login(seed.logins.customer_smartbuy); otherTok = await login(seed.logins.other_customer)
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  const anns = (await rows(`SELECT id FROM winner_announcements WHERE draw_id IN (?)`, [made.draws])).map(r => r.id)
  await del(`DELETE FROM smartbuy_wallet_transactions WHERE id IN (?)`, anns)
  await del(`DELETE FROM winner_announcements WHERE id IN (?)`, anns)
  await del(`DELETE FROM chit_draws WHERE id IN (?)`, made.draws)
  await del(`DELETE FROM chit_members WHERE id IN (?)`, made.members)
  await conn.end()
})

test('WN-01 only the POS company key may list / announce / approve', async () => {
  assert.equal((await call('GET', '/admin/winners')).status, 401)
  assert.equal((await call('GET', '/admin/winners', { pos: true, key: 'wrong' })).status, 401)
  assert.equal((await call('POST', '/admin/winners/announce', { token: winnerTok, body: { draw_id: draw1, member_id: winnerMember } })).status, 401)
  assert.equal((await call('POST', `/admin/winners/${randomUUID()}/approve`, { token: winnerTok, body: {} })).status, 401)
})

test('WN-02 the list shows the winner as pending before it is announced', async () => {
  const r = await call('GET', `/admin/winners?scheme_id=${scheme}`, { pos: true })
  assert.equal(r.status, 200)
  const row = r.json.items.find((x: any) => x.draw_id === draw1)
  assert.ok(row); assert.equal(row.status, 'pending'); assert.equal(row.member_id, winnerMember); assert.equal(row.announcement_id, null)
  assert.ok(!JSON.stringify(row).includes(seed.logins.customer_smartbuy.identifier), 'phone must be masked')
  const mine = await call('GET', '/smartbuy/me/winners', { token: winnerTok })
  assert.equal(mine.status, 200); assert.equal(mine.json.items.filter((x: any) => x.cycle_no === 91).length, 0, 'nothing is visible before the announcement')
})

test('WN-03 announce notifies the members, once, and the winner sees the award', async () => {
  const a = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw1, member_id: winnerMember, award_amount: 750.5, by: 'test' } })
  assert.equal(a.status, 200, JSON.stringify(a.json)); assert.equal(a.json.already, false); assert.ok(a.json.notified >= 2)
  made.anns.push(a.json.announcement_id)
  const again = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw1, member_id: winnerMember, award_amount: 999 } })
  assert.equal(again.status, 200); assert.equal(again.json.already, true); assert.equal(again.json.notified, 0); assert.equal(again.json.announcement_id, a.json.announcement_id)
  assert.equal((await rows(`SELECT award_amount FROM winner_announcements WHERE id = ?`, [a.json.announcement_id]))[0].award_amount, '750.50', 'a repeat never changes the award')

  const me = (await call('GET', '/smartbuy/me/winners', { token: winnerTok })).json.items.find((x: any) => x.cycle_no === 91)
  assert.ok(me); assert.equal(me.is_me, true); assert.equal(me.award_amount, 750.5); assert.equal(me.credited, false); assert.match(me.winner_label, /^You - Member #/)
  const peer = (await call('GET', '/smartbuy/me/winners', { token: otherTok })).json.items.find((x: any) => x.cycle_no === 91)
  assert.ok(peer); assert.equal(peer.is_me, false); assert.equal(peer.award_amount, null); assert.doesNotMatch(peer.winner_label, /Anula/i)

  const nWin = await rows(`SELECT title FROM app_notifications WHERE user_id = ? AND title LIKE 'You won%'`, [seed.logins.customer_smartbuy.user_id])
  const nPeer = await rows(`SELECT title FROM app_notifications WHERE user_id = ? AND title LIKE 'Winner announced%'`, [seed.logins.other_customer.user_id])
  assert.equal(nWin.length, 1); assert.equal(nPeer.length, 1)
})

test('WN-04 approve credits the wallet exactly once, also under parallel approvals', async () => {
  const id = made.anns[0]
  const before = await walletBal(winnerCust)
  const res = await Promise.all(Array.from({ length: 5 }, () => call('POST', `/admin/winners/${id}/approve`, { pos: true, body: { by: 'test' } })))
  assert.ok(res.every(r => r.status === 200), JSON.stringify(res.map(r => r.json)))
  assert.equal(res.filter(r => r.json.already === false).length, 1, 'exactly one call writes the credit')
  const lines = await walletLines(winnerCust)
  assert.equal(lines.length, 1); assert.equal(lines[0].id, id); assert.equal(Number(lines[0].amount), 750.5); assert.equal(lines[0].redemption_id, winnerMember)
  assert.equal(await walletBal(winnerCust), Math.round((before + 750.5) * 100) / 100)
  const ledger = Number((await rows(`SELECT COALESCE(SUM(CASE transaction_type WHEN 'credit' THEN amount ELSE -amount END),0) b FROM smartbuy_wallet_transactions WHERE customer_id = ?`, [winnerCust]))[0].b)
  assert.equal(await walletBal(winnerCust), ledger, 'the balance equals the ledger')
  const later = await call('POST', `/admin/winners/${id}/approve`, { pos: true, body: {} })
  assert.equal(later.json.already, true); assert.equal((await walletLines(winnerCust)).length, 1)
  assert.equal(await walletBal(winnerCust), Math.round((before + 750.5) * 100) / 100)
  const me = (await call('GET', '/smartbuy/me/winners', { token: winnerTok })).json.items.find((x: any) => x.cycle_no === 91)
  assert.equal(me.credited, true)
  assert.equal((await rows(`SELECT title FROM app_notifications WHERE user_id = ? AND title LIKE 'Award added%'`, [seed.logins.customer_smartbuy.user_id])).length, 1)
})

test('WN-05 a winner who already took the prize as a product cannot also be credited; unknown ids answer 404', async () => {
  await conn.query(`UPDATE chit_members SET status = 'redeemed' WHERE id = ?`, [redeemedMember])
  try {
    const a = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw2, member_id: redeemedMember, award_amount: 100 } })
    assert.equal(a.status, 200); made.anns.push(a.json.announcement_id)
    const row = (await call('GET', `/admin/winners?scheme_id=${scheme}`, { pos: true })).json.items.find((x: any) => x.draw_id === draw2)
    assert.equal(row.redeemed, true)
    const ap = await call('POST', `/admin/winners/${a.json.announcement_id}/approve`, { pos: true, body: {} })
    assert.equal(ap.status, 409, JSON.stringify(ap.json)); assert.equal((await walletLines(otherCust)).length, 0)
  } finally { await conn.query(`UPDATE chit_members SET status = 'active' WHERE id = ?`, [redeemedMember]) }
  assert.equal((await call('POST', `/admin/winners/${randomUUID()}/approve`, { pos: true, body: {} })).status, 404)
  assert.equal((await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw1, member_id: otherMember } })).status, 404, 'a member who did not win that draw')
  assert.equal((await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw1, member_id: winnerMember, award_amount: -5 } })).status, 400)
})

test('WN-09 vc16: the announcement carries a video link every customer of the scheme sees; the agent is told too; a bad link is refused', async () => {
  const draw3 = randomUUID(); made.draws.push(draw3)
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, method) VALUES (?,?,?,?, 'manual_pick')`, [draw3, scheme, 93, winnerMember])
  const bad = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw3, member_id: winnerMember, video_url: 'javascript:alert(1)' } })
  assert.equal(bad.status, 400, JSON.stringify(bad.json))
  assert.equal((await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw3, member_id: winnerMember, video_url: 'not a link' } })).status, 400)
  const link = 'https://videos.example.com/watch?v=draw93'
  const a = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw3, member_id: winnerMember, award_amount: 100, video_url: link } })
  assert.equal(a.status, 200, JSON.stringify(a.json)); made.anns.push(a.json.announcement_id)
  // every customer of the scheme gets the link in the list (the winner too)
  for (const tok of [otherTok, winnerTok]) {
    const it = (await call('GET', '/smartbuy/me/winners', { token: tok })).json.items.find((x: any) => x.cycle_no === 93)
    assert.ok(it); assert.equal(it.video_url, link)
  }
  assert.equal((await call('GET', '/admin/winners?scheme_id=' + scheme, { pos: true })).json.items.find((x: any) => x.draw_id === draw3).video_url, link)
  // the in-app message mentions it; the agent (who added the members) is notified in the app
  const peer = await rows(`SELECT body FROM app_notifications WHERE user_id = ? AND title LIKE 'Winner announced%' AND body LIKE '%cycle 93%'`, [seed.logins.other_customer.user_id])
  assert.equal(peer.length, 1); assert.ok(String(peer[0].body).includes(link))
  const agentN = await rows(`SELECT body FROM app_notifications WHERE user_id = ? AND body LIKE '%cycle 93%'`, [seed.logins.agent.user_id])
  assert.equal(agentN.length, 1); assert.ok(String(agentN[0].body).includes('Member #'))
  // no link: still announced, nothing broken
  const draw4 = randomUUID(); made.draws.push(draw4)
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, method) VALUES (?,?,?,?, 'manual_pick')`, [draw4, scheme, 94, otherMember])
  const b = await call('POST', '/admin/winners/announce', { pos: true, body: { draw_id: draw4, member_id: otherMember, award_amount: 1 } }); made.anns.push(b.json.announcement_id)
  assert.equal(b.status, 200)
  assert.equal((await call('GET', '/smartbuy/me/winners', { token: winnerTok })).json.items.find((x: any) => x.cycle_no === 94).video_url, null)
})
