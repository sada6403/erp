#!/usr/bin/env bash
# v1.1 staging smoke test. STAGING ONLY. Keys come from the environment and are never printed.
set -u
: "${STG_API:?}"; : "${APP_KEY:?}"; : "${POS_KEY:?}"; : "${CRON_SECRET:?}"
B="$STG_API/api/app/v1"
pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1"; fail=$((fail+1)); }
code() { curl -s -o /tmp/smoke.out -w '%{http_code}' "$@"; }
pos() { code -H "x-api-key: $POS_KEY" -H 'content-type: application/json' "$@"; }

[ "$(code -H "x-app-key: $APP_KEY" "$B/status")" = 200 ] && ok "status reachable" || bad "status reachable"
[ "$(code -H 'x-api-key: wrong' "$B/admin/staff/report")" = 401 ] && ok "bad POS key refused" || bad "bad POS key refused"
[ "$(pos "$B/admin/staff/report?range=today&group_by=branch")" = 200 ] && ok "staff report today by branch" || bad "staff report today by branch"
[ "$(pos "$B/admin/staff/report?range=custom&from=2020-01-01&to=2021-12-31")" = 400 ] && ok "range over 93 days refused" || bad "range over 93 days refused"

# 1. real SMS (needs TEST_PHONE and a staging gateway token; with provider=dryrun this is a dry run)
if [ -n "${TEST_PHONE:-}" ]; then
  c=$(pos -X POST -d "{\"phone\":\"$TEST_PHONE\"}" "$B/admin/sms/test")
  { [ "$c" = 200 ] && grep -q '"result":"sent"' /tmp/smoke.out; } && ok "sms test send (check the phone)" || bad "sms test send ($c)"
else echo "SKIP  sms test send (TEST_PHONE not set)"; fi

# 2. reminder run twice: second run must not queue more (idempotent). Set the SMS provider to dryrun first.
r() { curl -s -X POST -H "x-cron-secret: $CRON_SECRET" "$B/cron/sms-reminders"; }
a=$(r); b=$(r)
[ -n "$a" ] && [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$B/cron/sms-reminders")" = 401 ] && ok "reminders: needs the cron secret" || bad "reminders: needs the cron secret"
echo "INFO  first run : ${a:0:300}"; echo "INFO  second run: ${b:0:300}  (queued counts must be 0)"

# 3. staff import preview writes nothing
before=$(pos "$B/admin/staff/overview" >/dev/null; cat /tmp/smoke.out | head -c 4000 | md5sum)
c=$(pos -X POST -d '{"rows":[{"name":"Smoke Test One","mobile":"0770000001","nic":"199012345678","position":"Field Officer","branch":"Nowhere"},{"name":"","mobile":"123","position":"Cook"}]}' "$B/admin/staff/import/preview")
[ "$c" = 200 ] && ok "import preview answers" || bad "import preview ($c)"
after=$(pos "$B/admin/staff/overview" >/dev/null; cat /tmp/smoke.out | head -c 4000 | md5sum)
[ "$before" = "$after" ] && ok "import preview wrote nothing" || bad "import preview changed staff overview"

# 4. Smart Buy off -> 403 for an agent (turn the staging smartbuy module off first)
if [ -n "${AGENT_TOKEN:-}" ]; then
  c=$(code -H "x-app-key: $APP_KEY" -H "authorization: Bearer $AGENT_TOKEN" "$B/smartbuy/me/schemes")
  [ "$c" = 403 ] && ok "smart buy off -> 403" || bad "smart buy off -> $c (module still on?)"
else echo "SKIP  smart buy off (AGENT_TOKEN not set)"; fi

echo; echo "passed=$pass failed=$fail"; [ "$fail" = 0 ]
