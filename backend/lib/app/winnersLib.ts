// v1.4 winners announcement: the POS announces the winner of a draw (members are notified and the winner shows on their dashboards),
// and an admin later approves the award, which credits the winner's Smart Buy wallet once (ledger-authoritative, see creditWalletOnce).
import { randomUUID } from 'crypto'
import type { AppCompany } from './context'
import { fail, round2, toIso } from './http'
import { enqueueNotification } from './notify'
import { maskedWinner } from './smartbuyLib'
import { loadOrg } from './staffLib'
import { sendSms } from '../sms/smsService'
import { creditWalletOnce } from '../walletSync'
import type {
  AdminWinnerRow, AdminWinnersResponse, AnnounceWinnerResponse, ApproveWinnerResponse, MyWinnersResponse, WinnerAnnouncementDto, WinnerRowStatus,
} from './contracts/winners'

type Row = Record<string, unknown>
export const MAX_AWARD = 100_000_000
export const VIDEO_URL_MAX = 500

/** The video link of a winner announcement: an http(s) address, one line, up to 500 characters. Empty means none. Throws 400 VALIDATION otherwise. */
export function cleanVideoUrl(v: unknown): string | null {
  if (v === undefined || v === null) return null
  const s = String(v).trim()
  if (!s) return null
  if (s.length > VIDEO_URL_MAX || /\s/.test(s)) fail(400, 'VALIDATION', 'The video link is not valid')
  let u: URL
  try { u = new URL(s) } catch { fail(400, 'VALIDATION', 'The video link is not valid') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(400, 'VALIDATION', 'The video link must start with http:// or https://')
  return s
}
const maskPhone = (p: unknown): string | null => { const s = String(p ?? '').replace(/\D/g, ''); return s.length >= 7 ? `${s.slice(0, 3)}XXX${s.slice(-3)}` : null }

// A draw has one winner (winner_member_id), or several at once (a final settlement: winner_member_id is NULL and every settled member has won_cycle_no = the cycle).
const WINNER_JOIN = `chit_draws d JOIN chit_schemes s ON s.id = d.scheme_id
   JOIN chit_members m ON m.scheme_id = d.scheme_id AND ((d.winner_member_id IS NOT NULL AND m.id = d.winner_member_id) OR (d.winner_member_id IS NULL AND m.won_cycle_no = d.cycle_no))
   LEFT JOIN customers c ON c.id = m.customer_id
   LEFT JOIN winner_announcements a ON a.draw_id = d.id AND a.winner_member_id = m.id`
const WINNER_COLS = `d.id AS draw_id, d.scheme_id, d.cycle_no, d.draw_date, s.name AS scheme_name, s.chit_value, m.id AS member_id, m.join_order, m.customer_id,
   m.claim_status, m.redeemed_value, m.status AS member_status, c.name AS customer_name, c.phone,
   a.id AS announcement_id, a.award_amount, a.status AS ann_status, a.announced_at, a.approved_at, a.video_url,
   (SELECT COUNT(*) FROM app_users u WHERE u.customer_id = m.customer_id AND u.deleted_at IS NULL) AS app_accounts`

const isRedeemed = (r: Row) => String(r.member_status) === 'redeemed' || String(r.claim_status ?? '') === 'redeemed' || (r.redeemed_value != null && Number(r.redeemed_value) > 0)

function adminRow(r: Row): AdminWinnerRow {
  const status: WinnerRowStatus = r.ann_status === 'credited' ? 'credited' : r.announcement_id ? 'announced' : 'pending'
  return {
    draw_id: String(r.draw_id), scheme_id: String(r.scheme_id), scheme_name: String(r.scheme_name), cycle_no: Number(r.cycle_no), draw_date: toIso(r.draw_date),
    member_id: String(r.member_id), member_no: Number(r.join_order), customer_id: r.customer_id ? String(r.customer_id) : null,
    customer_name: r.customer_name ? String(r.customer_name) : null, phone_masked: maskPhone(r.phone), default_amount: round2(Number(r.chit_value) || 0),
    announcement_id: r.announcement_id ? String(r.announcement_id) : null, award_amount: r.award_amount != null ? round2(Number(r.award_amount)) : null,
    status, announced_at: toIso(r.announced_at), approved_at: toIso(r.approved_at), redeemed: isRedeemed(r), has_app_account: Number(r.app_accounts) > 0,
    video_url: r.video_url ? String(r.video_url) : null,
  }
}

export async function adminWinnerList(company: AppCompany, schemeId: string | null): Promise<AdminWinnersResponse> {
  const { rows } = await company.tp.query<Row>(
    `SELECT ${WINNER_COLS} FROM ${WINNER_JOIN} ${schemeId ? 'WHERE d.scheme_id = ?' : ''} ORDER BY d.draw_date DESC, m.join_order LIMIT 300`, schemeId ? [schemeId] : [])
  return { items: rows.map(adminRow) }
}

async function loadWinner(company: AppCompany, drawId: string, memberId: string): Promise<Row> {
  const { rows } = await company.tp.query<Row>(`SELECT ${WINNER_COLS} FROM ${WINNER_JOIN} WHERE d.id = ? AND m.id = ? LIMIT 1`, [drawId, memberId])
  if (!rows[0]) fail(404, 'NOT_FOUND', 'That draw has no such winner')
  return rows[0]
}

/** Announces one winner (idempotent: a second call changes nothing and notifies nobody again). */
export async function announceWinner(company: AppCompany, input: { drawId: string; memberId: string; amount?: number | null; note?: string | null; by?: string | null; videoUrl?: string | null }): Promise<AnnounceWinnerResponse> {
  const w = await loadWinner(company, input.drawId, input.memberId)
  if (w.announcement_id) return { announcement_id: String(w.announcement_id), already: true, notified: 0 }
  const amount = round2(input.amount ?? Number(w.chit_value) ?? 0)
  if (!(amount >= 0) || amount > MAX_AWARD) fail(400, 'VALIDATION', 'Award amount is not valid')
  const video = cleanVideoUrl(input.videoUrl)
  const id = randomUUID()
  const ins = await company.tp.query(
    `INSERT IGNORE INTO winner_announcements (id, scheme_id, draw_id, cycle_no, winner_member_id, winner_customer_id, award_amount, announced_by, note, video_url)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, w.scheme_id, w.draw_id, w.cycle_no, w.member_id, w.customer_id ?? null, amount, input.by ? String(input.by).slice(0, 100) : null, input.note ? String(input.note).slice(0, 300) : null, video])
  if (Number((ins.rows as unknown as { affectedRows?: number }).affectedRows ?? 1) === 0) {
    const again = await loadWinner(company, input.drawId, input.memberId)
    return { announcement_id: String(again.announcement_id), already: true, notified: 0 }
  }
  return { announcement_id: id, already: false, notified: await notifyAnnounced(company, id, w, amount, video) }
}

/**
 * Everyone connected to the scheme hears about it. Customers (members with an app account): an in-app notification, and an SMS to the number on file;
 * the winner gets a personal one. The agents who added those members, and every manager above them, get an in-app notification. The video link is in every
 * message when one was given. Never throws: the announcement is already saved. Returns how many in-app notifications were queued.
 */
async function notifyAnnounced(company: AppCompany, id: string, w: Row, amount: number, video: string | null): Promise<number> {
  let sent = 0
  const link = video ? ` Watch: ${video}` : ''
  try {
    const label = maskedWinner(String(w.customer_name ?? 'Member'), Number(w.join_order))
    const { rows } = await company.tp.query<Row>(
      `SELECT DISTINCT u.id AS user_id, m2.customer_id FROM chit_members m2 JOIN app_users u ON u.customer_id = m2.customer_id AND u.deleted_at IS NULL
        WHERE m2.scheme_id = ? AND m2.customer_id IS NOT NULL LIMIT 5000`, [w.scheme_id])
    for (const r of rows) {
      const me = w.customer_id && String(r.customer_id) === String(w.customer_id)
      await enqueueNotification(company.tp, me
        ? { userId: String(r.user_id), type: 'draw_result', channel: 'smartbuy', title: 'You won! 🏆', url: 'lankahome://draws', dedupeKey: `winner:${id}:${r.user_id}`,
            body: `Congratulations! You won cycle ${Number(w.cycle_no)} of ${String(w.scheme_name)}. Your award of Rs ${amount.toFixed(2)} will be added to your wallet once the branch approves it.${link}` }
        : { userId: String(r.user_id), type: 'draw_result', channel: 'smartbuy', title: 'Winner announced 🎉', url: 'lankahome://draws', dedupeKey: `winner:${id}:${r.user_id}`,
            body: `${String(w.scheme_name)} - cycle ${Number(w.cycle_no)} winner: ${label}.${link}` })
      sent++
    }
  } catch (e) { console.error('[winners] notification failed', e) }
  try { sent += await notifyStaff(company, id, w, video) } catch (e) { console.error('[winners] staff notification failed', e) }
  try { await smsCustomers(company, id, w, video) } catch (e) { console.error('[winners] sms failed', e) }
  return sent
}

/** SMS to every customer of the scheme that has a phone (deduped per announcement + customer; the SMS service applies its own switches and opt-out). */
async function smsCustomers(company: AppCompany, id: string, w: Row, video: string | null): Promise<void> {
  const label = maskedWinner(String(w.customer_name ?? 'Member'), Number(w.join_order))
  const { rows } = await company.tp.query<Row>(
    `SELECT DISTINCT m2.customer_id, c.phone, c.name, (SELECT u.id FROM app_users u WHERE u.customer_id = m2.customer_id AND u.deleted_at IS NULL LIMIT 1) AS user_id
       FROM chit_members m2 JOIN customers c ON c.id = m2.customer_id
      WHERE m2.scheme_id = ? AND m2.status <> 'withdrawn' AND c.phone IS NOT NULL AND c.phone <> '' LIMIT 5000`, [w.scheme_id])
  for (const r of rows) {
    // the winner was already texted "you won" when the draw synced (sb_winner), so only the other members get this one
    if (w.customer_id && String(r.customer_id) === String(w.customer_id)) continue
    await sendSms(company.tp, {
      event: 'sb_winner_announced', phone: String(r.phone), vars: { scheme: String(w.scheme_name), cycle: Number(w.cycle_no), winner: label, link: video ?? '' },
      key: `winner:${id}:${r.customer_id}`, userId: r.user_id ? String(r.user_id) : undefined,
    }).catch(() => undefined)
  }
}

/** In-app notification for the agents who added the scheme's members and for every manager above those agents (their app inbox / push). */
async function notifyStaff(company: AppCompany, id: string, w: Row, video: string | null): Promise<number> {
  const { rows } = await company.tp.query<Row>(`SELECT DISTINCT agent_id FROM chit_members WHERE scheme_id = ? AND agent_id IS NOT NULL AND status <> 'withdrawn'`, [w.scheme_id])
  const agents = rows.map(r => String(r.agent_id))
  if (!agents.length) return 0
  const org = await loadOrg(company)
  const staff = new Set<string>(agents)
  for (const a of agents) {
    let cur = org.byStaff.get(a)?.reportsTo ?? null
    for (let hops = 0; cur && hops < 12 && !staff.has(cur); hops++) { staff.add(cur); cur = org.byStaff.get(cur)?.reportsTo ?? null }
  }
  const ids = [...staff]
  const users = await company.tp.query<Row>(`SELECT id, agent_id FROM app_users WHERE agent_id IN (?) AND deleted_at IS NULL AND status = 'active'`, [ids])
  const name = String(w.customer_name ?? 'A member')
  let n = 0
  for (const u of users.rows) {
    await enqueueNotification(company.tp, {
      userId: String(u.id), type: 'draw_result', channel: 'smartbuy', title: 'Winner announced 🏆', url: 'lankahome://draws', dedupeKey: `winner:${id}:staff:${u.id}`,
      body: `${String(w.scheme_name)} - cycle ${Number(w.cycle_no)}: ${name} (Member #${Number(w.join_order)}) won.${video ? ` Video: ${video}` : ''}` })
    n++
  }
  return n
}

/** Admin approval: credits the winner's wallet once. Refused while the winner has already taken the prize as a product (it would be paid twice). */
export async function approveWinner(company: AppCompany, announcementId: string, by: string | null): Promise<ApproveWinnerResponse> {
  const { rows } = await company.tp.query<Row>(
    `SELECT a.id, a.status, a.award_amount, a.winner_member_id, a.winner_customer_id, m.claim_status, m.redeemed_value, m.status AS member_status
       FROM winner_announcements a LEFT JOIN chit_members m ON m.id = a.winner_member_id WHERE a.id = ? LIMIT 1`, [announcementId])
  const a = rows[0]
  if (!a) fail(404, 'NOT_FOUND', 'Announcement not found')
  if (!a.winner_customer_id) fail(409, 'CONFLICT', 'This winner has no customer record to credit')
  const amount = round2(Number(a.award_amount) || 0)
  if (!(amount > 0)) fail(409, 'CONFLICT', 'The award amount is zero; set an amount before approving')
  if (a.status !== 'credited' && isRedeemed(a)) fail(409, 'CONFLICT', 'This winner already took the prize as a product; crediting the wallet too would pay it twice')
  const client = await company.tp.connect()
  try {
    const out = await creditWalletOnce(client, {
      lineId: String(a.id), customerId: String(a.winner_customer_id), amount, source: 'winner_award', redemptionId: String(a.winner_member_id),
      notes: 'Smart Buy winner award', createdBy: null })
    if (a.status !== 'credited') {
      await client.query(`UPDATE winner_announcements SET status = 'credited', approved_by = ?, approved_at = CURRENT_TIMESTAMP, wallet_txn_id = ? WHERE id = ? AND status <> 'credited'`, [by ? by.slice(0, 100) : null, String(a.id), String(a.id)])
      if (!out.already) await notifyCredited(company, a, amount)
    }
    return { announcement_id: String(a.id), already: out.already, credited_amount: amount, wallet_balance: out.wallet.balance }
  } finally { client.release() }
}

async function notifyCredited(company: AppCompany, a: Row, amount: number): Promise<void> {
  try {
    const u = await company.tp.query<Row>(`SELECT id FROM app_users WHERE customer_id = ? AND deleted_at IS NULL LIMIT 1`, [String(a.winner_customer_id)])
    if (u.rows[0]) await enqueueNotification(company.tp, {
      userId: String(u.rows[0].id), type: 'wallet', channel: 'smartbuy', title: 'Award added to your wallet', url: 'lankahome://wallet', dedupeKey: `winner:${a.id}:credited`,
      body: `Rs ${amount.toFixed(2)} was added to your Smart Buy wallet.` })
  } catch (e) { console.error('[winners] credit notification failed', e) }
}

/** Winners announced in the schemes I belong to. Others are masked; my own row carries the award and whether it is in my wallet. */
export async function myWinners(company: AppCompany, customerId: string): Promise<MyWinnersResponse> {
  const { rows } = await company.tp.query<Row>(
    `SELECT a.id, a.scheme_id, a.cycle_no, a.winner_customer_id, a.award_amount, a.status, a.announced_at, a.video_url, s.name AS scheme_name, m.join_order, c.name AS customer_name
       FROM winner_announcements a JOIN chit_schemes s ON s.id = a.scheme_id JOIN chit_members m ON m.id = a.winner_member_id LEFT JOIN customers c ON c.id = a.winner_customer_id
      WHERE a.scheme_id IN (SELECT scheme_id FROM chit_members WHERE customer_id = ?) ORDER BY a.announced_at DESC LIMIT 50`, [customerId])
  const items: WinnerAnnouncementDto[] = rows.map(r => {
    const me = String(r.winner_customer_id ?? '') === customerId
    return {
      id: String(r.id), scheme_id: String(r.scheme_id), scheme_name: String(r.scheme_name), cycle_no: Number(r.cycle_no),
      winner_label: me ? `You - Member #${Number(r.join_order)}` : maskedWinner(String(r.customer_name ?? 'Member'), Number(r.join_order)),
      is_me: me, announced_at: toIso(r.announced_at), award_amount: me ? round2(Number(r.award_amount) || 0) : null, credited: me && String(r.status) === 'credited',
      video_url: r.video_url ? String(r.video_url) : null,
    }
  })
  return { items }
}
