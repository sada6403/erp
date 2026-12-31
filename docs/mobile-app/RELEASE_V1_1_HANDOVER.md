# v1.1 release handover (prepared 2026-12-26, nothing here has been run on production)

Branch `release/v1.1`. Audience: Moni (owner) and the main developer. **Every step below is a production
action and needs Moni's go in chat first.** No secret values appear in this file; secrets are only named.

## 0. What ships

| Part | Version | Where it comes from |
|---|---|---|
| Desktop POS | 2.12.0 (`package.json`) | `npm run build:win` -> `release/Enterprise POS ERP Setup 2.12.0.exe` (+ `.blockmap`, `latest.yml`) |
| Backend (Next.js + MySQL) | tip of `release/v1.1` | `docker compose up -d --build` from `backend/` (or the pm2 `pos-backend` flow in PRODUCTION_RUNBOOK section 3) |
| Mobile app | 1.1.0, versionCode 11 (`mobile/app.config.ts`, production only) | signed AAB from EAS (section 6) |

New cloud tables/columns are additive and are created on the first API hit per company by
`ensureTenantCompatibility` (`backend/lib/appSchema.ts`). Nothing to run by hand:
`smartbuy_nic_verifiers`, `agent_proxy_sessions`, `agent_proxy_attempts`, `smartbuy_wallet_reviews`,
`smartbuy_wallet_holds`, `wallet_spend_otps`, `sms_settings`, `sms_templates`, `sms_log`, `sms_suppressions`,
`delivery_verification`, `app_role_features`, `app_user_feature_overrides`, `staff_profiles`,
`smartbuy_registrations` (+ `cycle_no`, `contribution_id`), and on `customer_orders`:
`placed_by_agent_id`, `on_behalf_of_customer_id`, `wallet_transaction_id`.

## 1. Environment variables (set BEFORE the backend deploy; never print them)

| Variable | Why | Notes |
|---|---|---|
| `APP_NIC_PEPPER` | key for the NIC check used by "Buy for customer" | set once, never change (changing it makes stored NIC verifiers unreadable). Falls back to a key derived from `JWT_SECRET` if unset. |
| `SMS_TOKEN_KEY` | encrypts the SMS API token and queued message bodies at rest | **set it before any `JWT_SECRET` rotation**, otherwise stored SMS values can no longer be read. Falls back to a `JWT_SECRET`-derived key. |
| `EMAIL_MODE=production` | the default restricted mode suppresses mail | already required by the 2026-11 email work. |
| `BACKUP_ENCRYPTION_KEY` | 64 hex chars, backup encryption | already required (PRODUCTION_RUNBOOK). |
| `APP_PUSH_ENABLED`, `EXPO_ACCESS_TOKEN` | push sending | leave OFF until step 8 (arm the scheduler). |
| `CRON_SECRET` | guards `/cron/*` routes | do not rotate or print. |

Do not set `SMS_DISABLE_DRAIN` in production (test-only switch that stops the queue from sending).

## 2. Order of work (each line needs Moni's go)

1. **Backup + restore test** (PRODUCTION_RUNBOOK section 1).
2. **Env keys** from section 1 on the VPS (`APP_NIC_PEPPER`, `SMS_TOKEN_KEY`, confirm `EMAIL_MODE`, `BACKUP_ENCRYPTION_KEY`). Pipe any config read through `scripts/mask-secrets.mjs`.
3. **POS desktop first** (branch PCs): section 4. The new POS screens read the cloud, but they only call routes that exist after the backend deploy, and old backends ignore the new POS calls, so POS-first is safe and the app-visible change comes with step 4.
4. **Backend deploy** (merge `release/v1.1` to `main`; only `main` auto-deploys on a push to `backend/`): section 5. Check: `/api/health`, one POS sync, `GET /api/app/v1/status` with the real App Key, pm2 logs quiet for 5 minutes.
5. **Text.lk token + enable SMS events** in the POS (Admin -> App Control -> SMS): enter the token (stored encrypted, only the last 4 characters are ever shown), set the sender ID, press **Test send to your own number**, then switch the gateway on and enable the events in section 7. Until then the app says "login SMS could not be sent, ask the office" and nothing is texted.
6. **Admin alert numbers** (Online Store settings in the POS): the phone numbers that get the new-order text and the POS bell. Leave blank to keep alerts off.
7. **SMS languages** (POS -> App Control -> SMS -> "Languages in every SMS"): default is English + Tamil, which keeps each text to 3-4 SMS units. Sinhala is a tick-box; turning it on needs no rebuild (the Sinhala template fields are kept). The unit/cost estimate follows the setting.
8. **Smart Buy first payments**: nothing to switch on. Existing schemes use their own first-period amount.
9. **Arm the scheduler** (stop-and-ask item): push scheduler (`APP_PUSH_ENABLED`, FCM/Expo credentials) and the `/cron/sms-reminders` cron. Do not arm both on the same day as the deploy.
10. **Signed Play build** (section 6), internal testing track, then production.

## 3. Rollback

- Backend: redeploy the previous image / `git revert` the merge; the schema changes are additive, so the old code keeps working.
- POS: republish the previous installer **and** `latest.yml` to BOTH update directories (section 4).
- App: do not promote the Play release; keep 1.0.x live.

## 4. Desktop POS 2.12.0

Build (already done locally, not published):

```
cd <repo root>
npm ci
npm run build:win          # tsc electron + vite build + electron-builder --win
```

Output: `release/Enterprise POS ERP Setup 2.12.0.exe`, its `.blockmap`, and `release/latest.yml`.

Built locally on 2026-12-26 from `release/v1.1` (not signed with a code-signing certificate, same as earlier releases; not published):
size 96,386,916 bytes, SHA-256 `dc3be4647f38a34282dfb8174c3093f68a3426774ca8cc12c44c4d094cf2330b` (rebuilt from commit `d0bf812`).
Copies are in `Claude outputs/v1.1-release-2026-12-26/` in the main checkout (untracked). Rebuild from the final merged commit before publishing if anything changes after this build.

Publish (Moni's go only). The updater polls the IP form of the URL, the human download page uses the domain,
so **both** directories must be updated (see memory note "VPS dual update dirs"):

```
/var/www/updates          # https://updates.nfplantation.com/
/var/www/html/updates     # http://<vps-ip>/updates/  (what the Electron updater actually polls)
```

Use the existing privileged publisher script (`scripts/` shell publisher, Unix line endings) rather than copying by hand.
Check on one branch PC: it shows 2.12.0 after restart, a counter sale works, one app order converts to an invoice.

## 5. Backend deploy

```
ssh nfvps
cd <backend dir>
git pull origin main             # after the merge; only main auto-deploys
docker compose up -d --build     # or the pm2 reload of pos-backend as in PRODUCTION_RUNBOOK section 3
curl -s https://posadmin.nfplantation.com/api/health -H "x-api-key: <sync key>"   # key from the secret store, never pasted into logs
```

## 6. Signed production mobile build (vc11 / 1.1.0; vc9 and vc10 were built but never uploaded to production). Needs Moni's keystore and passwords

`mobile/eas.json` profile `production`: `app-bundle`, `ANDROID_PACKAGE=nfgroups.naturefarming.app`,
`credentialsSource: remote` (the Play upload key lives in EAS credentials; the local copy is
`C:\secure\nf-keys\nf-upload-NEW.jks`, alias `nf-upload`; compare fingerprints with
`mobile/scripts/compare-upload-key.ps1` before uploading). Environment `production` in EAS must hold
`API_BASE_URL`, `APP_KEY`, `GOOGLE_SERVICES_FILE` (the script refuses placeholders).

```
cd mobile
.\scripts\build-production.ps1      # checks EAS env vars, runs tsc + jest, then: eas build --platform android --profile production
```

Equivalent manual command: `npx eas-cli@latest build --platform android --profile production`.
`versionCode` is 11 in `app.config.ts`; it must be bumped by hand for every further Play upload.
After the build: check the AAB size, install with `bundletool`, log in with a reviewer account, place a TEST order.

**Play Console declarations for this release:** Bluetooth printing is new. The manifest declares
`BLUETOOTH_CONNECT` (runtime permission, asked when an agent first taps Print; confirmed on the device) and the
legacy `BLUETOOTH` for Android 11 and older. `BLUETOOTH_SCAN`, `BLUETOOTH_ADVERTISE` and `BLUETOOTH_ADMIN` are removed:
the app prints only to a printer the user already paired in phone settings. Declare "nearby devices" for the
receipt printer in the permissions form. `npm run check:play-manifest` passes on the merged manifest.

Exact commands for the signed build (run by Moni on the machine that holds the keystore; never paste passwords here):

```
cd "<repo>\mobile"
git checkout release/v1.1 && git pull          # or the merged main commit
npx eas-cli@latest login                        # once
npx eas-cli@latest env:list production          # API_BASE_URL, APP_KEY, GOOGLE_SERVICES_FILE must exist
.\scripts\compare-upload-key.ps1                # fingerprint of C:\secure\nf-keys\nf-upload-NEW.jks (alias nf-upload) must match Play's upload key
.\scripts\build-production.ps1                  # tsc + jest + eas build --platform android --profile production (versionCode 11, 1.1.0)
npm run check:play-manifest                      # after a local prebuild, if you build locally instead of on EAS
```

The Bluetooth printer module (`mobile/modules/bt-printer/android`) is now tracked in git (it was ignored before, so a clean EAS build had no printer support). A fresh checkout builds it without extra steps.

## 6a. Launch changes in vc11 (login-first, invite-only, credentials fallback, new design)

Built from commit `4e6d4c6` (branch `launch/v1.1-ux`, same tip as `release/v1.1`). Nothing here is deployed.

**Login-first and invite-only (`INVITE_ONLY` flag).**
- The app opens on the login screen; there is no guest browsing. Signed-in features are unchanged.
- `mobile/app.config.ts`: `INVITE_ONLY = process.env.INVITE_ONLY !== '0'` (exposed as `extra.inviteOnly`). Default is ON: the Sign-up entry is hidden and the login screen shows an "Invitation only" note.
  To reopen public sign-up without code changes, build with `INVITE_ONLY=0`.
- Server switch (needs the backend deploy below): `app_settings.invite_only` (key `invite_only`, default empty = off). `/api/app/v1/status` returns `invite_only: true|false|null`; when it is `1`, `POST /auth/register` answers `403 INVITE_ONLY`.
  The app uses the server value when present (`resolveInviteOnly(server, buildDefault)`), else the build default. Setting it to `0` reopens sign-up without a new build.
- Until the backend is deployed and `invite_only=1` is set (a production data edit, needs Moni's go), invite-only is enforced only inside the app; a client calling the API directly could still register.

**Credentials after agent registration.**
- Server side already queued the `customer_invite` SMS (section 7) when an agent registers a customer; respects the gateway on/off switch and the customer's language.
- New: `registerMember` may return a one-time `login_fallback { user_id, temp_password }`, only when a login was created, the member number is new, and the invite SMS was NOT queued (gateway/event off, or sending skipped). It is never logged, stored or returned on a replay.
- The agent app shows it in a masked box (Show/Hide) with a "Send on WhatsApp" button. While the SMS gateway is OFF in production, agents will always get this fallback; once Text.lk and `customer_invite` are enabled, SMS is the default and the box does not appear.
- Tests: `backend/tests/member-reg-m7.test.ts` (MR-12) and `backend/tests/invite-only.test.mjs` (IO-1..4), both wired in `backend/scripts/test-run.cjs`.

**Design system.**
- Tokens/components: `mobile/src/theme/tokens.ts`, `mobile/src/components/launch.tsx` (SectionLabel, Heading, HeroCard, StatusPill, DetailRow/Card, OrderStepper, LangToggle, ActiveOrderCard), plus restyled Card/Button/Text/Field.
- Light page, white 16px cards, solid brand header (logo left, EN/தமிழ் toggle and bell right), amber full-width primary buttons, labeled stepper Placed -> Assigned -> On the way -> Delivered.
- Customer tabs are now Home / Order / Track / Account (Categories is reachable from the Home category pills and `/categories`; the colour-theme picker was removed). Track has an order-number lookup. Settings is grouped into cards. Agent screens and Smart Buy use the same system; English Smart Buy tab labels were shortened (Schemes, Draws, Shop).
- Before/after screenshots: `Claude outputs/v1.1-fixes-2026-12-29/launch-screenshots/`. Wallet/passbook screens are black in screenshots by design (screen capture is blocked).

**Backend deploy for these changes (hold until Moni says go).** Only `backend/` changes are involved (no schema change; `invite_only` is a settings row). Order: merge to main -> Deploy VPS action -> then, with Moni's go, set `app_settings.invite_only=1` for the production company.

## 6b. vc12 (1.1.0, versionCode 12): agent and manager features + POS admin pages

Branch `feature/vc12` (on top of `launch/v1.1-ux`). Nothing here is deployed, pushed or uploaded. The new server routes do not exist in production until the backend is deployed, so a vc12 app talking to the current server shows the old behaviour or an error on those screens.

| Area | What changed | Needs the SMS gateway? |
|---|---|---|
| Forgot password | Mobile number -> OTP by SMS (event `password_reset_otp`) -> new password. 10 min expiry, 5 tries, 45 s resend, 5 per hour per user; OTP and password are never logged. With the gateway or event OFF it falls back to the email code / branch request exactly as before. | Yes for the SMS code; works without (fallback) |
| Add member | One "Add member" button, address required, NIC photos optional, no approval. Login sent by SMS (`customer_invite`); with SMS OFF the agent gets the one-time credentials box + WhatsApp. | Optional (WhatsApp fallback) |
| First payment bill | Separate later action per member; creates the receipt, SMS `membership_receipt` to the customer, agent can print. Members with an unpaid first payment or overdue period blink red. | Receipt SMS only; the bill itself works without |
| Cash and handover | Earnings page shows commission, total cash collected (Smart Buy + COD), to hand over. Handover notifies the branch manager (in-app push, not SMS), manager accepts -> voucher `HV-YYYYMM-NNNN`, agent sees "Handover successful", totals reset. History on both sides. | No |
| Field visits | Address field, reliable live location (permission/denied/off/timeout messages, recent-fix fallback, accuracy), manager list of team visits. | No |
| Manager access | POS -> App Access -> Import tab: add a Branch Manager (with branch) next to Director/AGM; manager screens show deliveries, members added, handovers and visits of everyone below them; the "Switch to field officer view" button (Me screen and the Settings role switch) is removed. | No |
| POS admin | New pages: Staff & Sales -> Agent Cash & Handovers, Staff & Sales -> Field Visits (date / branch / agent filters, Excel and PDF export). Same permission as the staff dashboard (`staff_reports`); a branch role sees its branch only. | No |

**Schema (additive only, created automatically by `ensureTenantCompatibility`):** tables `password_reset_otps`, `cash_handovers`, `cash_handover_items`; columns `smartbuy_registrations.nic_front_ref/nic_back_ref`, `customer_orders.cod_cash_collected`, `field_visits.address/accuracy_m`. New setting `app_settings.handover_start` (YYYY-MM-DD, default empty): when set, cash collected before that day is not counted. New SMS event `password_reset_otp` (enable in section 7 together with the others).

**Caveats.**
- COD cash is counted only for orders completed after the backend deploy (the amount is stored at delivery completion; older orders are never counted, no backfill).
- Smart Buy cash already collected before the deploy counts as "to hand over" unless `handover_start` is set to the deploy day (a production data edit, needs Moni's go).
- On acceptance only the Smart Buy part is mirrored into `agent_remittances`; COD cash is tracked by the handover itself.
- Tests: backend `password-reset-sms`, `add-member`, `handover`, `field-visits` (all wired in `scripts/test-run.cjs`); mobile jest (all suites); POS vitest `cashHandoverExport`, `fieldVisitExport`.

## 6c. vc13 (1.1.0, versionCode 13): small fixes on top of vc12

- Forgot-password reset-code header now follows the channel: "texted to your mobile number" for the SMS code, "emailed" only for the email fallback.
- Visit "Use my current location" re-verified on the dev client against a local backend: latitude/longitude, accuracy and the place name are saved (`gps_missing = 0`).
- Manager "Staff activity" uses `GET /staff/report` (in production since P7, not new). The "Something went wrong" seen in the vc12 screenshots was the dev mock missing that route, not the server. "Field visits of my team" uses the new `GET /staff/visits`, which needs the backend deploy.
- vc13 replaces vc12; upload only one of them.

## 6d. vc14 (1.1.0, versionCode 14): update prompt, manager profile fix, winners

- **Backend deployed 2026-12-31** (merge of feature/vc12 into main). `invite_only=1` and `handover_start=2026-12-31` set; SMS event `password_reset_otp` switched on (it was the only one of the 30 still off, which made Forgot password fall back to the email/branch request).
- **Update prompt:** one rule (`decideUpdate`) for the blocking screen and the soft sheet, from the POS App Versions settings: forced when below the minimum version OR when the latest version is marked critical; soft otherwise. "Update now" opens the app's Google Play page. Note: the check compares the version NAME (1.1.0), so a new Play build with the same name will not prompt; bump the name (e.g. 1.1.1) and publish it in POS > App Versions.
- **Manager > agent profile logging out:** the screen read `deliveries / members_added / handovers`, which only the vc12 backend sends. On the older server it threw and the app restarted to the sign-in screen. Fixed by the deploy, and the screen now tolerates the missing lists.
- **Winners announcement (POS + backend + app):** POS > Smart Buy > Announce Winners lists every draw winner. Announce notifies every member of the scheme (the winner gets a personal message) and shows the winner on the Smart Buy dashboard card. Approve credits the winner's wallet once (ledger line id = announcement id; a repeat or parallel call changes nothing) and is refused when the winner already took the prize as a product. New cloud-only table `winner_announcements` (additive). Super Admin only.

## 6e. vc15 (1.1.0, versionCode 15) + POS 2.14.0: scheme assignment, mandatory scheme on add, scheme commission

- **Assignment (POS > Smart Buy > Schemes, create form and the scheme's Edit):** Open (all branches and agents add customers and see it; the default, and what every existing scheme is) or Assigned (one agent or a group; only they can add customers to it and only they see it in the app). Cloud: `chit_schemes.assignment_type` + new synced table `scheme_agent_assignments` (additive; POS and cloud both migrate on start). The server enforces it (add member, join request, assign-scheme); the app only displays it. The public "open schemes" list never shows an assigned scheme.
- **Agent app:** a Schemes list (details, product value, seats left "need N more members" with a progress bar, commission per customer) from the Members screen; Add member now starts with choosing a scheme (a full or closed scheme cannot be chosen), then the form. No more scheme-less add (the server refuses an add without `scheme_id`).
- **Commission:** adding a customer to a scheme writes ONE commission line for that agent (`commission_ledger`, source `chit_members`, notes `scheme_join`, status pending manager approval, the normal approval flow) = the scheme's Agent Commission % x product value. It is in the same transaction as the member, so a retry cannot add it twice. It shows in the agent's Commission screen as "Scheme join commission". **To avoid paying the same customer twice, the POS no longer computes commission at redemption for a member that already has a `scheme_join` line.** Schemes with Agent Commission 0% add nothing.
- **Customers added before this (scheme-less):** they had no member row, so they never showed in the list. They now appear first in Members as "No scheme yet" with a "Choose scheme" action (`POST /agent/members/assign-scheme`: same checks, same commission; no new SMS because their login was already sent).
- **Managers:** new Schemes tab (`GET /staff/schemes`): every open scheme plus assigned schemes that have an agent inside the manager's own team, with seats and commission.

## 6f. vc16 (1.1.0, versionCode 16) + POS 2.15.0: manager detail views, winner video, reminders, activate-with-assignment (NOT deployed, NOT published)
- Manager app: Team cards share one width (the level is a small marker row, no ragged indent); bottom-tab icons sit on one centre line. Tap a customer, an agent or a visit/reminder to open a full detail screen (`mgr-customer/[id]` from `GET /staff/customers/[id]`, `mgr-visit/[id]` from `GET /staff/visits/[id]`). A manager never sees the NIC.
- Agent registrations: every field is kept (NIC number, address, notes) and shows in POS Customers -> History -> "Registered by an agent" (Super Admin only), with the NIC photos. Photos are shrunk to at most 1 MB on the phone (`expo-image-manipulator`) and again on the server.
- Winners: the POS announce screen has an optional video link (http/https). It shows to every customer of the scheme in the app. Announcing sends an in-app notification to the scheme's customers, an SMS (event `sb_winner_announced`, off until enabled) and an in-app notice to the agents and managers above them.
- Payment reminders: monthly and weekly due steps are now one day before and on the due day (customers: app + SMS; agents: one daily digest). Pending schemes are included, so a first payment that was never made shows at once. POS Payment Reminders / Outstanding now list every unpaid cycle, not only the current one. The POS no longer messages customers itself (the cloud engine is the single sender).
- Schemes: the template stays in Scheme Catalog. A new scheme is created without an assignment; **Activate** under Running Schemes asks Open or Assigned (one or more agents) and goes live in one step (`chits:activate`). Open = every agent of every branch can add customers and sees it.
- Deploy notes: additive columns only (`winner_announcements.video_url`, `customers.nic/notes`, `smartbuy_registrations.nic_number/address`). The reminder engine has no scheduler yet: call `/cron/sms-reminders` hourly (or enable the in-process runner) after Moni says go.
- NIC is now stored as typed in the cloud customer / registration rows (Moni's explicit request); the join-request 30-day NIC wipe is unchanged.

## 7. SMS events to enable (POS -> App Control -> SMS), in this order

1. `customer_invite` (login text when an agent registers a customer)
2. `membership_receipt` (first-payment receipt text; always sent after the invite)
3. `wallet_spend_otp` (6-digit code, 5 minutes, English + Tamil by default; without it the wallet cannot be used and the customer is told to pay on delivery)
4. `order_admin_alert` (new app order text to the admin alert numbers and the agent)
5. `wallet_credited` (optional)

Keep marketing/reminder events off until the scheduler step. Customers can opt out of reminders and news
in the app (Settings -> Notification settings); transactional texts (codes, bills, order updates) are always sent.

## 8. Known open items (not blockers for the deploy unless stated)

- First contributions collected at registration skip Agent Cash, so there is no `agent_remittances` record for them (they are visible read-only in "Collected by agents").
- Masked-NIC retention rule, PR #2 login changes, ONL-1001 numbering, cron secret rotation, M3 agent gaps, branch-order fix, desktop version placeholder, Tamil/Sinhala native-speaker review, the removed POS "Smart Buy membership fee" setting.
- Integration suites `sales-force`, `agent-collections` and `tk-pos-to-app` only run against a staging seed and were not run.
- Printing to a physical Bluetooth printer is not verified: the code path was exercised on a real phone (permission prompt, Bluetooth-off message, out-of-range message) but no printer was in range. Test one receipt print on the first real device before announcing it.
- After a token refresh, an error on the retried request used to sign the user out; fixed in `d0bf812` (regression test in `mobile/__tests__/apiClient.test.ts`). Re-verify on the final APK that a wrong/expired wallet code shows its message instead of the login screen.
- `tests/sync-tz.test.mjs` is a known failure (timezone cursor test).
