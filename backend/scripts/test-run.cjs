// `npm test`: seed a fresh, uniquely named LOCAL test tenant, run the backend suites against it, delete it.
// Needs the local dev server on TEST_BASE_URL/SEED_BASE_URL (default http://localhost:3000) and local MySQL.
const { spawnSync } = require('child_process')
const path = require('path')
const os = require('os')
const fs = require('fs')

const root = path.resolve(__dirname, '..')
const out = path.join(os.tmpdir(), `np-seed-${Date.now()}-${process.pid}.json`)
const env = { ...process.env, SEED_FRESH: '1', SEED_OUTPUT: out, SEED_FILE: out }
const run = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...env, ...extra } })

let code = 1
try {
  const seed = run(['--env-file=.env', 'scripts/run-ts.cjs', 'scripts/seed-app-test-company.ts'])
  if (seed.status !== 0 || !fs.existsSync(out)) { console.error('Seeding the fresh test tenant failed.'); process.exit(1) }
  const t = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/app-api.test.mjs', 'tests/join.test.mjs', 'tests/sync-tz.test.mjs', 'tests/banners.test.mjs', 'tests/email.test.mjs', 'tests/updates.test.mjs', 'tests/wallet-sync.test.mjs', 'tests/deadlock-retry.test.mjs'])
  code = t.status ?? 1
  // Changes product units, so it runs after the API suites.
  const u = run(['--env-file=.env', '--test', 'tests/unit-assign.test.mjs'])
  code = code || (u.status ?? 1)
  // Adds its own agents, so it runs apart from the suites that list them.
  const a = run(['--env-file=.env', '--test', 'tests/staff-activity.test.mjs'])
  code = code || (a.status ?? 1)
  // The push sender, with Expo stubbed. It works the job queue itself, so it runs apart.
  const p = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/push-sender.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (p.status ?? 1)
  // Puts a stub row in every synced table, so it runs apart.
  const w = run(['--env-file=.env', '--test', 'tests/sync-window.test.mjs'])
  code = code || (w.status ?? 1)
  // Adds bills, a wallet debit and a pending collection to the seeded agent's members (removed afterwards), so it runs apart.
  const mp = run(['--env-file=.env', '--test', 'tests/member-profile.test.mjs'])
  code = code || (mp.status ?? 1)
  // Buy for customer (M6): adds members, a wallet, orders and holds for the seeded agent (removed afterwards), so it runs apart.
  const bf = run(['--env-file=.env', '--test', 'tests/buy-for-customer.test.mjs'])
  code = code || (bf.status ?? 1)
  // SMS gateway (N): pure unit counter, the engine against the DB with a fake provider, and the admin API (test-mode provider; nothing is ever sent).
  const su = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/sms-units.test.mjs'])
  code = code || (su.status ?? 1)
  const se = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/sms-engine.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (se.status ?? 1)
  const sa = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/sms-admin.test.mjs'])
  code = code || (sa.status ?? 1)
  // Reminders (P5): the cadence rules (pure), then the reminder engine and the Smart Buy / refund triggers against the tenant (fixtures removed afterwards).
  const sr = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/sms-reminder-rules.test.mjs'])
  code = code || (sr.status ?? 1)
  const sm = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/sms-reminders.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (sm.status ?? 1)
  // Feature switches (P6b): the pure rules, then the role / per-person switches over HTTP (restrictions are removed afterwards).
  const ft = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/features.test.mjs'])
  code = code || (ft.status ?? 1)
  const fa = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/features-api.test.mjs'])
  code = code || (fa.status ?? 1)
  // Invite-only launch switch (app_settings.invite_only): register refusal, /status, sign-in unaffected; restores the setting afterwards.
  const io = run(['--env-file=.env', '--test', 'tests/invite-only.test.mjs'])
  code = code || (io.status ?? 1)
  // P6c: staff-sheet rules (pure), then the import / office-staff / bulk-login / branch-scope tests (fake people, removed afterwards).
  const sp = run(['--env-file=.env', '--experimental-strip-types', '--no-warnings', '--test', 'tests/staff-import-map.test.mjs'])
  code = code || (sp.status ?? 1)
  const s6 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/staff-p6c.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s6.status ?? 1)
  // P7 + staff edit: edit audit and branch scope, dashboard / report figures, ranges, grouping, scope isolation.
  const s7 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/staff-p7.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s7.status ?? 1)
  // M7: agent registers a Smart Buy customer + membership fee: payment gate, two SMS, receipt, fee setting, dashboard scope.
  const s8 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/member-reg-m7.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s8.status ?? 1)
  // v1.1 B: wallet spend needs a texted 6-digit code (expiry, tries, one spend per code, SMS off = no code).
  const s9 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/wallet-otp.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s9.status ?? 1)
  // v1.2: forgot password by SMS code (expiry, tries, one use, rate limit, gateway off = old path).
  const s11 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/password-reset-sms.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s11.status ?? 1)
  // v1.2: "Add member" (direct, no payment, address mandatory, optional NIC photos), the separate first-payment bill, and the unpaid flags.
  const s12 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/add-member.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s12.status ?? 1)
  // v1.5: scheme assignment, seats, join commission, scheme-less customers.
  const sa5 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/scheme-assign.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (sa5.status ?? 1)
  // v1.4: winners announcement + award approval (wallet credit exactly once).
  const v16 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/vc16.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (v16.status ?? 1)
  const wn = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/winners.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (wn.status ?? 1)
  // v1.2: cash handover (position, one request at a time, manager accept/reject + voucher, scope, POS admin report).
  const s13 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/handover.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s13.status ?? 1)
  // v1.2: field visits (address + live location saved, manager sees the whole team's visits, POS admin list filters).
  const s14 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/field-visits.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s14.status ?? 1)
  // v1.1 C: a new order is reported to the registering agent and the admin number.
  const s10 = run(['--env-file=.env', 'scripts/run-ts.cjs', 'tests/order-alerts.test.ts'], { POS_DISABLE_AUTO_MIGRATIONS: '1' })
  code = code || (s10.status ?? 1)
  // Wipes the test tenant's business data, so it runs alone and last.
  const c = run(['--env-file=.env', '--test', 'tests/clear-data.test.mjs'])
  code = code || (c.status ?? 1)
} finally {
  if (fs.existsSync(out)) run(['--env-file=.env', 'scripts/run-ts.cjs', 'scripts/seed-app-test-company.ts', '--cleanup'])
}
process.exit(code)
