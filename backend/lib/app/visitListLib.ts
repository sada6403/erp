// v1.2: field visits of a team (manager app) or of the whole company / one branch (POS admin), with the person, branch, customer and place.
// Scope is decided by the caller (`ReportScope`): the server, never the client, says whose visits may be listed.
import type { AppCompany } from './context'
import { toIso } from './http'
import type { ReportRange, ReportScope } from './staffReportLib'
import { visitDto, type VisitDto } from './staffLib'

type Row = Record<string, unknown>
export type TeamVisit = VisitDto & { staff_name: string; staff_code: string | null; branch_id: string | null; branch_name: string | null; customer_name: string | null }
export type VisitFilter = { staff_id?: string | null; branch_id?: string | null; visit_id?: string | null }

export async function fieldVisitList(company: AppCompany, scope: ReportScope, range: ReportRange, f: VisitFilter = {}, limit = 500): Promise<{ items: TeamVisit[]; total: number }> {
  const where: string[] = []; const args: unknown[] = []
  if (scope.kind === 'branch') { where.push('a.branch_id = ?'); args.push(scope.branchId) }
  else if (scope.kind === 'ids') {
    if (!scope.ids.length) return { items: [], total: 0 }
    where.push(`v.staff_id IN (${scope.ids.map(() => '?').join(',')})`); args.push(...scope.ids)
  }
  if (f.branch_id) { where.push('a.branch_id = ?'); args.push(f.branch_id) }
  if (f.staff_id) { where.push('v.staff_id = ?'); args.push(f.staff_id) }
  if (f.visit_id) { where.push('v.id = ?'); args.push(f.visit_id) }
  where.push('v.visited_at >= ?', 'v.visited_at < ?'); args.push(range.from, range.to)
  const from = `FROM field_visits v JOIN agents a ON a.id = v.staff_id LEFT JOIN branches b ON b.id = a.branch_id LEFT JOIN customers c ON c.id = v.customer_id WHERE ${where.join(' AND ')}`
  const total = await company.tp.query<Row>(`SELECT COUNT(*) n ${from}`, args)
  const { rows } = await company.tp.query<Row>(
    `SELECT v.*, a.name AS staff_name, a.code AS staff_code, a.branch_id AS branch_id, b.name AS branch_name, c.name AS customer_name ${from} ORDER BY v.visited_at DESC LIMIT ${Math.min(Math.max(limit, 1), 2000)}`, args)
  return {
    total: Number(total.rows[0]?.n ?? 0) || 0,
    items: rows.map(r => ({
      ...visitDto(r), visited_at: toIso(r.visited_at), staff_name: String(r.staff_name ?? ''), staff_code: r.staff_code ? String(r.staff_code) : null,
      branch_id: r.branch_id ? String(r.branch_id) : null, branch_name: r.branch_name ? String(r.branch_name) : null, customer_name: r.customer_name ? String(r.customer_name) : null,
    })),
  }
}
