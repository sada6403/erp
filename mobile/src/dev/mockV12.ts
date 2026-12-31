/**
 * DEV ONLY (v1.2 screens): mock answers for cash handover, field visits, the manager screens and the add-member flow, so each can be seen without a backend.
 * Registered from mockAdapter.ts, which Metro strips from release bundles. Fake people and money only.
 */
import type { CashItemDto, HandoverDetailDto, HandoverDto } from '@contracts/cash';
import type { TeamVisitDto, VisitDto } from '@contracts/staff';

type On = (method: string, pattern: string, h: (c: { method: string; path: string; params: Record<string, string>; body: any; query: Record<string, any> }) => unknown) => void;
type Err = new (status: number, code: string, message: string) => Error;

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const item = (source: 'sb' | 'cod', id: string, name: string, ref: string, amount: number, min: number): CashItemDto => ({ source, source_id: id, customer_name: name, reference: ref, amount, collected_at: ago(min) });

const ITEMS: CashItemDto[] = [
  item('sb', 'c1', 'Sunil Jayawardena', 'RC-1042', 2500, 50), item('sb', 'c2', 'Nimal Bandara', 'RC-1043', 1000, 130), item('cod', 'o1', 'Anura Kumara', 'NP-ORD-8991', 6800, 200),
  item('sb', 'c3', 'Kamala Perera', 'RC-1044', 1500, 300),
];
const sum = (xs: CashItemDto[]) => Math.round(xs.reduce((s, i) => s + i.amount, 0) * 100) / 100;

type State = { pending: HandoverDetailDto | null; history: HandoverDetailDto[]; held: CashItemDto[]; seq: number };
const st: State = { pending: null, history: [], held: [...ITEMS], seq: 1 };

const base = (id: string, items: CashItemDto[], status: HandoverDto['status']): HandoverDetailDto => ({
  id, agent_id: 'ag1', agent_name: 'Kasun Fernando', agent_code: 'KDY-07', branch_name: 'Kandy Main', amount: sum(items), sb_amount: sum(items.filter((i) => i.source === 'sb')), cod_amount: sum(items.filter((i) => i.source === 'cod')),
  items_count: items.length, status, requested_at: ago(5), decided_at: null, decided_by_name: null, voucher_no: null, reject_reason: null, items,
});
// an older, already accepted handover so the history is not empty
st.history.push({ ...base('h0', [item('sb', 'x1', 'Priyanthi Silva', 'RC-1001', 3000, 4000), item('cod', 'x2', 'Ruwan Dias', 'NP-ORD-8700', 4200, 4100)], 'accepted'), requested_at: ago(3000), decided_at: ago(2950), decided_by_name: 'Dilani Wickramasinghe', voucher_no: 'HV-202612-0001' });

const position = () => {
  const held = st.held; const pend = st.pending?.items ?? [];
  const sb = sum(held.filter((i) => i.source === 'sb')); const cod = sum(held.filter((i) => i.source === 'cod'));
  return { sb_cash: sb, cod_cash: cod, to_hand_over: sum(held), pending_handover: sum(pend), pending_handover_id: st.pending?.id ?? null, collected_total: Math.round((sum(held) + sum(pend)) * 100) / 100, items: held };
};
const dto = (h: HandoverDetailDto): HandoverDto => { const { items: _i, voucher: _v, ...rest } = h; return rest; };
const voucher = (h: HandoverDetailDto) => ({ voucher_no: h.voucher_no ?? '', accepted_at: h.decided_at, company_name: 'TK Fresh Choice', branch_name: h.branch_name, agent_name: h.agent_name, agent_code: h.agent_code, manager_name: h.decided_by_name, amount: h.amount, sb_amount: h.sb_amount, cod_amount: h.cod_amount, items: h.items });
const detail = (h: HandoverDetailDto): HandoverDetailDto => (h.status === 'accepted' ? { ...h, voucher: voucher(h) } : h);

const visit = (id: string, staff: string, code: string, name: string, outcome: VisitDto['outcome'], addr: string | null, min: number, gps = true): TeamVisitDto => ({
  id, staff_id: staff, customer_id: null, prospect_name: name, prospect_phone: null, lat: gps ? 7.2906 : null, lng: gps ? 80.6337 : null, gps_missing: !gps, visited_at: ago(min), outcome, reason: null,
  follow_up_at: null, notes: null, client_event_id: id, address: addr, accuracy_m: gps ? 9 : null, staff_name: staff === 'ag1' ? 'Kasun Fernando' : 'Malini Rathnayake', staff_code: code, branch_id: 'b1', branch_name: 'Kandy Main', customer_name: null,
});
const TEAM_VISITS: TeamVisitDto[] = [
  visit('v1', 'ag1', 'KDY-07', 'Lanka Stores', 'purchased', '12 Temple Road, Kandy', 25), visit('v2', 'ag2', 'KDY-09', 'Sri Bakery', 'come_back', '45 Peradeniya Rd, Kandy', 70),
  visit('v3', 'ag1', 'KDY-07', 'Hill View Cafe', 'not_at_home', null, 160, false), visit('v4', 'ag2', 'KDY-09', 'Green Leaf Mart', 'already_member', 'Katugastota Rd, Kandy', 240),
];
let myVisits: VisitDto[] = [TEAM_VISITS[0], TEAM_VISITS[2]].map(({ staff_name: _a, staff_code: _b, branch_id: _c, branch_name: _d, customer_name: _e, ...v }) => v);

export function registerV12(on: On, HttpError: Err, who: () => string | null) {
  // ── agent: cash ──
  on('GET', '/agent/cash', () => ({
    position: position(), history: [...(st.pending ? [dto(st.pending)] : []), ...st.history.map(dto)], last_accepted_id: st.history[0]?.status === 'accepted' ? st.history[0].id : null, manager_name: 'Dilani Wickramasinghe',
  }));
  on('POST', '/agent/cash/handovers', () => {
    if (st.pending) throw new HttpError(409, 'HANDOVER_PENDING', 'pending');
    if (!st.held.length) throw new HttpError(409, 'NOTHING_TO_HAND_OVER', 'nothing');
    st.pending = base(`h${++st.seq}`, st.held, 'pending'); st.held = [];
    return dto(st.pending);
  });
  on('GET', '/agent/cash/handovers/:id', ({ params }) => {
    const h = [st.pending, ...st.history].find((x) => x?.id === params.id);
    if (!h) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    return detail(h);
  });
  // ── manager: handovers ──
  const all = () => [...(st.pending ? [st.pending] : []), ...st.history];
  on('GET', '/staff/handovers', ({ query }) => {
    const items = all().filter((h) => !query.status || h.status === query.status);
    return { items: items.map(dto), pending_count: st.pending ? 1 : 0, pending_total: st.pending?.amount ?? 0 };
  });
  on('GET', '/staff/handovers/:id', ({ params }) => {
    const h = all().find((x) => x.id === params.id);
    if (!h) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    return detail(h);
  });
  on('POST', '/staff/handovers/:id/decision', ({ params, body }) => {
    const h = st.pending;
    if (!h || h.id !== params.id) throw new HttpError(409, 'ALREADY_DECIDED', 'decided');
    if (body.action === 'reject') { st.held = [...h.items]; st.pending = null; return { ...h, status: 'rejected', reject_reason: body.reason ?? '' }; }
    const done: HandoverDetailDto = { ...h, status: 'accepted', decided_at: new Date().toISOString(), decided_by_name: 'Dilani Wickramasinghe', voucher_no: `HV-202612-${String(st.seq + 1).padStart(4, '0')}` };
    st.history.unshift(done); st.pending = null;
    return detail(done);
  });
  // ── add member / first payment ──
  const receipt = (fee: number) => ({ receipt_number: 'MR-5001', issued_at: new Date().toISOString(), company_name: 'TK Fresh Choice', branch_name: 'Kandy Main', customer_name: 'Kamala Perera', member_no: 'NP-1100', scheme_name: 'Mahogany & Teak Scheme', fee_amount: fee, cycle_no: 1, frequency: 'weekly', agent_name: 'Kasun Fernando', agent_code: 'KDY-07', collected_by: 'Kasun Fernando' });
  on('POST', '/agent/registrations/add', () => ({ id: 'reg1', created: true, member_id: 'm3', customer_id: 'cu3', member_no: 'NP-1100', login_created: true, invite_sms: 'not_sent', receipt_sms: 'not_collected', login_fallback: { user_id: 'NP-1100', temp_password: 'Demo-Only-1' }, payment_collected: false, receipt: receipt(0) }));
  on('POST', '/agent/members/:id/first-payment', ({ body }) => ({ id: 'reg1', created: true, member_id: 'm3', payment_collected: true, receipt_sms: 'queued', receipt: receipt(Number(body.fee_amount ?? 1500)) }));
  // ── visits ──
  on('GET', '/visits/today', () => ({ visits: myVisits, follow_ups: [] }));
  on('POST', '/visits', ({ body }) => {
    const v: VisitDto = { id: `m${Date.now()}`, staff_id: 'ag1', customer_id: null, prospect_name: body.prospect_name ?? null, prospect_phone: body.prospect_phone ?? null, lat: body.lat ?? null, lng: body.lng ?? null, gps_missing: body.lat == null,
      visited_at: new Date().toISOString(), outcome: body.outcome, reason: null, follow_up_at: null, notes: body.notes ?? null, client_event_id: body.client_event_id, address: body.address ?? null, accuracy_m: body.accuracy_m ?? null };
    myVisits = [v, ...myVisits];
    return { visit: v, duplicate: false };
  });
  on('GET', '/visits/report', () => ({ period: new Date().toISOString().slice(0, 7), items: [] }));
  on('GET', '/staff/visits', ({ query }) => {
    const items = TEAM_VISITS.filter((v) => !query.staff_id || v.staff_id === query.staff_id);
    return { range: { from_day: new Date().toISOString().slice(0, 10), to_day: new Date().toISOString().slice(0, 10) }, items, total: items.length };
  });
  // ── manager: dashboard / team / person ──
  const perf = (id: string, name: string, code: string, level: string, achieved: number, target: number, team: number) => ({
    staff_id: id, name, code, level, period: new Date().toISOString().slice(0, 7), target, target_source: 'own', registrations_target: null, sales_net: achieved * 0.6, contributions: achieved * 0.4, achieved,
    registrations: 3, achievement_pct: target ? Math.round((achieved / target) * 100) : null, team_size: team,
  });
  on('GET', '/staff/me/dashboard', () => {
    const mgr = (who() ?? '').toUpperCase().includes('MANAGER');
    if (!mgr) throw new HttpError(403, 'FORBIDDEN', 'Not part of the sales team');
    return { level: 'branch_manager', period: new Date().toISOString().slice(0, 7), performance: perf('mgr1', 'Dilani Wickramasinghe', 'KDY-01', 'branch_manager', 482000, 600000, 2), team_size: 2, visits_today: TEAM_VISITS.length, follow_ups_due: 1 };
  });
  on('GET', '/staff/schemes', () => ({ items: [
    { id: 'sch-open', scheme_number: 'SB-1', name: 'Gold Saver (open)', status: 'active', assignment_type: 'open', contribution_amount: 2000, frequency: 'monthly', cycle_count: 12, chit_value: 24000, capacity: 50, joined: 31, slots_remaining: 19, commission_pct: 5, commission_per_member: 1200, next_draw_date: null, assigned_agents: [] },
    { id: 'sch-asg', scheme_number: 'SB-2', name: 'Silver Saver', status: 'active', assignment_type: 'assigned', contribution_amount: 1000, frequency: 'weekly', cycle_count: 24, chit_value: 12000, capacity: 20, joined: 8, slots_remaining: 12, commission_pct: 0, commission_per_member: 0, next_draw_date: null, assigned_agents: [{ id: 'a1', name: 'Nimal Perera', code: 'AG001' }] },
  ] }));
  on('GET', '/staff/team', () => ({
    period: new Date().toISOString().slice(0, 7), me: 'mgr1',
    items: [{ ...perf('mgr1', 'Dilani Wickramasinghe', 'KDY-01', 'branch_manager', 482000, 600000, 2), reports_to: null }, { ...perf('ag1', 'Kasun Fernando', 'KDY-07', 'field_officer', 231000, 300000, 0), reports_to: 'mgr1' }, { ...perf('ag2', 'Malini Rathnayake', 'KDY-09', 'field_officer', 187000, 250000, 0), reports_to: 'mgr1' }],
  }));
  on('GET', '/staff/:id/detail', ({ params }) => ({
    staff_id: params.id, period: new Date().toISOString().slice(0, 7), performance: perf(params.id, params.id === 'ag2' ? 'Malini Rathnayake' : 'Kasun Fernando', params.id === 'ag2' ? 'KDY-09' : 'KDY-07', 'field_officer', 231000, 300000, 0),
    sales: [{ invoice_number: 'INV-2041', created_at: ago(300), total: 18500, wallet_part: 0, customer_name: 'Lanka Stores' }], collections: [{ id: 'k1', paid_at: ago(50), amount: 2500, status: 'approved', member_name: 'Sunil Jayawardena', receipt_number: 'RC-1042' }],
    visits: TEAM_VISITS.filter((v) => v.staff_id === params.id).map(({ staff_name: _a, staff_code: _b, branch_id: _c, branch_name: _d, customer_name: _e, ...v }) => v),
    deliveries: [{ id: 'd1', order_number: 'NP-ORD-8991', customer_name: 'Anura Kumara', status: 'delivered', delivered_at: ago(200), total: 6800, cod_cash: 6800 }],
    members_added: [{ id: 'mm1', full_name: 'Kamala Perera', created_at: ago(400), payment_collected: false, fee_amount: 1500 }, { id: 'mm2', full_name: 'Ruwan Dias', created_at: ago(900), payment_collected: true, fee_amount: 1500 }],
    handovers: st.history.map((h) => ({ id: h.id, amount: h.amount, status: h.status, requested_at: h.requested_at, decided_at: h.decided_at, voucher_no: h.voucher_no, reject_reason: null })),
  }));
  on('GET', '/staff/customers/:id', ({ params }) => ({
    id: params.id, name: 'Kamala Perera', phone_masked: '077****102', address: '12 Lake Road, Kandy', registered_at: ago(400),
    memberships: [{ member_id: 'mem1', scheme_id: 'sch-open', scheme_name: 'Gold Saver', scheme_number: 'SB-1', frequency: 'monthly', status: 'active', join_order: 4, joined_at: ago(400), contributions_paid: 0, contribution_amount: 2000, agent_id: 'ag1', agent_name: 'Kasun Fernando', agent_code: 'KDY-07', due_date: new Date().toISOString().slice(0, 10), balance_due: 2000, is_late: false, arrears: 0, first_payment_pending: true }],
    payments: [], visits: [{ id: 'v1', visited_at: ago(120), outcome: 'interested', notes: 'Will pay on Friday', staff_name: 'Kasun Fernando' }],
  }));
  on('GET', '/staff/visits/:id', ({ params }) => TEAM_VISITS.find((v) => v.id === params.id) ?? TEAM_VISITS[0]);
  on('GET', '/staff/registrations', () => ({ items: [] }));
  // Dev mock only: the real route /staff/report exists since P7 (it is not new in vc12).
  const fig = (sales: number, coll: number, target: number) => ({ sales_amount: sales, invoices: 4, orders: 2, on_behalf_orders: 1, orders_amount: sales / 2, members: 12, new_members: 2, sb_registered: 1, sb_fees: 1500, collections: coll, collections_waiting: 0, achieved: sales + coll, target, achievement_pct: target ? Math.round(((sales + coll) / target) * 100) : null, overdue: 1 });
  on('GET', '/staff/report', ({ query }) => {
    const day = new Date().toISOString().slice(0, 10);
    const mk = (id: string, name: string, code: string, sales: number, coll: number, target: number) => ({ staff_id: id, code, name, status: 'active', branch_id: 'b1', branch_name: 'Kandy Main', region_id: 'r1', region_name: 'Central', level: 'field_officer', reports_to: 'mgr1', ...fig(sales, coll, target) });
    return {
      range: { preset: query.range ?? 'today', from_day: day, to_day: day, from: `${day}T00:00:00Z`, to: `${day}T23:59:59Z`, days: 1 }, group_by: query.group_by ?? 'staff', scope: 'ids',
      totals: { ...fig(60000, 7200, 18000), people: 2 }, staff: [mk('ag1', 'Kasun Fernando', 'KDY-07', 38000, 4200, 10000), mk('ag2', 'Malini Rathnayake', 'KDY-09', 22000, 3000, 8000)],
      groups: [{ key: 'b1', name: 'Kandy Main', people: 2, ...fig(60000, 7200, 18000) }],
    };
  });
}
