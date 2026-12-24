# Mobile app decisions (Run 1)

| Date | Decision | Why |
|---|---|---|
| 2026-11-07 | Local dev uses the already-running MySQL80 service on 127.0.0.1:3306 (no Docker). | Docker is not installed; backend/.env already points at localhost. |
| 2026-11-07 | Skills copied from `.agent/skills` to `.claude/skills` and kept in sync. | Kickoff section 3. |
| 2026-11-07 | App JWTs are signed with a secret derived (HMAC) from `JWT_SECRET`, payload `portal:'app'`; refresh tokens are opaque, hashed, rotating with family reuse detection. | An app token can never validate as an admin/POS/superadmin token and no new secret has to be provisioned. |
| 2026-11-07 | `app_users.member_no` = Smart Buy `paper_reference_code` if present, else generated `NP-<n>`. Login accepts phone, member no, agent code or paper reference. | One memorable id for people who do not use phone numbers; matches the paper records. |
| 2026-11-07 | An app account is linked to a customer/agent only through trusted paths (POS invite endpoint, seed). Self-registration never links to existing POS customers by phone. | Prevents someone taking over another person's Smart Buy history by typing their phone number. |
| 2026-11-07 | Cloud `products` gained the POS-only columns (`not_for_sale`, `sale_by`, `is_manage_stock`, `enable_emi`, ...) plus `is_online` (default 1), `slug`, `gallery`. | The app needs them and the sync was silently dropping them; additive and defaulted. |
| 2026-11-07 | Variant sync fix: desktop now enqueues `product_variants` / `product_variant_stocks` / `product_attribute_values`; backend `RELATED_KEYS` extended. | Variants never reached the cloud, so app variant pickers were empty. |
| 2026-11-07 | Delivery OTP is a deterministic HMAC of the order id (customer sees it in the app; salted hash in `delivery_otp_hash`); complete is idempotent by `event_id`, wrong codes limited per order and per IP. | No plaintext OTP stored, works offline-replay safe, nothing to expire or resend. |
| 2026-11-07 | `stock_reservations` are committed at order create and released on dispatched/delivered/cancelled/returned, via a post-commit hook in `sync/push` for POS-side changes. | Stock stays held while the order is in flight and is returned if it is cancelled. |
| 2026-11-07 | Tax is added ON TOP of `products.selling_price` like a POS counter sale (superseded 2026-11-07, see below); only `products.discount_pct` is applied (the `discounts` table is ignored); price is locked at order time. | Matches how the POS shows prices; keeps the quote simple and auditable. |
| 2026-11-07 | Notifications are queued in `notification_jobs` and sent by `/api/app/v1/cron/notifications`; Expo push and WhatsApp Cloud API are dry-run unless their flags are set. Invite messages are click-to-chat (`wa.me`) only. | Stop-list: never send real WhatsApp/push during this run. |
| 2026-11-07 | Existing real-company products need a one-time re-push from the POS after deploy, and the new tables/columns migrate on first API hit. Both are deploy-time events and need Moni's approval. | Defaults on the new product columns are not the real values until the desktop re-syncs. |
| 2026-11-07 | `master.companies.app_key` is `CHAR(36)` (`npk_` + 32 hex), generated from Super Admin; previous key honoured for a grace period. | Mirrors the existing api_key/company_key rotation pattern. |
| 2026-11-07 | Mobile route names: only `(shop)/index` serves `/`; Smart Buy home is `/schemes` and agent home is `/deliveries` (not `/`). Role groups share one `RoleLayout` (Tabs + custom bottom bar); root-level screens (settings, join, notifications) use `Frame`. | Expo Router resolves group folders to the same URL, so three `index` files would collide. A landing redirect in the root layout sends agents/members to their home. |
| 2026-11-07 | Dev mocks are an axios adapter in `mobile/src/dev/mockAdapter.ts`, `require`d only inside `if (__DEV__ && ENV.useMocks)` in `src/api/instance.ts`; the Quick Login role buttons sit behind the same flag. | Metro folds `__DEV__` to false in release bundles; verified with `expo export` that no mock strings are in the Android bundle. |
| 2026-11-07 | Fonts (Plus Jakarta Sans, Noto Sans Tamil/Sinhala, JetBrains Mono) are bundled as .ttf in `mobile/assets/fonts`, loaded with expo-font. | Works offline from first launch, no runtime dependency on @expo-google-fonts, and Tamil/Sinhala glyphs never fall back to a clipped system font. |
| 2026-11-07 | Add-to-cart works offline; only checkout / Place order is guarded (opens the Buy-later sheet when offline or `ordering_enabled` is false). | Customers can still build a basket on a bad connection; the server quote is the only source of final prices. |
| 2026-11-07 | No coupon field and no barcode-scan button in v1.0 checkout/search. | The contracts have no coupon in `QuoteRequest`, and scanning needs expo-camera, which is not in the approved library list. |
| 2026-11-07 | Wrote a small `zodResolver` (`src/lib/zodResolver.ts`) instead of adding @hookform/resolvers; zod messages are i18n keys. | @hookform/resolvers is not in AGENTS.md section 4; this keeps validation messages translatable. |
| 2026-11-07 | Offline delivery-OTP check uses a pure-JS `sha256` (`src/lib/sha256.ts`) against `delivery_otp_hash = "salt$sha256(salt+otp)"` (matches `backend/lib/app/security.ts`). The field is not yet on `AgentDeliveryDto`, so it is read as optional (`DeliveryOfflineOtp`). | Lets the agent reject a wrong code with no signal; the server still re-verifies on upload. Needs workstream A to expose the field. |
| 2026-11-07 | Gradients are drawn as stacked colour bands (`Gradient` component). | expo-linear-gradient is not in the approved list. |
| 2026-11-07 | `mobile/.npmrc` sets `legacy-peer-deps=true`; `react-native-nitro-modules` added as the peer of react-native-mmkv v4; `@react-native/jest-preset` and ESLint 9 added as dev tools. | Expo SDK 58 peers (react-dom 19.3.1 vs react 19.3.0) fail a strict install; MMKV v4 needs nitro; jest-expo and eslint-config-expo need these versions to run. |
| 2026-11-07 | `typedRoutes` is off and `baseUrl` was removed from `mobile/tsconfig.json` (paths are relative). | TypeScript 6 deprecates baseUrl; typed routes would block the dynamic `router.push` calls used for deep links. |
| 2026-11-07 | Features outside v1.0 (draw video playback, spend wallet in shop, Join request submit, Bluetooth printing, agent cash collection) render `ComingSoon` / disabled controls when `__DEV__` is false; dev builds show a basic preview. Draw video, wallet, statement, join and delete-account screens call `usePreventScreenCapture`. | Matches the kickoff v1.0 scope; no invented data is ever shown in production. |
| 2026-11-07 | POS App Access / Online Store pages are Super Admin only (`permissions.all`), enforced in the route (`RequireSuperAdmin`), the nav (`adminOnly` "Mobile App" group) and again in every `appAccess:*` / `onlineStore:*` IPC handler. | Branch Managers must not see or reach credential and storefront controls. |
| 2026-11-07 | Invite click-to-chat URLs (which embed the temp password) stay in main-process memory (`PendingChatStore`, one-shot, 30 min TTL). The renderer only gets an opaque `dispatch_id`; `appAccess:openChat` validates `https://wa.me/<digits>` and calls `shell.openExternal`. Audit rows never contain the message. Bulk invites are a one-at-a-time queue with a manual "I pressed Send" step. | Password never reaches the UI/logs; nothing is ever sent automatically. |
| 2026-11-07 | Cloud admin calls (`GET/POST /api/app/v1/admin/app-access*`) go through new `CloudApi.appAccess*` methods from the main process with the sync key. | Sync key must never reach the renderer. |
| 2026-11-07 | App Access candidates come from local `customers` (+ `chit_members` = Smart Buy) and `agents`; they are matched to app accounts by agent code or normalised phone. "Re-send temp password" reuses the invite endpoint (new temp password, resolves pending reset requests, revokes sessions). | The list endpoint has no customer_id/agent_id; the invite endpoint is the only trusted way to issue credentials. |
| 2026-11-07 | `app_settings` rows are written with `id = setting_key` (same as backend `setSetting`); keys limited to ordering_enabled, maintenance_message, min_app_version, delivery_flat_fee, delivery_free_over, download_link. | Keeps POS and backend writes on one row per key. |
| 2026-11-07 | Orders: `orders:assignAgent` is allowed for the same roles as `orders:updateStatus` (all/employees/pos), branch-scoped, and only agents of the order's branch can be assigned. | Dispatch is a branch-level job; the new pages themselves stay admin-only. |

| 2026-11-07 | Moni approved the extra mobile libraries (nitro-modules, expo-device/constants/linking/splash-screen/system-ui/status-bar, jest/eslint/RNTL dev tools); listed in AGENTS.md section 4. | Moni's answer in chat; future runs must not ask again. |
| 2026-11-07 | POS gets a "Convert app order to invoice" action (v1.0): one invoice per app order (idempotent, links `customer_orders.invoice_id` <-> `invoices.source_order_id`), reuses the `invoices:create` core (stock, FIFO batches, sync) and takes `customer_order_items.unit_price` as the locked price; price edits need a price-edit role + reason + audit row; payment follows the order; short stock blocks conversion. | Moni's answer in chat; prevents re-pricing of app orders. |
| 2026-11-07 | Delivery fee is an invoice-level `invoices.delivery_fee` that is included in `total_amount` (no stock/FIFO/commission line). COD due on the invoice = order total (items + fee). Reports show it separately (Transaction report "Delivery income" card, `analytics:salesSummary.total_delivery_income`). | Moni: invoice total must equal what the customer pays and the agent collects; smaller and safer than a synthetic product line. |
| 2026-11-07 | App-order tax: prices are tax-inclusive; the tax portion is extracted (`price * rate / (100 + rate)`) into `invoice_items.tax_amount` / `invoices.tax_amount`, never dropped, and the total equals the price the customer saw. The app shows "Prices include taxes" on product detail and checkout. | Moni approved on condition tax reports stay correct. Note: a normal POS counter sale adds tax on top (exclusive); app orders cannot, because the customer was quoted the inclusive price. |
| 2026-11-07 | New columns `customer_orders.invoice_id`, `invoices.source_order_id` (unique) and `invoices.delivery_fee` approved. Added in `ensureTenantCompatibility` (via `appSchema.ts`) and the desktop migration. Rollout order: backend first, then desktop; deploy only with Moni's approval. | Moni's answer in chat. |
| 2026-11-07 | **Tax on top (supersedes tax-inclusive rows above).** Displayed price = `round2(round2(selling_price*(1-discount%)) * (1+tax_rate%))`, computed on the server in the catalog (`catalogLib.priceOf/variantPrice`), search/suggest/filter/sort and `/checkout/quote`. Line money uses the counter rounding (`taxable=round2(net*qty)`, `tax=round2(taxable*rate/100)`, `line_total=taxable+tax`). `tax_rate=0` is unchanged. The free-delivery threshold compares the tax-inclusive subtotal; delivery is not taxed. | Moni: the app must show and charge the same final price as the counter. |
| 2026-11-07 | Orders snapshot `customer_order_items.net_unit_price`, `tax_rate`, `tax_amount` at order time (cloud via `appSchema.ts`, desktop migration). Convert-to-invoice sends the net price and locked rate through the normal counter path, so the app invoice equals a counter sale (subtotal, tax, total). Legacy orders without a snapshot and lines with an overridden price keep the tax inside the price (extracted, never dropped). | Exact parity to the cent; approved by Moni. Rollout: backend first, then desktop, only with approval. |

## Agent dashboard extras are derived server-side (real data only)
`GET /agent/dashboard` now returns an optional `extras` object: on_duty, branch_name, families_served (distinct customers delivered + chit members), smartbuy_members, cod_to_collect (open unpaid COD orders), on_time_pct (delivered within 24 h of order creation), rank_label/rank_detail/tier (rank by this month's commission among active agents of the same branch; Tier 1 = top 3, Tier 2 = 4-10), goal (from `agents.monthly_target`, only when > 0), incentive_banner (when drops are pending) and badges (Century Club >= 100 deliveries, Quick Courier >= 95% on time with >= 10 deliveries, Top Enroller >= 25 members). Customer rating and review count have no data source, so they stay hidden. The app renders whatever is present and hides the rest.

## 2026-11-08 Sales force (Run 3): open questions and the defaults I will use
Nothing here is built until the demo design is approved. Defaults 1-3 and 5-12 approved by Moni on 2026-11-08 (3 and 6 still to confirm with the company); 4 changed and 13 added the same day.

| # | Question | Default |
|---|---|---|
| 1 | One app role per level, or one role plus a level? | One `staff` app role; the level (`level_key`) is read server-side from `staff_assignments`. |
| 2 | Where does the hierarchy live? | New synced `staff_assignments`; `agents.position` stays a free-text label. |
| 3 | Director / AGM / Manager scope | All company-wide, ordered by rank; AGM sees Manager and below, Manager sees Zonal and below. | **Confirm with company.**
| 4 | What counts as "achieved"? (**changed 2026-11-08 after design review**) | Money achievement = invoiced sales **net of returns/cancellations** + Smart Buy contributions **actually collected**, **excluding invoices paid with the Smart Buy wallet** (that money was already counted as contributions). Smart Buy **registrations** are a separate count KPI with their own optional target and do **not** add to the money amount. Period = calendar month, by payment/invoice date. |
| 5 | Manager target | Roll-up of the team's active targets, unless the manager has an override target. |
| 6 | Salary threshold and slabs | Global per level, default threshold 50%, overridable per person; basic salary entered in the POS. | **Confirm with company.** Slab rates in the demo (1.5% / 3% / 4.5%) are placeholders; the calculation reads slabs, threshold and basic salary from `salary_rules` / `commission_slabs`, never from code.
| 7 | GPS denied during a visit | Visit is saved with `gps_missing` and shown to the manager. |
| 8 | Visit photos | Private storage, kept 180 days. |
| 9 | Follow-up reminders | Local scheduled notification at the follow-up time; server push fallback only after a scheduler is approved. |
| 10 | Card gateway | PayHere sandbox only; amount taken from the server record on the signed callback. |
| 11 | Existing `agents.monthly_target` | Kept as the fallback target until `staff_targets` has a row for the period. |
| 12 | Reassign customers/members | Allowed only between Field Officers inside the caller's scope; ledger lines already approved keep their original agent. |
| 13 | Attribution (**new**) | Credit goes to the officer assigned to the customer **at the time of the sale/collection**; the `agent_id` is stored on the transaction. Reassigning a customer or member never moves past credit. |

## 2026-11-10 Step 1 bug fixes (decisions)
| Topic | Decision |
|---|---|
| COD collected | `POST /agent/deliveries/:id/complete` now settles COD **in one transaction on the cloud**: order `paid_amount = total_amount` + `payment_status='paid'`; if the order has an invoice, a `payments` row (`cash`, ref `COD <order no>`) is added, `invoices.paid_amount = total`, `due_amount = 0`, `status='paid'`, and `customers.outstanding` is reduced by the due. The payment/invoice/customer rows sync to POS through the normal sync tables. Idempotent: replays return the stored receipt; an order with no invoice yet just gets `paid_amount`, and `convertToInvoice` already invoices it as paid. Test: `app-api.test.mjs` delivery test. |
| Cash to collect | The agent delivery detail hides the "Cash to collect / Prepaid" card once delivered, and the list card hides the amount/Prepaid label when done. |
| Timezone | **Store UTC, show Asia/Colombo.** Backend: every MySQL connection runs `SET time_zone='+00:00'` (`lib/db.ts`), so `NOW()` is UTC even when the DB server is +05:30 (the local PC was, so times were 5h30 ahead). API sends ISO-8601 with `Z`. App: `formatDate/formatTime/thisMonth/flashDealsEnd` use a fixed +05:30 offset (Sri Lanka has no DST), independent of the phone's timezone. POS: `src/lib/datetime.ts` (`parseUtc` for bare SQLite timestamps, `installColomboDefault` makes `toLocale*String` default to Asia/Colombo). Tests: backend timezone test, mobile format test (run under UTC, Los Angeles and Colombo), POS `datetime.test.ts`. **Known follow-up (Step 4):** POS report filters group by `date(created_at)` = UTC date, so sales between 18:30 and 24:00 UTC fall on the next Colombo day; to be checked per report. |
| Coupon hint | The fake "Try: PLANT2026" text is gone from the en/ta/si promo placeholder and error. The coupon box stays disabled in production (no coupon endpoint) and only works with dev mocks. |
| EAS production env | `mobile/eas.json` production profile carries `ANDROID_PACKAGE`, `API_BASE_URL`, `APP_KEY` = `__SET_AT_BUILD__`. `app.config.ts` **throws** on a production build if any is missing or still a placeholder, so a placeholder can never ship. Real values are put in at build time on the build machine (copy `eas.json`, replace the three values, build) and are never committed. |

## 2026-11-10 Step 3 company details from POS (decisions)
| Topic | Decision |
|---|---|
| Source of truth | POS Settings > Company Information, synced to `companies.branding_json` (existing `PUT /api/company/branding`). No second store. New keys: `company_legal_name`, `support_email`, `support_phone` (POS settings screen, defaults, `CLOUD_BRANDING_KEYS`, backend allowlist). Saving branding now also bumps `companies.updated_at`. |
| Endpoint | `GET /api/app/v1/company` (app key only): name, legal name, address, phone, email, support email/phone, website, TIN, logo, invoice note, `privacy_url`, `delete_account_url`, `missing[]`. Fallbacks: legal name -> name, support email -> email, support phone -> phone. Contract `lib/app/contracts/company.ts`. |
| Auto refresh | `/watermark` has a new `areas.company` (= `companies.updated_at`). The app caches the profile (MMKV, `status` root) and refetches when the area changes, so a POS edit reaches phones without an app update (shop home polls every 10 s; also stale after 10 min). |
| App usage | Header title, Settings About, a new "Help & contact" card (call / email / website / privacy / delete info, hidden when nothing is set), delivery bill (company/legal name, Reg no., invoice note, "Thank you for choosing <name>!"). Receipt time is now Asia/Colombo. Nothing company-specific is left in app code except offline fallbacks (`app.name`). |
| Legal pages | `GET /legal/privacy` and `/legal/delete-account` are served by the backend as live HTML from the same profile (`?c=<slug>`, or the only active company). Values are HTML-escaped; missing fields are left out, never shown as `[PLACEHOLDER]`; "last updated" = company profile change date in Colombo time. The static `docs/play/*.html` files with placeholders were deleted; Play forms use `privacy_url` / `delete_account_url`. |
| Not done here | Push/WhatsApp message texts: the backend builds them from `loadCompanyProfile()` where company name is used; no hard-coded company name existed in them. Admin must fill Legal Name, Address, Support Email and Phone in POS before the Play listing (see `missing`). |

## 2026-11-10 Deterministic backend tests
| Topic | Decision |
|---|---|
| Fresh data | `npm test` (`backend/scripts/test-run.cjs`) seeds a uniquely named tenant (`App Test <run id>`, `SEED_FRESH=1`) into a temp file, runs `app-api` + `sync-tz` against it, then deletes the tenant and its schema (`--cleanup` refuses any name that is not a fresh test tenant). Nothing depends on earlier runs or phone testing. The long-lived "App Test Company" used on the phone is never touched by tests; `npm run seed:app` still seeds it. |
| Rate limits | No server change. The test client sends a random `X-Forwarded-For` per request so the per-IP app limiters never trip. Production limits are untouched. |
| Result | 3 consecutive runs: 26/26 each. |

## 2026-11-12 Step 4: staging, real "test" data, no hard-coded marketing (decisions)
- **Staging is live** at `https://staging-api.72-61-115-222.sslip.io` (own dir/process/port 4101/DB `pos_stg_saas`/user `pos_stg`; production untouched). Certbot registered without an email, like the server's existing account.
- **Rule: no hard-coded marketing text in any build.** Hero banner only from `app_banners`; flash deals only for discounted products with an active dated POS discount (`deal_ends_at` from `discounts.valid_until`), countdown = earliest real end; no delivery promise unless POS settings define one (ETA only when `estimated_delivery_days` is set, no built-in 2-day default). Removed prices/claims ("Rs 1,000/week", "guaranteed return", "Rs 500 off", "0% fee", "certified/organic", bank names) from en/ta/si. A jest guard (`noMarketingText.test.ts`) fails if they come back. Tamil/Sinhala wording for the changed strings needs a native review.
- **Reachability** probes `/api/app/v1/status` (any answer < 500) at most once a minute (plus foreground / network change), not Google. The visible "Offline" banner seen on the phone was caused by an API 500 (collation mismatch in my staging copy), because any server error marks the server unreachable.
- **POS pull fix:** a cloud row with NULL in a column that is NOT NULL with a DEFAULT locally (real "test" data has `products.unit` NULL) used to isolate the whole row, so a new POS device never received the 89 products. `SyncService.insertFiltered` now skips such NULLs so the local default applies.
- **Copy rule for staging:** the staging schema must use the source schema's collation (production tenants are `utf8mb4_0900_ai_ci`); a different default breaks JOINs between old and new tables.
- **Build:** this phone is 32-bit only (armeabi-v7a); every APK is built for armeabi-v7a + arm64-v8a. Staging key: `C:\secure\nf-keys\staging\` (not the Play key).

## 2026-11-12 Step 6 start: join requests and bank slips (Moni's decisions)
- **One shared join-request flow.** Agent-initiated Smart Buy join (v1.0) and customer self join (later) use the same table `smartbuy_join_requests`, the same endpoint `POST /smartbuy/join-requests` (multipart, idempotent on `client_event_id`) and the same POS review. `source` is `agent` when the caller has the agent role, else `self` (the customer's own `customer_id` is stored). The API accepts both roles now; only the agent screen exists in the app for v1.0.
- **NIC photos and bank slips are private files.** Stored by `lib/app/privateFiles.ts` in `PRIVATE_UPLOAD_DIR` (default `<cwd>/private-uploads`), never under `UPLOAD_DIR` (which `/api/files` serves). Validated by magic bytes, max 6 MB, EXIF stripped, re-encoded to WebP 1600 px. Only the admin routes (POS key) stream them, `Cache-Control: private, no-store`.
- **Approval creates the member in the cloud, atomically** (`decideJoinRequest`): customer (matched by phone) + `chit_members` row with the next `join_order`, the submitting agent's `agent_id` (the agent keeps the credit), capacity = `max_customers || member_count`, registration window, pending scheme activates at `min_members`. Customer + member then sync down to the POS like any other cloud row.
- **Cloud `customers` has no NIC / branch / notes columns** (POS-only). So the NIC is kept on the request row, shown in the POS App Requests screen, and written into the local POS customer by the POS (`fillLocalNic`, only fills an empty NIC). Not widening the cloud customer schema without a decision (it would start storing every customer's NIC in the cloud).
- **Duplicate rules:** same phone (or NIC) with a pending request for the scheme -> 409; already a member (phone match) -> `ALREADY_MEMBER`; scheme full counting pending requests -> `SCHEME_FULL`.
- **Bank slips:** one slip waits at a time per order; a rejected slip can be replaced (max 5); verify sets `payment_status='paid'`, `paid_amount=total`; the customer is notified. COD orders and cancelled/paid orders refuse slips.
- **POS screen:** Mobile App > App Requests (Super Admin only, like App Access): Join Requests and Bank Slips tabs, photo viewer, approve/reject with reason, audit log rows (`APP_JOIN_*`, `APP_SLIP_*`).
- **Dev test note:** local dev runs without `SYNC_PULL_OVERLAP_MINUTES`; an order created in the same DB second as the previous pull cursor is skipped by the strict `updated_at > cursor`. Production sets the overlap (runbook 3a), so only the dev integration tests needed a 1.1 s pause (SHOP-04, SHOP-12).

## 2026-11-12 NIC privacy and retention (Moni)
- **NIC never goes into the cloud `customers` table** (privacy). Cloud customers has no NIC column and none will be added; a test (JOIN-05) asserts it. This replaces the earlier "POS writes NIC via fillLocalNic on list" wording: at approval time the POS remembers `{customer_id: nic}` (persisted `pending_member_nic`) and writes the NIC into the local POS customer once that row has synced down (retries at 35 s / 70 s / 130 s and whenever App Requests opens). The approved NIC therefore lives only in the POS customer record.
- **Retention: NIC number and both NIC photos on a join request are deleted 30 days after the approval or rejection.** `purgeJoinRetention` blanks `nic_number`, clears the photo refs, deletes the private files and sets `purged_at`; name, phone, scheme and decision stay so the history is readable. Pending requests are never purged. No scheduler: it runs lazily when the POS opens the list and (at most every 10 min) when a join request is submitted. If a scheduler is added later it can call the same function.
- Bank slip images are not NIC data; they are kept (payment proof) until a retention period is decided.
- **Backup check (2026-11-12):** the earlier 408 KB dump was correct (the production MySQL data really is ~12k rows, 1-6 MB per database). Redone per database (`--single-transaction --routines --triggers --events`), each restored into a scratch DB and compared by exact row count and `CHECKSUM TABLE`: all 6 identical, scratch DBs dropped. Gap found: PostgreSQL (`nature_farming`) and MongoDB (`nf-farming` 235 MB, `nf-plantation`, `nf_farming`, `nf_plantation`) belong to other apps on the same server and are in no backup.

## NIC retention runs on activity, not a scheduler (Moni, 2026-11-12)
The 30-day purge of NIC numbers and photos on join requests has no scheduler. It runs only when the POS opens App Requests or when a join request is submitted (throttled to every 10 minutes). If neither happens, expired NIC data stays until the next such activity. Accepted for now; add a cron/timer if the app is quiet for long periods.

## 2026-11-13 Sales force v1.0: scope and design deviations (to fit the 21 Nov Play deadline)
1. **v1.0 scope:** hierarchy, targets (history + roll-up), target vs achievement, field visits, POS Sales Team page, app Team + Visits screens. Salary rules, slabs, monthly job, approvals, card payment, reassign, activate/deactivate, leaderboard, alerts, statement and the server reminder push go to v1.1.
2. **New tables are cloud-only** (not synced to the POS database): `staff_assignments`, `staff_targets`, `field_visits`. The POS manages them through `/api/app/v1/admin/staff/*` (company key), like App Requests. Reason: avoids the ALLOWED_TABLES / REQUIRED_SYNC_PARENTS / syncService / desktop-migration plumbing and a desktop release for the first version. Consequence: the POS desktop reads them from the cloud only (needs internet for that page); revisit when the salary engine needs them locally in v1.1.
3. **No new `AppRole`.** A manager is an `agent` app user with an active `staff_assignments` row; the server decides scope on every request. Installed apps keep working.
4. **Credit:** `invoices.agent_id` added to the cloud (nullable). The POS already sends `agent_id`; invoices without it are credited by `agent_code`.
5. **Achievement** follows section 18.5 (net of returns, cancelled ignored, wallet-paid part excluded, contributions collected by the officer, registrations a separate count) with the calendar month in Colombo time. Salary / commission amounts are deliberately not computed or returned in v1.0.

## 2026-11-13 Smart Buy cash collection by agents: rules (v1.0)
1. **The POS stays the authority.** The app creates a pending row only; member totals, credit and the late-fee split are decided by the POS at approval (`verifyContribution`). The due shown in the app is a display port (`collectionMath.ts`) with a parity test against the POS.
2. **Due date semantics:** the port uses the intended calendar day. The POS helper is one day early on a Colombo desktop (timezone bug, noted for the main developer); the parity test runs the POS with TZ=UTC. Until the POS is fixed, a collection on the due day itself is shown as not late in the app, and the POS may move the fee at approval; the cash amount never changes.
3. **Amount rules:** collectable = this cycle's balance (after usable credit) minus what is already pending, plus the late fee if no fee was charged for the cycle yet. Partial amounts are allowed (the POS allows instalments) up to that; more is refused. The row's `amount` includes the late fee (POS convention).
4. **Receipt numbers** `AG001-000123`: a counter per agent on the phone, continued from the highest number the server has seen (`last_receipt_seq`), unique per (agent, number) on the server. If an offline receipt collides, the app takes the next free number and keeps the same event id.
5. **Settlement:** one handover per agent in the POS; the cash received must equal the sum of the accepted receipts; the rest are rejected with a reason the agent sees. Remittance and approvals are recorded together so the agent's cash balance returns to zero.
6. **Logout never drops cash records:** the app flushes the queue and refuses to log out while collections are unsent.
7. **Counted only after approval:** pending rows do not count for the sales-force achievement, the member total or any commission input.

## 2026-11-13 Management layout (v1.0 trimmed)
1. The level comes from the server (`/staff/me/dashboard`), never from the login role. Anything above Field Officer gets the management layout; no hierarchy row (403) or Field Officer keeps the agent tabs.
2. A manager who is also a field officer keeps one account and switches view (Me, or Settings). The choice is per login and resets at sign-in.
3. Drill-down is one server call per person (`/staff/{id}/detail`) so scope is checked in one place: self or strict subtree, else 404.
4. The dashboard does not draw a salary threshold marker: the threshold lives in salary rules (v1.1). Nothing is hard-coded.

## 2026-11-13 (evening) Working mode and secrets (Moni)
- Continuous work, no schedule. A new test APK (test.3, test.4 ...) after every 2-3 finished items, with a changelog line in TEST_APK_GUIDE. Hard STOPs: production deploy and DB password rotation, merge to main, Play upload / eas submit, OTA publish, real WhatsApp, live payment keys, emails outside EMAIL_ALLOWLIST on staging.
- Never print secret values (AGENTS.md rule 14). Production DB credentials were exposed in an agent session on 13 Nov; rotation is a production STOP item done with the main developer at deploy time.

## 2026-11-13 Transactional email (Moni)
1. Reuse the company SMTP and the notification queue (no new provider). Each user-facing event also enqueues an email when the user has an address; one email per (event type, entity id); language from `app_users.language`.
2. Staging safety: `EMAIL_MODE=production` is the ONLY value that sends to everyone. Missing/unknown = restricted: send only to `EMAIL_ALLOWLIST`, log everything else as `suppressed`. NODE_ENV is deliberately not used. The same guard sits in `lib/email.ts`, so no other code path can mail a real customer from staging. Consequence: the production deploy MUST set `EMAIL_MODE=production`, otherwise no email (including existing admin/onboarding mail) is sent.
3. No addresses in the status table or logs: user id + sha256 hash; SMTP error texts are scrubbed.
4. Agent-initiated Smart Buy requests send no join emails (the submitter is the agent, the applicant has no account); self-join sends received / approved / rejected.

## 2026-11-13 Name, logo, header, product page, categories (Moni, steps 1-3)
1. App name is "Natural Plantation" everywhere (launcher, splash, header). The `.staging` package suffix stays so test and production can coexist. "Test server" appears only in Settings -> About.
2. Logo: the real company logo (`logo.jpg` from the existing brand assets) is used for launcher (adaptive icon, white background), splash and header. Nothing was drawn. Adaptive foreground/background/monochrome mipmaps for the test build are generated from the same assets (expo prebuild hung on this machine, so they are written directly into the build tree).
3. Header (overrides the web demo): two rows. Row 1 = logo + company name (one line, flex, never shrinks) + notification bell (fixed 40px). Row 2 = branch, Login or role chip, Logout. Search is the full-width bar below the header; the cart is in the bottom nav. The dev lightning button and push toggle are gone from the header.
4. Product detail is its own page (card tap). Only "+" / Add on the card adds to the cart. Share link is the custom scheme `naturalplantation://product/<id>`; https universal links need a domain and are a v1.1 item.
5. Categories: top-level departments with sub-category chips; a parent's count includes its children; a category with no products is hidden (so "Empty Test Category" never shows). Tapping a department filters the catalog including its children. Catalog has sort (newest, popular, price low/high) and filters (in stock, min/max price), all client-side over the cached snapshot so they work offline. "Newest" uses the product's `updated_at` (the list DTO has no created_at). "Popular" uses units ordered in the last 90 days.
6. Production pre-deploy item: production currently has 0 categories and 775 uncategorised products. Categories must be created in the POS and products assigned before launch, otherwise the Categories page is empty by design.

## 2026-11-13 Customer self join to Smart Buy (step 4)
1. `/join` is now a real screen (the demo bottom sheet is gone). Fields are exactly what the POS needs to enrol a member: scheme, full name, phone (07XXXXXXXX), NIC (old 9 digits + V/X or new 12 digits; same regex as the POS contact validation), address (optional, as in the POS), plus two NIC photos. NIC is required here (the POS treats it as optional) because the branch verifies identity from it.
2. Agent code is REQUIRED for customers. `GET /smartbuy/agents/lookup?code=` (auth user, customer or agent role, `otp` rate limiter of 15 per 10 minutes) returns only `{ code, name, branch_id, branch_name }`; unknown or inactive code is 404. The app shows "Agent: <name>" and blocks submit until the typed code is confirmed. The request stores `agent_id`, so the agent keeps the credit. An agent submitting for someone else still uses their own identity (code ignored).
3. Branch is chosen from the existing branches API (optional "Show branches near me" uses foreground location, never required) and stored on the request in the new column `smartbuy_join_requests.branch_id` (additive, cloud-only, `appSchema.ts`). Approval enrols the member at that branch (`chit_members.enrolled_branch_id`), falling back to the agent's branch, then the scheme's branch.
4. Screen capture is blocked on `/join` with `usePreventScreenCapture` (same mechanism as statement/wallet/add-member). No new library.
5. NIC number and photos stay only in `smartbuy_join_requests` (cloud customers has no NIC column) and are wiped 30 days after approve/reject (retention test JOIN-06 covers the 29 and 31 day boundary and that pending requests are never purged).
6. "My Smart Buy requests" (`/join-requests`) lists Pending / Approved / Rejected + reason from the existing `GET /smartbuy/join-requests` (now also returns `branch_name`, `agent_name`); reachable from Smart Buy promo, My Schemes, the join screen and Settings. POS App Requests now shows agent and enrolled branch for self joins too.
7. Tests: `backend/tests/join.test.mjs` (added to `npm test`). Like the rest of the app-api suite it needs the local dev server and MySQL.

## 2026-11-13 Product reviews and delivery time
1. One review per delivered order item (UNIQUE `order_item_id`), never editable by the customer; a duplicate returns 409 instead of replacing it, so a retried POST is safe.
2. Moderation is hide/unhide from the POS only (`is_hidden`, `hidden_by`, `hidden_at`, `hidden_reason`), last write wins on sync; hidden reviews are excluded from the list, average and count. No fake reviews are ever seeded.
3. Public author name is first name + last-name initial; verified_purchase is always true by construction.
4. Delivery time is a per-branch setting (3 nullable columns on `branches`), edited in POS Online Store; nothing is hard-coded and empty means the app shows no line.
5. `popularity` (90-day ordered quantity) is computed on read, not stored.

## 2026-11-13 In-app update policy (server / admin side)
1. New cloud-only table `app_versions` (one row per platform + channel, `appSchema.ts`, additive, not synced to the POS): latest, minimum, critical flag, release notes JSON {en,ta,si}, `update_url`, `apk_sha256`, `apk_size_bytes`, `updated_by`.
2. `GET /status` accepts `?platform=android|ios` (default android), `?channel=test|production` (default production), `?version=<installed>`. With no saved row for that platform+channel the legacy `app_settings` values answer, so existing apps and the old Online Store fields keep working. New optional fields: `platform`, `channel`, `release_notes`, `update_url`, `apk_sha256`, `apk_size_bytes`, and (only with `?version=`) `update_required` / `update_available`. A malformed `version`, `channel` or `platform` is a 400.
3. Ordering is semver: `1.0.0-test.5 < 1.0.0-test.6 < 1.0.0-test.10 < 1.0.0 < 1.0.1-test.1`. Numeric tag parts compare numerically, a plain release beats any prerelease. Comparator and host checks live in `backend/lib/app/versionCore.ts` (no imports, unit tested).
4. `update_url` is served only for channel `test`, only when it is https, has no credentials, and its host is in `APP_UPDATE_HOSTS` (comma list) or equals the `PUBLIC_BASE_URL` host. Anything else is rejected on save (400) and never served. Production always gets `update_url: null`; Play handles it. The legacy `apk_url` is unchanged for old clients (it mirrors `update_url` once a test row exists).
5. Admin routes (x-api-key, same auth as `admin/app-access`): `GET/PUT /api/app/v1/admin/app-versions`, `POST /api/app/v1/admin/app-versions/hash-apk`. Every save and hash writes an `audit_logs` row (`APP_VERSION_SAVED`). Changing the test `update_url` clears the stored hash; "Fetch & hash" downloads the saved URL server-side (https, allow-listed host, redirects refused, 120 MB cap) and stores SHA-256 + size, or the admin may paste a hash.
6. The UI is the POS page Mobile App -> App Versions (`/admin/app-versions`, Super Admin only), next to Online Store and Reviews, because the POS already reaches the cloud admin routes through `CloudApi` (IPC `appVersions:list|save|hashApk`). The older `min_app_version` field in Online Store still works as the fallback, but App Versions is the place to set versions from now on.
7. Release flow and who approves each step: `docs/mobile-app/RELEASING.md`.

## 2026-11-13 — Automation autofill handling (owner decision)
The app does not disable autofill. For adb smoke/timing runs only: record `settings get secure autofill_service`, set it to `null`, restore the original after the run. Original on the test phone: `com.google.android.gms/.autofill.service.AutofillService`. Run notes log this each time.

## 2026-11-13 App Control: banners v2, home layout, banner counters
1. One POS group **App Control** replaces Mobile App's Online Store / App Access / Reviews / App Versions entries as tabs; old routes redirect. Store settings moved from Online Store (not duplicated).
2. Banners get targeting columns on the existing synced `app_banners` (additive; `link_url` stays readable). Link types: product, category, flash, smartbuy, https url. Only https is accepted on save; non-https is dropped on read.
3. Banner window times are Asia/Colombo wall time, compared in the API with the Colombo clock (cloud DB is UTC). The audience classes are exclusive (guest / customer / member); members are not shown `customers` banners, so a "Join Smart Buy" banner can target `customers`.
4. Impressions and taps are anonymous per-banner per-day counters in a cloud-only table (`app_banner_stats`), no personal data, so no consent prompt or Play data-safety entry is needed for them.
5. Home layout is one JSON `app_settings` row (`home_layout`) so it rides the existing sync; the API fills defaults, so an unsynced or empty POS just means the default layout.
6. Flash deals stay driven by POS Discounts (no new price logic). Featured = new additive synced `products.is_featured`. Announcements are Phase 2 (v1.1): placeholder tab only.
7. Deploy order: backend first (new columns/table via `ensureTenantCompatibility`), then the POS release. A new POS pushing the new banner columns to an old backend would lose them silently.

## 2026-11-13 — Login speed: the "8 s grey screen" is not reproducible on test.6 (measurement)
Method: test.6 (staging flavour, `[perf]` marks via logcat), `pm clear` (fresh install state) -> open -> Login -> time from tapping Sign in to the last first-screen API answer. Phone on Wi-Fi, then on mobile data (Mobitel LTE, Wi-Fi switched off). Seconds from tap:

| Role | Wi-Fi: dashboard shown | Wi-Fi: all first data | LTE: dashboard shown | LTE: all first data |
|---|---|---|---|---|
| Customer | 0.61 | 0.81 | 0.69 | 1.05 |
| Smart Buy member | 0.58 | 0.78 | 0.50 | 0.69 |
| Field officer | 0.84 | 1.06 | 0.51 | 0.76 |
| Branch manager | 0.74 | 1.04 | 0.56 | 0.76 |
| Regional | 0.70 | 0.91 | 0.58 | 0.92 |
| Zonal | 0.48 | 0.68 | 0.48 | 0.68 |
| Manager | 0.70 | 0.94 | 0.53 | 0.75 |
| AGM | 0.66 | 0.91 | 0.54 | 0.74 |
| Director | 0.68 | 0.92 | 0.53 | 0.85 |

Everything is under the 1.5 s target; the first-screen requests run in parallel (3 calls after login), nothing sequential. Manager dashboards (team/visits queries) answer in 0.2-0.7 s. The grey/blank first frame seen in the test.4 regression was the first cold-cache frame (`grid:items=0 loading=false`, i.e. "no results" before the first fetch started); test.8 treats that frame as loading (skeleton) via `useProducts().isLoading = isPending && fetchStatus !== 'paused'`. If an 8 s delay is seen again, record: account, Wi-Fi/LTE, fresh install or not, and `adb logcat -s ReactNativeJS:* | grep "[perf]"`.

## 2026-11-13 — In-app updates: libraries, design, findings
- Approved by the owner: `expo-in-app-updates` 0.13.0 (Play In-App Updates; IMMEDIATE when forced, FLEXIBLE otherwise). First-party Expo modules added for the staging APK self-update: `expo-file-system`, `expo-crypto`, `expo-intent-launcher`, and `expo-web-browser` (in-app browser for https banner links). All listed in AGENTS.md section 4.
- Staging APK hosting: nginx location `/test-apk/` (alias `/var/www/pos-staging-apk/`, staging server block only; backup `/root/pos-staging.nginx.bak-*`). The App Versions "Fetch & hash" button downloads from that URL and stores the SHA-256; the app re-checks it before opening the installer.
- Verified on the phone (test.6 -> installer): sheet with notes, force-update screen, download progress, SHA-256 check, Android "install unknown apps" one-time permission, then "install an update, your data will not be lost". **Play Protect then asks to send the APK to Google ("Scan app")**. That is an upload of our test app to an outside service, so automation does not accept it; the owner decides (tap "Scan app" once per new APK, or turn Play Protect scanning off on the test phone). `adb install` does not show this prompt.
- Bug found and fixed (test.8): bottom sheets used a native-driven translateY, so the touch area stayed ~40 dp off the drawn position after the slide-up and a tap on "Update now" hit "Later" (the update was dismissed for 3 days). `SheetSurface` now drops the transform once the animation ends.
- The hand-managed `C:
pndroid` project had Expo's grey placeholder as `splashscreen_logo.png` (Android 12 cold-start splash showed a grey grid, not the logo). Regenerated from `assets/splash-icon.png` for test.8. EAS builds regenerate it from the same file via the `expo-splash-screen` plugin.
- Launcher icon (adaptive, from `logo.jpg`): sharp and round, but the logo fills the whole mask so the red hands and the word "Plantation" touch the circle edge. A PNG with ~15% padding (safe zone) would look cleaner; owner to send one if wanted.

### Run notes 2026-11-13 (night run)
- Autofill: original `com.google.android.gms/.autofill.service.AutofillService`; set to `null` for scripted runs, restored afterwards (verified).
- test.8 login timing (Wi-Fi, evening network, login POST 0.4-1.1 s): nav 0.8-1.5 s, first data 1.1-1.7 s; the extra ~0.4 s over test.6 was the awaited Keystore write after login. test.9 persists tokens in the background (memory cache is set synchronously).
- E2E App Control on the phone: banner created in the test POS UI -> visible in the app after refresh, first in the carousel -> tap opened the linked category -> set inactive in POS -> gone from the app; home order changed in POS (Smart Buy above Flash deals) -> the app followed; both restored.
- Test data left on staging: orders ONL-1017 (bank-transfer with reference, for the prefill proof); 3 TEST banners; one inactive banner "POS TEST banner".
- Stray folder `C:\contracts` (copy of type files made by mistake) needs manual deletion by the owner.

## 2026-11-14 - Header redesign (owner decision; replaces the earlier "company name on one line" rule)
- One header row, all vertically centred: [logo 42] [company name, 2 lines] ... [bell 40] [Login | account pill 88 x 40]. No second row; the old branch tag, role chip and Logout moved out (role, branch and Logout live in Settings, which the account pill opens).
- The name comes from POS company settings, split at the space nearest the middle (`splitName`), max 2 lines, never an ellipsis. Font is computed from the free width and clamped to 12-17 (`nameFontSize`), so a long name shrinks to a readable minimum instead of truncating.
- Logo, bell and Login/account pill have fixed sizes, so the name block never moves. Search stays full width below the header.
- Launcher icon and splash are now generated by `mobile/scripts/make-icons.cjs` from `assets/logo.jpg` (18% safe-zone padding per side, background colour sampled from the logo's own corners = white, logo untouched). To use a PNG from Moni: `node scripts/make-icons.cjs path/to/logo.png`. Splash `imageWidth` 200 -> 260 so the padded logo keeps its size.
- Delivery fees per area -> v1.1. Announcements -> v1.1 (POS placeholder stays).
- Play Protect: owner allows "Scan app" for sideloaded test APKs; do not disable Play Protect on test phones.

### Run notes 2026-11-14
- test.10 built (versionCode 10, `1.0.0-test.10`): one-row header, banner reorder in POS, icon/splash from `scripts/make-icons.cjs`. Staging `latest` is still test.9 until the owner confirms his test.8 -> test.9 install; then test.10 is offered through the in-app update (second proof).
- Header checked on an x86_64 emulator build of the same source (the ARM APK cannot run there): 320/360/480 dp x en/ta/si x both themes x guest/logged-in, screenshots in `Claude outputs/test10-header-2026-11-14/`. Staging company name was temporarily set to "Natural Plantation" for the two-line check and restored to "test".
- POS banner reorder (up/down + drag) proven through the live test POS: moved a banner up twice, staging `/catalog/banners` order changed within 35 s (sort_order renumbered 10,20,30...), moved back, order restored. The three TEST banners look identical, so the carousel change itself is not visible on screen; the app renders the API array order.
- Phone left untouched (still test.8) while the owner does the test.9 install by hand.

### 2026-11-23: Production company is TK Fresh Choice; Smart Buy on for a supermarket (per-company override)
- Production app connects to **TK Fresh Choice** (business_type `supermarket`), not Natural Plantation. App name "TK Fresh Choice", package unchanged (`nfgroups.naturefarming.app`). Launcher icon = "TK + leaf" mark generated by `mobile/scripts/make-icons.cjs` + `launcher-mark.json`.
- `getModules()` hid Smart Buy and installments for every supermarket / food city, even with an explicit enable row. **Decision (Moni): Smart Buy must show for TK.**
- **Chosen: per-company override, not changing TK's business_type.** `business_type` also drives POS behaviour (v2.8 supermarket mode), so changing it could alter the live POS. Rule now: a grocery company gets Smart Buy only if `company_module_overrides` has a row `smartbuy, is_enabled=1` for it (plain `company_modules`/package rows do not count, tenant seeding writes those for everybody). Installments stay hidden for supermarkets. Other supermarkets are unchanged.
- Staging: override row inserted for the staging TK copy; `/status` returns `modules.smartbuy=true`; phone shows My Schemes / Draw Videos / Passbook / Spend Shop for a TK member.
- **Production (Phase 2 step, needs Moni's go):** `INSERT INTO pos_erp_saas.company_module_overrides (id,company_id,module_key,is_enabled) VALUES (UUID(),'04741591-61fc-46fd-b309-192ce389887c','smartbuy',1);` Rollback: `DELETE FROM pos_erp_saas.company_module_overrides WHERE company_id='04741591-61fc-46fd-b309-192ce389887c' AND module_key='smartbuy';`

### 2026-11-30: Product units (v1.1 M2)
- No schema change. `products.unit` names the unit; `products.sale_by = 'weight'` now means "sold loose by measure" (kg, g, L, ml, m), so older app builds keep working.
- The server decides display unit and rules (`backend/lib/app/units.ts`): steps 0.25 kg / L / m and 50 g / ml; counted units (pcs, pack, box, bottle, can, bundle) are never sold in decimals.
- Price and stock are per `unit`. Changing a unit converts neither. Loose liquids should be priced per L: a per-ml price has only 2 decimals.
- Bulk assign: `backend/scripts/assign-product-units.cjs` (propose, owner review, apply, undo). It refuses any schema that is not a test or staging copy. A unit the shop already set is never pre-approved for change; kg / g / L / ml products sold as whole items are flagged for the owner.

### 2026-11-30: POS order management (v1.1)
- Sell > Orders is paged (default 50) with search and date / branch / status / channel filters; date filters are Sri Lanka days. Rows open `/admin/orders/:id`.
- Branch users see only their branch; admins see every branch unless they pick one. Viewing orders needs the same permission as updating them.
- Batch confirm leaves "Call to confirm" orders alone unless the user ticks that they have called.
- Batch dispatch leaves un-invoiced app orders alone (see the invoice rule below).
- "Placed by" / "On behalf of" are derived (app = the customer, POS = staff for the named customer). No agent data exists until agent-assisted ordering is built.

### 2026-11-30: Invoice before dispatch, order cancel, server re-check (v1.1)
- An app order needs a standing (not cancelled) invoice to become dispatched, in transit or delivered, in the POS and on both delivery-agent routes (409 `ORDER_NOT_INVOICED`). Shipping releases the reservation, so without this the stock is never deducted.
- A dispatched / in-transit app order without an invoice (older POS versions) can still be invoiced in the POS; its status is neither changed nor pushed.
- Cloud sync push does not enforce the rule: a PC on an older POS version can still dispatch without an invoice.
- Cancel (POS): managers (`all` or `employees`), own branch, reason required, kept in `audit_logs` (`ORDER_CANCELLED`); no schema change. An order with a standing invoice is cancelled only after the invoice is. The cloud releases the reservation and notifies the customer on sync; the reason is not sent.
- Before a POS status change or cancel, the PC asks `/api/sync/related` for the order (6 s limit). An order that moved there, or on this PC since the screen loaded, is skipped with a warning. Offline, the change is saved with a warning. Convert to invoice is re-checked the same way, before any stock is deducted.
- Release order: POS first (all PCs), then the backend: the new agent-route refusal needs a POS that can invoice an already dispatched order.

### 2026-12-01: App settings and agent collections in the POS (v1.1)
- Store settings now edits `bank_transfer_enabled`, `bank_transfer_instructions`, `estimated_delivery_days` and `default_branch_id`, which the server already read but no screen set. No server change.
- Saving sends only the edited settings, so a PC with old data cannot overwrite the rest. Two PCs editing the same setting is still last-write-wins.
- Weekly and monthly collections are Smart Buy contributions by `collected_by_agent_id`, dated by `paid_at`. Confirmed and waiting app cash are shown apart. Sales invoices are listed in the activity log as "Sale credited" and are not added to collections.
- Weeks are Monday to Sunday, Sri Lanka time.
- No "orders placed on behalf" in the log: nothing records who placed an order for a customer. It needs a new column when agent-assisted ordering is built.
- Not built: announcements, a cash-on-delivery switch, a Smart Buy switch in the POS (stays with the super admin).
- The collections tab needs the updated server; against an older one it says the report is not there yet.
- Known limit, **before a second branch is added**: "Branch that receives app orders" (`default_branch_id`) has no effect on app checkout. The app always sends a branch: the customer's pick, otherwise the first from `/api/app/v1/branches`, which is ordered by name. Left as is while TK has one branch. Possible fix, backend only and usable by current app builds: list the default branch first.

### 2026-12-01: Push registration and sender (v1.1)
- The app keeps its own registration current instead of registering only from the permission screen. Agents and first-login users now pass that screen too.
- Push jobs older than 24 hours are not sent, so switching the scheduler on does not deliver a backlog.
- One accepted phone makes a job `sent`: other phones of the same user that failed at that moment are not retried, to avoid showing the same alert twice.
- No scheduler, environment variable or schema change. Push stays a dry run until `APP_PUSH_ENABLED=1` and something calls `/cron/notifications`; both wait for Moni's approval.

### 2026-12-01: TK stays `supermarket` + Smart Buy override, checked on production (v1.1 M3)
- **Decision stands (Moni):** TK Fresh Choice keeps business_type `supermarket`; Smart Buy comes from the per-company override; business_type is not changed.
- Read-only check on production: the override row (`smartbuy`, enabled) **already exists**, so the Phase 2 INSERT in the 2026-11-23 entry must not be run again. `/status` returns `smartbuy: true`, `installments: false`.
- All Smart Buy data on TK is Play-review demo data (one `pending` scheme, two review agents, one demo wallet of Rs. 500 that matches its ledger). No real scheme or agent yet.
- Open before real agent work: `/api/app/v1/agent/*` routes and the app's agent screens do not check the Smart Buy module; only Company Admin can open Smart Buy in the POS (`chits`); nothing records who placed an order for a customer; customers have no assigned agent.

### 2026-12-01: Wallet balance comes from the ledger (v1.1 M4, option A)
- Moni's choices: option A; a refused sale can be **collected from the customer or written off**, reason required; "require internet for wallet payment" is a setting, **default off** while TK has one till. Design: ARCHITECTURE §10.
- A refused sale stands (goods have left); only its payment is open until the Super Admin decides. Cancelling the sale closes the item.
- Write-off records the ledger credit and the reason, not an expense. Collected re-dates the payment to the day the money was taken.
- 2.11.3 never uploaded the wallet debit of a redemption reversal. v1.1 uploads it, queues the old unsent ones once at startup, and now also sends the commission cancel, stock movement and voided voucher of a reversal.
- Release order: POS first (all PCs), then the backend. Keep the online-only setting off until both are updated: a 2.11.3 PC ignores it, retries a refused payment and has no screen to settle it.
- The backend creates `smartbuy_wallet_reviews` and `smartbuy_wallet_holds` on the first request after deploy (additive; needs Moni's go with the deploy).
- Not covered: a redemption wallet credit entered twice on two offline PCs.
- Found while testing, not changed: cloud `updated_at` has whole seconds and the pull checkpoint has milliseconds, so a row written later in the same second as a PC's pull never reaches that PC until it changes again.

### 2026-12-01: Sync download window (v1.1, separate from M4)
- Fixes the same-second gap noted under M4: a row saved just after a PC's download, stamped in the same second, never reached that PC. Reproduced on all 87 synced tables.
- Backend only, so PCs on the released version benefit once the backend is deployed. `/api/sync/changes` and `/changes/batch` look back 5 seconds (`PULL_SETTLE_SECONDS`) from the till's cursor; re-sent rows are plain upserts and unsent local edits are still protected.
- `/api/sync/deletions` instead holds a deletion back until it is 5 seconds old: its cursor is the newest deletion received, so looking back would repeat that one on every pull. Deletions arrive at most one cycle later.
- Not covered: a database transaction that stays open more than about 4 seconds after writing a row (bulk scripts). The app's catalog delta (`updated_since`) has a similar gap and is unchanged.
- `SYNC_PULL_OVERLAP_MINUTES` (timezone rollout) works as before, on top.

## 2026-12-23 - v1.1 M5: agent member profile (read-only)
- Agent -> Members -> **View profile** opens one member: personal details, contributions (weekly/monthly cycles paid vs waiting vs overdue, next due, arrears, late fee), bills (billed / paid / due), draws and wins (won? prize value, credited to wallet?), wallet (balance, credited, used, products bought, history).
- Five read-only routes under `/agent/members/:id/{profile,cycles,wallet,bills,draws}`. Every one starts from a `chit_members` row with `agent_id` = the token's agent, so another agent's member is a 404; Smart Buy must be on (403 `MODULE_DISABLED`). Customers get 403. Nothing is written.
- **NIC:** the cloud `customers` table has no NIC column and still does not (a test checks this). The profile shows the NIC **masked to the last 4 characters**, read from the member's join request, and only while that request is inside its 30-day retention. After the wipe the screen says it is not kept. The full NIC is never sent to the app. Decision for Moni if agents should still see a masked NIC after 30 days: it would need a separate small table kept on purpose; not built.
- "Used" wallet money = purchases (`pos_purchase`, `app_order`, `manual_usage`) less refunds (`invoice_reversal`, `wallet_write_off`, `app_order_refund`); a clawback (`redemption_reversed`) is not a purchase. Bills exclude cancelled, draft and quotation rows.
- Prize value and product come from `chit_members.redeemed_value` / `redeemed_product_name`, filled when the branch hands over the prize in the POS; they are empty until then. Draws list other winners masked (first initial + member number), as the customer app does.
- Strings are in en/ta/si; the Tamil and Sinhala wording needs the same native review as the other strings.

## 2026-12-24 - v1.1 M6: agent buys for a customer, wallet at app checkout
- **Verification.** The agent types the customer's NIC and registered mobile; both must match the server's record, and a wrong pair never says which part was wrong. 5 wrong tries in 15 minutes lock that member for that agent (429). Only the agent's own members (`chit_members.agent_id`); anyone else's is a 404.
- **NIC kept as a keyed hash, not as a NIC.** When a join request is submitted, `HMAC-SHA256(key, canonical NIC)` is stored in the cloud-only table `smartbuy_nic_verifiers` (not in `ALLOWED_TABLES`, never sent to a POS PC). The 30-day wipe of the NIC on the request does not touch it, so the check keeps working. The key is `APP_NIC_PEPPER` when set, otherwise derived from the server's JWT secret (so **rotating the JWT secret invalidates the stored hashes**; set `APP_NIC_PEPPER` before any rotation, and before real members join if rotation is likely). A plain hash would not do: a NIC has only a few million possible values. Old (912345678V) and new (199123405678) NIC forms of one person match. The cloud `customers` table still has no NIC column.
- **Who cannot be verified:** members with no join request (added at the counter) or whose NIC was wiped before this feature existed get `NIC_NOT_ON_FILE`; a request that still holds its NIC but has no hash gets one the first time it is checked. Members who joined through the app from now on are always covered. Decision for Moni: whether the branch needs a way to (re)enter a member's NIC for verification.
- **Session.** A verified session (`agent_proxy_sessions`, 30 min by the database clock, ended on request) is what lets the agent quote and order for that customer. The member is re-checked on every call (still the agent's, Smart Buy still on). The app keeps it in memory only; a persistent banner shows "Buying for <name>" on every screen, and the cart is emptied when the mode starts and ends.
- **The order** is a normal pending app order (`channel = 'app'`) with new columns `placed_by_agent_id` and `on_behalf_of_customer_id`, cash on delivery for what the wallet does not cover. `needs_call_confirmation` is set so the shop rings the customer before confirming. The delivery code stays with the customer. The customer sees the order in their own app (if they have one) and is told. The POS order page names the agent.
- **Wallet at checkout (customer's own and on behalf), products only.** `wallet_amount` is at most the product subtotal (never the delivery fee) and at most the money no other order or till has reserved. It is **reserved inside the order transaction under the wallet lock** (`smartbuy_wallet_holds`, 14 days, id stored as `customer_orders.wallet_transaction_id`), so two orders that fit separately but not together cannot both win. A cancelled order frees the reservation.
- **When the money is taken - deviation from the brief, please confirm.** The brief said "wallet deducted on confirmation". It is taken when the POS **converts the order to an invoice** (the step that also takes the stock), through the existing M4 ledger path with the id the cloud reserved; confirming alone only keeps the reservation. Reason: cancelling that invoice then refunds the wallet through the existing, tested refund path; a debit at confirmation would have needed a second refund path. If you want the debit at the moment of confirming, it is a bigger change in the POS.
- If this PC's wallet cannot cover the reserved amount when converting (an offline till spent it), the POS says so and nothing is invoiced.
- The wallet box in the POS payment window is no longer hidden for supermarkets: it shows for TK once the customer has wallet money.
- Push + inbox to the agent when the shop confirms, cancels or delivers their order (`AGENT_TOLD`). Strings in en/ta/si; Tamil and Sinhala need native review.
- Deploy: backend creates three cloud-only tables and four `customer_orders` columns on the first request (additive; needs Moni's go with the deploy). POS first, then backend, as for M4.
- Decided by Moni (2026-12-24): the wallet is reserved at order time, charged when the shop converts the order to an invoice, and refunded if the invoice/order is cancelled. Kept as built.
- NIC for counter-added members: Super Admin opens App Access > a Smart Buy member > NIC and types it once. The cloud keeps only the keyed hash in `smartbuy_nic_verifiers` under `customer:<customer id>`; the number is never stored or logged (the audit row says who and when). It only fills a gap or corrects an earlier admin entry: a NIC from the member's own join request is never overwritten (409). Route `PUT/GET /admin/members/{customerId}/nic` (sync key).

## 2026-12-24 - v1.1 P6a: one "App Access" page for people, app roles and sales-team position

- No new tables, no backend change: the page joins what already exists. App accounts (`/admin/app-access`: roles, status, last login), sales-team positions (`/admin/staff/assignments`: level, reports-to) and this POS's people/branches. The merge is the pure `buildUnifiedRows` in `electron/services/appAccessUtil.ts` (unit-tested).
- New columns: App roles, Level, Reports to (Branch and Last login were already there). "Manager" is shown as a role for an agent above field-officer level; it is read from `staff_assignments`, not stored on the account. If the hierarchy cannot be read the Level column says "Unknown" (never "Not on the team") and Level buttons are hidden.
- Warning: an app account that belongs to an agent but matches no ACTIVE agent here (deactivated or missing) is listed with "No longer an active agent" (before this, such accounts were invisible on the page). The app already strips the agent role for them (`agentDeactivated`); the admin can disable the account. Those rows offer Disable/Enable only. "Needs attention" filter shows just these.
- Row actions reuse the existing audited calls: Invite / Reset password (the invite endpoint issues a new temporary password, was labelled Re-send), Disable/Enable, NIC, and Level / Add to team (the Sales Team `AssignModal`, now a shared component; `salesTeam:assign`, audited, Super Admin only). Everything stays Super Admin only until P6c.
