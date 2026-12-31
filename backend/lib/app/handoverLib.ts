// v1.2 cash handover. The agent collects cash (Smart Buy contributions and COD orders). "Handover" turns everything not yet handed over into ONE request to
// the branch manager; the manager reviews who it was collected from and accepts (a voucher is issued) or rejects. After accept the agent's cash position is 0.
//
// Sources of cash (nothing is guessed, nothing is backfilled):
//   sb   a cash chit_contribution recorded through the app (app_collections) that is approved or waiting for verification, not rejected
//   cod  a delivered order whose completion recorded customer_orders.cod_cash_collected (set only by v1.2 and later; older orders stay NULL and are never counted)
// A source can be in only ONE handover (unique source key on cash_handover_items): a double tap, a retry or two requests can never count cash twice.
// An optional app_settings.handover_start date hides cash collected before the go-live day.
import { randomUUID } from 'crypto'
import type { AppCompany, AppUserCtx } from './context'
import { fail, only, optStr, reqStr, round2, toIso } from './http'
import { getSettings } from './settings'
import { enqueueNotification } from './notify'
import { loadOrg, writeAudit, type StaffScope } from './staffLib'
import type { AgentCashResponse, CashItemDto, CashPositionDto, HandoverDetailDto, HandoverDto, HandoverListResponse, HandoverStatus, HandoverVoucherDto } from './contracts/cash'

type Row = Record<string, unknown>
const COLOMBO_MS = 5.5 * 3600 * 1000
const fmt = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')

/** UTC timestamp of the start of the configured go-live day in Colombo, or null. */
async function cutoffOf(company: AppCompany): Promise<string | null> {
  const v = (await getSettings(company)).handover_start
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isNaN(t) ? null : fmt(new Date(t - COLOMBO_MS))
}

const itemDto = (source: 'sb' | 'cod', r: Row): CashItemDto => ({
  source, source_id: String(r.source_id), customer_name: String(r.customer_name || 'Customer'), reference: r.reference ? String(r.reference) : null,
  amount: round2(Number(r.amount) || 0), collected_at: toIso(r.collected_at),
})

type Q = { query: (sql: string, v?: unknown[]) => Promise<{ rows: Row[] }> }

/** Cash the agent holds that is in no handover yet. */
async function outstanding(q: Q, agentId: string, cut: string | null): Promise<CashItemDto[]> {
  const sb = await q.query(
    `SELECT cc.id AS source_id, cc.amount AS amount, cc.paid_at AS collected_at, cc.receipt_number AS reference, cu.name AS customer_name
       FROM app_collections ac JOIN chit_contributions cc ON cc.id = ac.contribution_id
       LEFT JOIN chit_members m ON m.id = cc.member_id LEFT JOIN customers cu ON cu.id = m.customer_id
      WHERE ac.agent_id = ? AND cc.method = 'cash' AND cc.status IN ('approved','pending_verification') AND cc.amount > 0
        AND NOT EXISTS (SELECT 1 FROM cash_handover_items hi WHERE hi.source = 'sb' AND hi.source_id = cc.id)
        ${cut ? 'AND cc.paid_at >= ?' : ''} ORDER BY cc.paid_at`, cut ? [agentId, cut] : [agentId])
  const cod = await q.query(
    `SELECT o.id AS source_id, o.cod_cash_collected AS amount, o.delivered_at AS collected_at, o.order_number AS reference, o.customer_name AS customer_name
       FROM customer_orders o
      WHERE o.assigned_agent_id = ? AND o.status = 'delivered' AND o.cod_cash_collected > 0
        AND NOT EXISTS (SELECT 1 FROM cash_handover_items hi WHERE hi.source = 'cod' AND hi.source_id = o.id)
        ${cut ? 'AND o.delivered_at >= ?' : ''} ORDER BY o.delivered_at`, cut ? [agentId, cut] : [agentId])
  return [...sb.rows.map(r => itemDto('sb', r)), ...cod.rows.map(r => itemDto('cod', r))]
    .sort((a, b) => String(a.collected_at).localeCompare(String(b.collected_at)))
}

export async function cashPosition(company: AppCompany, agentId: string): Promise<CashPositionDto> {
  const items = await outstanding(company.tp as unknown as Q, agentId, await cutoffOf(company))
  const sb = round2(items.filter(i => i.source === 'sb').reduce((a, i) => a + i.amount, 0))
  const cod = round2(items.filter(i => i.source === 'cod').reduce((a, i) => a + i.amount, 0))
  const pend = (await company.tp.query<Row>(`SELECT id, amount FROM cash_handovers WHERE agent_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1`, [agentId])).rows[0]
  const pending = round2(Number(pend?.amount) || 0)
  return { sb_cash: sb, cod_cash: cod, to_hand_over: round2(sb + cod), pending_handover: pending, pending_handover_id: pend ? String(pend.id) : null, collected_total: round2(sb + cod + pending), items }
}

// ── DTOs ────────────────────────────────────────────────────────────────────────────────────
const SELECT_HO = `SELECT h.*, a.name AS agent_name, a.code AS agent_code, b.name AS branch_name FROM cash_handovers h
  LEFT JOIN agents a ON a.id = h.agent_id LEFT JOIN branches b ON b.id = h.branch_id`
export function handoverDto(r: Row): HandoverDto {
  return {
    id: String(r.id), agent_id: String(r.agent_id), agent_name: String(r.agent_name || 'Agent'), agent_code: r.agent_code ? String(r.agent_code) : null,
    branch_name: r.branch_name ? String(r.branch_name) : null, amount: round2(Number(r.amount) || 0), sb_amount: round2(Number(r.sb_amount) || 0), cod_amount: round2(Number(r.cod_amount) || 0),
    items_count: Number(r.items_count) || 0, status: (String(r.status) as HandoverStatus), requested_at: toIso(r.requested_at), decided_at: toIso(r.decided_at),
    decided_by_name: r.decided_by_name ? String(r.decided_by_name) : null, voucher_no: r.voucher_no ? String(r.voucher_no) : null, reject_reason: r.reject_reason ? String(r.reject_reason) : null,
  }
}
async function itemsOf(company: AppCompany, id: string): Promise<CashItemDto[]> {
  const { rows } = await company.tp.query<Row>(`SELECT source, source_id, customer_name, reference, amount, collected_at FROM cash_handover_items WHERE handover_id = ? ORDER BY collected_at`, [id])
  return rows.map(r => itemDto(String(r.source) === 'cod' ? 'cod' : 'sb', r))
}
async function detailOf(company: AppCompany, row: Row): Promise<HandoverDetailDto> {
  const dto = handoverDto(row)
  const items = await itemsOf(company, dto.id)
  const out: HandoverDetailDto = { ...dto, items }
  if (dto.status === 'accepted' && dto.voucher_no) {
    const v: HandoverVoucherDto = { voucher_no: dto.voucher_no, accepted_at: dto.decided_at, company_name: company.name, branch_name: dto.branch_name, agent_name: dto.agent_name, agent_code: dto.agent_code,
      manager_name: dto.decided_by_name, amount: dto.amount, sb_amount: dto.sb_amount, cod_amount: dto.cod_amount, items }
    out.voucher = v
  }
  return out
}

/** The nearest boss above the agent: a branch manager when there is one on the chain, else the direct boss. */
async function managerOf(company: AppCompany, agentId: string): Promise<{ staffId: string; name: string } | null> {
  const org = await loadOrg(company)
  let cur = org.byStaff.get(agentId)?.reportsTo ?? null
  let first: string | null = null
  const seen = new Set<string>([agentId])
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    first ??= cur
    const a = org.byStaff.get(cur)
    if (a?.level === 'branch_manager') { first = cur; break }
    cur = a?.reportsTo ?? null
  }
  if (!first) return null
  const n = (await company.tp.query<Row>(`SELECT name FROM agents WHERE id = ? LIMIT 1`, [first])).rows[0]
  return { staffId: first, name: String(n?.name || 'Manager') }
}
const userOfStaff = async (company: AppCompany, staffId: string): Promise<string | null> =>
  String((await company.tp.query<Row>(`SELECT id FROM app_users WHERE agent_id = ? AND deleted_at IS NULL AND status = 'active' LIMIT 1`, [staffId])).rows[0]?.id ?? '') || null

// ── agent ─────────────────────────────────────────────────────────────────────────────────
export async function agentCash(company: AppCompany, agentId: string): Promise<AgentCashResponse> {
  const position = await cashPosition(company, agentId)
  const { rows } = await company.tp.query<Row>(`${SELECT_HO} WHERE h.agent_id = ? ORDER BY h.requested_at DESC LIMIT 50`, [agentId])
  const history = rows.map(handoverDto)
  const accepted = history.filter(h => h.status === 'accepted').sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)))[0]
  return { position, history, last_accepted_id: accepted?.id ?? null, manager_name: (await managerOf(company, agentId))?.name ?? null }
}

export async function agentHandoverDetail(company: AppCompany, agentId: string, id: string): Promise<HandoverDetailDto> {
  const r = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.id = ? AND h.agent_id = ? LIMIT 1`, [id, agentId])).rows[0]
  if (!r) fail(404, 'NOT_FOUND', 'Handover not found')
  return detailOf(company, r)
}

/** Everything held and not yet handed over becomes one pending request. Idempotent on client_event_id; one pending request at a time. */
export async function requestHandover(company: AppCompany, user: AppUserCtx, agentId: string, f: Record<string, unknown>): Promise<{ handover: HandoverDetailDto; created: boolean }> {
  only(f, ['client_event_id'])
  const eventId = reqStr(f.client_event_id, 'client_event_id', 8, 64)
  const prior = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.agent_id = ? AND h.client_event_id = ? LIMIT 1`, [agentId, eventId])).rows[0]
  if (prior) return { handover: await detailOf(company, prior), created: false }
  const agent = (await company.tp.query<Row>(`SELECT id, name, branch_id FROM agents WHERE id = ? LIMIT 1`, [agentId])).rows[0]
  if (!agent) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const manager = await managerOf(company, agentId)
  if (!manager) fail(409, 'NO_MANAGER', 'Your branch manager is not set up yet. Ask the office to add you to a manager.')
  const cut = await cutoffOf(company)
  const id = randomUUID()
  const conn = await company.tp.connect()
  let total = 0
  try {
    await conn.query('START TRANSACTION')
    await conn.query(`SELECT id FROM agents WHERE id = ? FOR UPDATE`, [agentId]) // one request at a time per agent
    const pend = await conn.query<Row>(`SELECT id FROM cash_handovers WHERE agent_id = ? AND status = 'pending' LIMIT 1`, [agentId])
    if (pend.rows[0]) { await conn.query('ROLLBACK'); fail(409, 'HANDOVER_PENDING', 'You already have a handover waiting for your manager.') }
    const items = await outstanding(conn as unknown as Q, agentId, cut)
    if (!items.length) { await conn.query('ROLLBACK'); fail(409, 'NOTHING_TO_HAND_OVER', 'There is no cash to hand over.') }
    const sb = round2(items.filter(i => i.source === 'sb').reduce((a, i) => a + i.amount, 0))
    const cod = round2(items.filter(i => i.source === 'cod').reduce((a, i) => a + i.amount, 0))
    total = round2(sb + cod)
    await conn.query(
      `INSERT INTO cash_handovers (id, agent_id, branch_id, client_event_id, amount, sb_amount, cod_amount, items_count, status) VALUES (?,?,?,?,?,?,?,?,'pending')`,
      [id, agentId, agent.branch_id ? String(agent.branch_id) : null, eventId, total, sb, cod, items.length])
    for (const it of items) {
      await conn.query(
        `INSERT INTO cash_handover_items (id, handover_id, source, source_id, customer_name, reference, amount, collected_at) VALUES (?,?,?,?,?,?,?,?)`,
        [randomUUID(), id, it.source, it.source_id, it.customer_name, it.reference, it.amount, it.collected_at ? fmt(new Date(it.collected_at)) : null])
    }
    await conn.query('COMMIT')
  } catch (e) {
    try { await conn.query('ROLLBACK') } catch { /* already rolled back */ }
    if (/ER_DUP_ENTRY|Duplicate entry/i.test(String((e as Error)?.message ?? e))) {
      const again = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.agent_id = ? AND h.client_event_id = ? LIMIT 1`, [agentId, eventId])).rows[0]
      if (again) return { handover: await detailOf(company, again), created: false }
      fail(409, 'CONFLICT', 'Could not create the handover. Try again.')
    }
    throw e
  } finally {
    conn.release()
  }
  await writeAudit(company, user.userId, 'cash_handover_requested', 'cash_handovers', id, null, { agent_id: agentId, amount: total }).catch(() => undefined)
  try {
    const uid = await userOfStaff(company, manager.staffId)
    if (uid) await enqueueNotification(company.tp, {
      userId: uid, type: 'system', channel: 'smartbuy', title: 'Cash handover request', url: `lankahome://mgr-handovers/${id}`, dedupeKey: `handover:${id}:req`,
      body: `${String(agent.name)} wants to hand over Rs ${total.toFixed(2)}. Review the collections and accept.`,
    })
  } catch (e) { console.error('[handover] manager notification failed', e) }
  const row = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.id = ? LIMIT 1`, [id])).rows[0]
  return { handover: await detailOf(company, row), created: true }
}

// ── manager ───────────────────────────────────────────────────────────────────────────────
export async function listForManager(company: AppCompany, scope: StaffScope, status: string | null, limit = 100): Promise<HandoverListResponse> {
  const ids = scope.subtree
  if (!ids.length) return { items: [], pending_count: 0, pending_total: 0 }
  const marks = ids.map(() => '?').join(',')
  const st = status && ['pending', 'accepted', 'rejected'].includes(status) ? status : null
  const { rows } = await company.tp.query<Row>(
    `${SELECT_HO} WHERE h.agent_id IN (${marks}) ${st ? 'AND h.status = ?' : ''} ORDER BY (h.status = 'pending') DESC, h.requested_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`, st ? [...ids, st] : ids)
  const p = (await company.tp.query<Row>(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM cash_handovers WHERE agent_id IN (${marks}) AND status = 'pending'`, ids)).rows[0]
  return { items: rows.map(handoverDto), pending_count: Number(p?.n) || 0, pending_total: round2(Number(p?.t) || 0) }
}
export async function managerHandoverDetail(company: AppCompany, scope: StaffScope, id: string): Promise<HandoverDetailDto> {
  const r = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.id = ? LIMIT 1`, [id])).rows[0]
  if (!r || !scope.subtree.includes(String(r.agent_id))) fail(404, 'NOT_FOUND', 'Handover not found') // outside the manager's team: never reveal it exists
  return detailOf(company, r)
}

async function nextVoucher(company: AppCompany): Promise<string> {
  const ym = new Date(Date.now() + COLOMBO_MS).toISOString().slice(0, 7).replace('-', '')
  const n = Number((await company.tp.query<Row>(`SELECT COUNT(*) n FROM cash_handovers WHERE voucher_no LIKE ?`, [`HV-${ym}-%`])).rows[0]?.n) || 0
  return `HV-${ym}-${String(n + 1).padStart(4, '0')}`
}

/** Accept (issues the voucher) or reject (frees the cash so the agent can hand it over again). Only the manager above the agent; each decision is audited. */
export async function decideHandover(company: AppCompany, user: AppUserCtx, scope: StaffScope, id: string, f: Record<string, unknown>): Promise<HandoverDetailDto> {
  only(f, ['action', 'reason'])
  const action = f.action === 'accept' || f.action === 'reject' ? f.action : fail(400, 'VALIDATION', 'action must be accept or reject')
  const reason = optStr(f.reason, 'reason', 300)
  const cur = await managerHandoverDetail(company, scope, id)
  if (cur.status !== 'pending') {
    if (cur.status === 'accepted' && action === 'accept') return cur // a second tap: the same voucher
    fail(409, 'ALREADY_DECIDED', `This handover was already ${cur.status}.`)
  }
  if (action === 'reject' && !reason) fail(400, 'VALIDATION', 'Enter a reason for rejecting')
  const mgrName = String((await company.tp.query<Row>(`SELECT name FROM agents WHERE id = ? LIMIT 1`, [scope.staffId])).rows[0]?.name ?? user.name ?? 'Manager')
  const conn = await company.tp.connect()
  let voucher: string | null = null
  try {
    await conn.query('START TRANSACTION')
    if (action === 'accept') {
      for (let attempt = 0; attempt < 5 && !voucher; attempt++) {
        const v = await nextVoucher(company)
        try {
          const r = await conn.query(`UPDATE cash_handovers SET status = 'accepted', voucher_no = ?, decided_at = NOW(), decided_by_staff_id = ?, decided_by_name = ? WHERE id = ? AND status = 'pending'`, [v, scope.staffId, mgrName, id])
          if (Number((r.rows as unknown as { affectedRows?: number }).affectedRows ?? 0) < 1) { await conn.query('ROLLBACK'); fail(409, 'ALREADY_DECIDED', 'This handover was just decided by someone else.') }
          voucher = v
        } catch (e) {
          if (!/ER_DUP_ENTRY|Duplicate entry/i.test(String((e as Error)?.message ?? e))) throw e
        }
      }
      if (!voucher) { await conn.query('ROLLBACK'); fail(409, 'CONFLICT', 'Could not issue the voucher. Try again.') }
      // the POS agent-cash report counts the Smart Buy part as cash received from the agent (the COD part never was in that report)
      if (cur.sb_amount > 0 && cur.items_count >= 0) {
        const br = (await conn.query<Row>(`SELECT branch_id FROM cash_handovers WHERE id = ?`, [id])).rows[0]
        if (br?.branch_id) await conn.query(`INSERT IGNORE INTO agent_remittances (id, agent_id, branch_id, amount, method, notes) VALUES (?,?,?,?, 'cash', ?)`, [id, cur.agent_id, String(br.branch_id), cur.sb_amount, `App handover ${voucher}`])
      }
    } else {
      const r = await conn.query(`UPDATE cash_handovers SET status = 'rejected', decided_at = NOW(), decided_by_staff_id = ?, decided_by_name = ?, reject_reason = ? WHERE id = ? AND status = 'pending'`, [scope.staffId, mgrName, reason, id])
      if (Number((r.rows as unknown as { affectedRows?: number }).affectedRows ?? 0) < 1) { await conn.query('ROLLBACK'); fail(409, 'ALREADY_DECIDED', 'This handover was just decided by someone else.') }
      await conn.query(`DELETE FROM cash_handover_items WHERE handover_id = ?`, [id]) // frees the cash: it shows again as "to hand over"
    }
    await conn.query('COMMIT')
  } catch (e) {
    try { await conn.query('ROLLBACK') } catch { /* already rolled back */ }
    throw e
  } finally {
    conn.release()
  }
  await writeAudit(company, user.userId, action === 'accept' ? 'cash_handover_accepted' : 'cash_handover_rejected', 'cash_handovers', id, { status: 'pending' }, { status: action === 'accept' ? 'accepted' : 'rejected', amount: cur.amount, voucher_no: voucher }).catch(() => undefined)
  try {
    const uid = await userOfStaff(company, cur.agent_id)
    if (uid) await enqueueNotification(company.tp, {
      userId: uid, type: 'system', channel: 'smartbuy', url: 'lankahome://commission', dedupeKey: `handover:${id}:${action}`,
      title: action === 'accept' ? 'Handover successful' : 'Handover rejected',
      body: action === 'accept' ? `Your handover of Rs ${cur.amount.toFixed(2)} was accepted. Voucher ${voucher}.` : `Your handover of Rs ${cur.amount.toFixed(2)} was rejected: ${reason}`,
    })
  } catch (e) { console.error('[handover] agent notification failed', e) }
  return managerHandoverDetail(company, scope, id)
}

// ── POS admin report (company key) ──────────────────────────────────────────────────────────
export interface AdminCashRange { from: string; to: string }
export interface AdminCashFilter { from: string; to: string; branch_id?: string | null; agent_id?: string | null; scope_branch_id?: string | null }
/** Per agent: who they collected from and when, what they handed over and when it was accepted, with the bills/receipts. Dates are Colombo days (inclusive). */
export async function adminCashReport(company: AppCompany, f: AdminCashFilter) {
  const fromUtc = fmt(new Date(Date.parse(`${f.from}T00:00:00Z`) - COLOMBO_MS))
  const toUtc = fmt(new Date(Date.parse(`${f.to}T00:00:00Z`) + 24 * 3600 * 1000 - COLOMBO_MS))
  const branch = f.scope_branch_id || f.branch_id || null
  const aw: string[] = []; const ap: unknown[] = []
  if (branch) { aw.push('a.branch_id = ?'); ap.push(branch) }
  if (f.agent_id) { aw.push('a.id = ?'); ap.push(f.agent_id) }
  const agents = (await company.tp.query<Row>(`SELECT a.id, a.name, a.code, a.branch_id, b.name AS branch_name FROM agents a LEFT JOIN branches b ON b.id = a.branch_id ${aw.length ? 'WHERE ' + aw.join(' AND ') : ''} ORDER BY a.name`, ap)).rows
  const ids = agents.map(a => String(a.id))
  if (!ids.length) return { range: { from: f.from, to: f.to }, agents: [], collections: [], handovers: [], totals: { collected: 0, sb: 0, cod: 0, handed_over: 0, outstanding: 0 } }
  const marks = ids.map(() => '?').join(',')
  const sb = (await company.tp.query<Row>(
    `SELECT ac.agent_id, cc.id AS source_id, cc.amount, cc.paid_at AS collected_at, cc.receipt_number AS reference, cu.name AS customer_name, cc.status,
            (SELECT hi.handover_id FROM cash_handover_items hi WHERE hi.source = 'sb' AND hi.source_id = cc.id LIMIT 1) AS handover_id
       FROM app_collections ac JOIN chit_contributions cc ON cc.id = ac.contribution_id LEFT JOIN chit_members m ON m.id = cc.member_id LEFT JOIN customers cu ON cu.id = m.customer_id
      WHERE ac.agent_id IN (${marks}) AND cc.method = 'cash' AND cc.status IN ('approved','pending_verification') AND cc.paid_at >= ? AND cc.paid_at < ? ORDER BY cc.paid_at`, [...ids, fromUtc, toUtc])).rows
  const cod = (await company.tp.query<Row>(
    `SELECT o.assigned_agent_id AS agent_id, o.id AS source_id, o.cod_cash_collected AS amount, o.delivered_at AS collected_at, o.order_number AS reference, o.customer_name,
            (SELECT hi.handover_id FROM cash_handover_items hi WHERE hi.source = 'cod' AND hi.source_id = o.id LIMIT 1) AS handover_id
       FROM customer_orders o WHERE o.assigned_agent_id IN (${marks}) AND o.status = 'delivered' AND o.cod_cash_collected > 0 AND o.delivered_at >= ? AND o.delivered_at < ? ORDER BY o.delivered_at`, [...ids, fromUtc, toUtc])).rows
  const hos = (await company.tp.query<Row>(`${SELECT_HO} WHERE h.agent_id IN (${marks}) AND h.requested_at >= ? AND h.requested_at < ? ORDER BY h.requested_at`, [...ids, fromUtc, toUtc])).rows
  const hoStatus = new Map(hos.map(h => [String(h.id), String(h.status)]))
  const collections = [
    ...sb.map(r => ({ agent_id: String(r.agent_id), ...itemDto('sb', r), handover_id: r.handover_id ? String(r.handover_id) : null, handover_status: r.handover_id ? (hoStatus.get(String(r.handover_id)) ?? 'accepted') : 'not_handed_over' })),
    ...cod.map(r => ({ agent_id: String(r.agent_id), ...itemDto('cod', r), handover_id: r.handover_id ? String(r.handover_id) : null, handover_status: r.handover_id ? (hoStatus.get(String(r.handover_id)) ?? 'accepted') : 'not_handed_over' })),
  ].sort((a, b) => String(a.collected_at).localeCompare(String(b.collected_at)))
  const handovers = hos.map(handoverDto)
  const per = agents.map(a => {
    const id = String(a.id)
    const mine = collections.filter(c => c.agent_id === id)
    const handed = handovers.filter(h => h.agent_id === id && h.status === 'accepted')
    return {
      agent_id: id, agent_name: String(a.name), agent_code: a.code ? String(a.code) : null, branch_id: a.branch_id ? String(a.branch_id) : null, branch_name: a.branch_name ? String(a.branch_name) : null,
      collected: round2(mine.reduce((s, c) => s + c.amount, 0)), sb: round2(mine.filter(c => c.source === 'sb').reduce((s, c) => s + c.amount, 0)), cod: round2(mine.filter(c => c.source === 'cod').reduce((s, c) => s + c.amount, 0)),
      handed_over: round2(handed.reduce((s, h) => s + h.amount, 0)), outstanding: round2(mine.filter(c => c.handover_status === 'not_handed_over' || c.handover_status === 'pending').reduce((s, c) => s + c.amount, 0)),
      collections_count: mine.length, handovers_count: handovers.filter(h => h.agent_id === id).length,
    }
  }).filter(p => p.collections_count > 0 || p.handovers_count > 0 || f.agent_id)
  const sum = (k: 'collected' | 'sb' | 'cod' | 'handed_over' | 'outstanding') => round2(per.reduce((s, p) => s + p[k], 0))
  return { range: { from: f.from, to: f.to }, agents: per, collections, handovers, totals: { collected: sum('collected'), sb: sum('sb'), cod: sum('cod'), handed_over: sum('handed_over'), outstanding: sum('outstanding') } }
}
