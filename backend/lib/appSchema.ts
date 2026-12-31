// Additive tenant schema for the mobile app / App API.
// Spread into ensureTenantCompatibility() in lib/auth.ts. Additive only: never DROP/RENAME/retype.
// Synced tables (also in ALLOWED_TABLES): app_password_reset_requests, app_banners, app_settings
// and the new columns on products / branches / customer_orders / customer_order_items.

const TS = `created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`

export const APP_SCHEMA_STATEMENTS: string[] = [
  // ── Auth (cloud-only) ─────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS app_users (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       phone VARCHAR(20) NULL,
       member_no VARCHAR(40) NULL,
       name VARCHAR(255) NOT NULL,
       password_hash VARCHAR(255) NOT NULL,
       must_change_password TINYINT(1) NOT NULL DEFAULT 0,
       temp_password_expires_at DATETIME NULL,
       email VARCHAR(255) NULL,
       email_verified_at DATETIME NULL,
       phone_verified TINYINT(1) NOT NULL DEFAULT 0,
       customer_id VARCHAR(191) NULL,
       agent_id VARCHAR(191) NULL,
       roles TEXT NOT NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'active',
       failed_logins INT NOT NULL DEFAULT 0,
       locked_until DATETIME NULL,
       last_login_at DATETIME NULL,
       language VARCHAR(5) NOT NULL DEFAULT 'en',
       notification_settings TEXT NULL,
       created_by_source VARCHAR(24) NOT NULL DEFAULT 'self',
       deleted_at DATETIME NULL,
       ${TS},
       UNIQUE KEY uq_app_users_phone (phone),
       INDEX idx_app_users_member (member_no),
       INDEX idx_app_users_customer (customer_id),
       INDEX idx_app_users_agent (agent_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_refresh_tokens (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       token_hash CHAR(64) NOT NULL,
       device_id VARCHAR(191) NULL,
       family_id VARCHAR(191) NOT NULL,
       expires_at DATETIME NOT NULL,
       revoked_at DATETIME NULL,
       replaced_by VARCHAR(191) NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       UNIQUE KEY uq_app_rt_hash (token_hash),
       INDEX idx_app_rt_user (user_id),
       INDEX idx_app_rt_family (family_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_devices (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       expo_push_token VARCHAR(255) NOT NULL,
       platform VARCHAR(16) NOT NULL DEFAULT 'android',
       app_version VARCHAR(32) NULL,
       device_label VARCHAR(128) NULL,
       last_seen_at DATETIME NULL,
       ${TS},
       UNIQUE KEY uq_app_devices_token (expo_push_token),
       INDEX idx_app_devices_user (user_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_email_verifications (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       email VARCHAR(255) NOT NULL,
       purpose VARCHAR(16) NOT NULL DEFAULT 'verify',
       code_hash CHAR(64) NOT NULL,
       attempts INT NOT NULL DEFAULT 0,
       expires_at DATETIME NOT NULL,
       used_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_app_ev_user (user_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_credential_dispatches (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       channel VARCHAR(24) NOT NULL,
       status VARCHAR(24) NOT NULL,
       provider_message_id VARCHAR(191) NULL,
       error TEXT NULL,
       sent_by VARCHAR(191) NULL,
       sent_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_app_cd_user (user_id)
     )`,

  // ── Synced app tables ─────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS app_password_reset_requests (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       name VARCHAR(255) NULL,
       phone VARCHAR(20) NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       resolved_at DATETIME NULL,
       resolved_by VARCHAR(191) NULL,
       ${TS},
       synced_at DATETIME NULL,
       INDEX idx_app_prr_user (user_id),
       INDEX idx_app_prr_updated (updated_at)
     )`,
  `CREATE TABLE IF NOT EXISTS app_banners (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       title VARCHAR(255) NOT NULL,
       subtitle VARCHAR(255) NULL,
       image_url TEXT NULL,
       link_url VARCHAR(512) NULL,
       sort_order INT NOT NULL DEFAULT 0,
       is_active TINYINT(1) NOT NULL DEFAULT 1,
       starts_at DATETIME NULL,
       ends_at DATETIME NULL,
       ${TS},
       synced_at DATETIME NULL,
       INDEX idx_app_banners_updated (updated_at)
     )`,
  `CREATE TABLE IF NOT EXISTS app_settings (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       setting_key VARCHAR(100) NOT NULL,
       value TEXT NULL,
       ${TS},
       synced_at DATETIME NULL,
       UNIQUE KEY uq_app_settings_key (setting_key),
       INDEX idx_app_settings_updated (updated_at)
     )`,

  // Product reviews (synced: created in the cloud by customers, hidden/unhidden by the POS).
  `CREATE TABLE IF NOT EXISTS product_reviews (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       product_id VARCHAR(191) NOT NULL,
       customer_id VARCHAR(191) NULL,
       app_user_id VARCHAR(191) NULL,
       order_item_id VARCHAR(191) NOT NULL,
       author_name VARCHAR(100) NULL,
       rating TINYINT NOT NULL,
       comment VARCHAR(500) NULL,
       is_hidden TINYINT(1) NOT NULL DEFAULT 0,
       hidden_by VARCHAR(191) NULL,
       hidden_at DATETIME NULL,
       hidden_reason VARCHAR(255) NULL,
       ${TS},
       synced_at DATETIME NULL,
       UNIQUE KEY uq_product_reviews_item (order_item_id),
       INDEX idx_product_reviews_product (product_id, is_hidden),
       INDEX idx_product_reviews_updated (updated_at)
     )`,

  // ── Cloud-only app tables ─────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS wishlists (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       product_id VARCHAR(191) NOT NULL,
       ${TS},
       UNIQUE KEY uq_wishlist (user_id, product_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_notifications (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       type VARCHAR(32) NOT NULL,
       channel VARCHAR(24) NOT NULL,
       title VARCHAR(255) NOT NULL,
       body TEXT NOT NULL,
       data TEXT NULL,
       read_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_app_notif_user (user_id, created_at)
     )`,
  `CREATE TABLE IF NOT EXISTS notification_jobs (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       type VARCHAR(32) NOT NULL,
       channel VARCHAR(24) NOT NULL,
       title VARCHAR(255) NOT NULL,
       body TEXT NOT NULL,
       data TEXT NULL,
       dedupe_key VARCHAR(191) NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       attempts INT NOT NULL DEFAULT 0,
       next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       last_error TEXT NULL,
       sent_at DATETIME NULL,
       ${TS},
       UNIQUE KEY uq_notif_jobs_dedupe (dedupe_key),
       INDEX idx_notif_jobs_status (status, next_attempt_at)
     )`,
  // Transactional email queue + status log. One row per (event type, entity id). NO email addresses stored:
  // user_id + sha256 hash only. payload holds ids / short text (verification codes are wiped once the job is final).
  `CREATE TABLE IF NOT EXISTS email_jobs (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       event_type VARCHAR(32) NOT NULL,
       entity_id VARCHAR(191) NOT NULL,
       dedupe_key VARCHAR(191) NOT NULL,
       lang VARCHAR(5) NOT NULL DEFAULT 'en',
       payload TEXT NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       attempts INT NOT NULL DEFAULT 0,
       next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       to_hash CHAR(64) NULL,
       last_error VARCHAR(400) NULL,
       sent_at DATETIME NULL,
       ${TS},
       UNIQUE KEY uq_email_jobs_dedupe (dedupe_key),
       INDEX idx_email_jobs_status (status, next_attempt_at),
       INDEX idx_email_jobs_user (user_id)
     )`,
  `CREATE TABLE IF NOT EXISTS app_request_receipts (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       scope VARCHAR(32) NOT NULL,
       idempotency_key VARCHAR(128) NOT NULL,
       request_hash CHAR(64) NULL,
       response_status INT NULL,
       response_body MEDIUMTEXT NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       UNIQUE KEY uq_app_receipt (user_id, scope, idempotency_key)
     )`,
  `CREATE TABLE IF NOT EXISTS app_addresses (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       label VARCHAR(64) NOT NULL DEFAULT 'Home',
       recipient_name VARCHAR(255) NOT NULL,
       phone VARCHAR(32) NOT NULL,
       line1 VARCHAR(255) NOT NULL,
       line2 VARCHAR(255) NULL,
       city VARCHAR(128) NOT NULL,
       district VARCHAR(128) NULL,
       postal_code VARCHAR(16) NULL,
       latitude DECIMAL(10,7) NULL,
       longitude DECIMAL(10,7) NULL,
       is_default TINYINT(1) NOT NULL DEFAULT 0,
       ${TS},
       INDEX idx_app_addr_user (user_id)
     )`,
  // Smart Buy join requests (agent initiated or customer self join). NIC photos are PRIVATE files (privateFiles.ts).
  `CREATE TABLE IF NOT EXISTS smartbuy_join_requests (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       source VARCHAR(16) NOT NULL,
       submitted_by_user_id VARCHAR(191) NOT NULL,
       agent_id VARCHAR(191) NULL,
       customer_id VARCHAR(191) NULL,
       scheme_id VARCHAR(191) NOT NULL,
       full_name VARCHAR(255) NOT NULL,
       phone VARCHAR(32) NOT NULL,
       nic_number VARCHAR(32) NOT NULL,
       address VARCHAR(512) NULL,
       notes VARCHAR(500) NULL,
       nic_front_ref VARCHAR(80) NULL,
       nic_back_ref VARCHAR(80) NULL,
       client_event_id VARCHAR(64) NOT NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       reject_reason VARCHAR(300) NULL,
       decided_by VARCHAR(100) NULL,
       decided_at DATETIME NULL,
       member_id VARCHAR(191) NULL,
       ${TS},
       UNIQUE KEY uq_join_event (submitted_by_user_id, client_event_id),
       INDEX idx_join_status (status, created_at),
       INDEX idx_join_phone (phone, scheme_id, status)
     )`,
  // Bank transfer slips for app orders (PRIVATE image). One row per upload; the POS verifies or rejects.
  `CREATE TABLE IF NOT EXISTS order_payment_slips (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       order_id VARCHAR(191) NOT NULL,
       app_user_id VARCHAR(191) NOT NULL,
       file_ref VARCHAR(80) NOT NULL,
       reference VARCHAR(200) NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       reject_reason VARCHAR(300) NULL,
       reviewed_by VARCHAR(100) NULL,
       reviewed_at DATETIME NULL,
       client_event_id VARCHAR(64) NOT NULL,
       ${TS},
       UNIQUE KEY uq_slip_event (app_user_id, client_event_id),
       INDEX idx_slip_order (order_id),
       INDEX idx_slip_status (status, created_at)
     )`,
  `CREATE TABLE IF NOT EXISTS stock_reservations (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       order_id VARCHAR(191) NULL,
       user_id VARCHAR(191) NULL,
       product_id VARCHAR(191) NOT NULL,
       variant_id VARCHAR(191) NULL,
       branch_id VARCHAR(191) NOT NULL,
       quantity DECIMAL(12,2) NOT NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'active',
       expires_at DATETIME NULL,
       ${TS},
       INDEX idx_resv_product (product_id, branch_id, status),
       INDEX idx_resv_order (order_id)
     )`,

  // ── Sales force v1.0 (cloud-only; hierarchy comes only from staff_assignments) ──
  `CREATE TABLE IF NOT EXISTS staff_assignments (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       staff_id VARCHAR(191) NOT NULL,
       level_key VARCHAR(24) NOT NULL,
       scope_type VARCHAR(12) NOT NULL DEFAULT 'company',
       scope_id VARCHAR(191) NULL,
       reports_to_staff_id VARCHAR(191) NULL,
       active_from DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       active_to DATETIME NULL,
       ${TS},
       INDEX idx_staff_assign_staff (staff_id, active_to),
       INDEX idx_staff_assign_boss (reports_to_staff_id, active_to)
     )`,
  `CREATE TABLE IF NOT EXISTS staff_targets (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       staff_id VARCHAR(191) NOT NULL,
       period CHAR(7) NOT NULL,
       amount DECIMAL(14,2) NOT NULL DEFAULT 0,
       registrations_target INT NULL,
       active_from DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       deactivated_at DATETIME NULL,
       set_by VARCHAR(191) NULL,
       is_override TINYINT(1) NOT NULL DEFAULT 0,
       ${TS},
       INDEX idx_staff_targets (staff_id, period, deactivated_at)
     )`,
  `CREATE TABLE IF NOT EXISTS field_visits (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       staff_id VARCHAR(191) NOT NULL,
       customer_id VARCHAR(191) NULL,
       prospect_name VARCHAR(255) NULL,
       prospect_phone VARCHAR(40) NULL,
       lat DECIMAL(10,7) NULL,
       lng DECIMAL(10,7) NULL,
       gps_missing TINYINT(1) NOT NULL DEFAULT 0,
       visited_at DATETIME NOT NULL,
       outcome VARCHAR(20) NOT NULL,
       reason VARCHAR(300) NULL,
       follow_up_at DATETIME NULL,
       notes VARCHAR(1000) NULL,
       client_event_id VARCHAR(64) NOT NULL,
       ${TS},
       UNIQUE KEY uq_visit_event (staff_id, client_event_id),
       INDEX idx_visit_staff (staff_id, visited_at),
       INDEX idx_visit_followup (follow_up_at)
     )`,
  // Smart Buy cash collected in the app: cloud-only bookkeeping beside the chit_contributions row (id = the app's client event id).
  // The unique key keeps receipt numbers unique per agent even when several offline receipts arrive late.
  `CREATE TABLE IF NOT EXISTS app_collections (
       contribution_id CHAR(36) NOT NULL PRIMARY KEY,
       agent_id VARCHAR(191) NOT NULL,
       member_id VARCHAR(191) NOT NULL,
       receipt_number VARCHAR(64) NOT NULL,
       receipt_seq INT NULL,
       ${TS},
       UNIQUE KEY uq_app_collection_receipt (agent_id, receipt_number),
       INDEX idx_app_collection_agent (agent_id, receipt_seq)
     )`,
  // credit for a sale goes to the officer on the invoice at the time of the sale (pushed by the POS; older rows fall back to agent_code)
  `ALTER TABLE invoices ADD COLUMN agent_id CHAR(36) NULL`,

  // ── New columns on existing tables (all nullable / defaulted) ─────────
  // products: app fields + POS fields that existed only on the desktop (so the sync no longer drops them)
  `ALTER TABLE products ADD COLUMN is_online TINYINT(1) NOT NULL DEFAULT 1`,
  `ALTER TABLE products ADD COLUMN slug VARCHAR(191) NULL`,
  `ALTER TABLE products ADD COLUMN gallery TEXT NULL`,
  `ALTER TABLE products ADD COLUMN short_description VARCHAR(512) NULL`,
  `ALTER TABLE products ADD COLUMN unit VARCHAR(32) NULL`,
  `ALTER TABLE products ADD COLUMN discount_pct DECIMAL(6,2) NOT NULL DEFAULT 0`,
  `ALTER TABLE products ADD COLUMN not_for_sale TINYINT(1) NOT NULL DEFAULT 0`,
  `ALTER TABLE products ADD COLUMN enable_emi TINYINT(1) NOT NULL DEFAULT 0`,
  `ALTER TABLE products ADD COLUMN is_manage_stock TINYINT(1) NOT NULL DEFAULT 1`,
  `ALTER TABLE products ADD COLUMN sale_by VARCHAR(16) NOT NULL DEFAULT 'normal'`,
  `ALTER TABLE products ADD COLUMN product_type VARCHAR(16) NOT NULL DEFAULT 'single'`,
  `ALTER TABLE products ADD COLUMN is_featured TINYINT(1) NOT NULL DEFAULT 0`,
  `ALTER TABLE products ADD INDEX idx_products_updated (updated_at)`,
  `ALTER TABLE categories ADD COLUMN image_url TEXT NULL`,
  `ALTER TABLE branches ADD COLUMN latitude DECIMAL(10,7) NULL`,
  `ALTER TABLE branches ADD COLUMN longitude DECIMAL(10,7) NULL`,
  // Delivery time shown on product pages (set per branch in the POS Online Store page; all NULL = not shown)
  `ALTER TABLE branches ADD COLUMN delivery_eta_min_days INT NULL`,
  `ALTER TABLE branches ADD COLUMN delivery_eta_max_days INT NULL`,
  `ALTER TABLE branches ADD COLUMN delivery_eta_text VARCHAR(120) NULL`,
  // In-app updates (cloud-only, NOT synced to the POS): one row per platform + channel. Edited from POS "App Versions".
  `CREATE TABLE IF NOT EXISTS app_versions (
       id VARCHAR(40) NOT NULL PRIMARY KEY,
       platform VARCHAR(16) NOT NULL,
       channel VARCHAR(16) NOT NULL,
       latest_version VARCHAR(40) NOT NULL,
       min_version VARCHAR(40) NOT NULL,
       critical TINYINT(1) NOT NULL DEFAULT 0,
       release_notes TEXT NULL,
       update_url VARCHAR(500) NULL,
       apk_sha256 CHAR(64) NULL,
       apk_size_bytes BIGINT NULL,
       updated_by VARCHAR(191) NULL,
       ${TS},
       UNIQUE KEY uq_app_versions_pc (platform, channel)
     )`,
  // Google Play reviewer accounts (cloud-only table): their orders are tagged TEST in the order notes.
  `ALTER TABLE app_users ADD COLUMN is_review_account TINYINT(1) NOT NULL DEFAULT 0`,
  // NIC retention: NIC number + photos are wiped 30 days after the decision (joinLib.purgeJoinRetention)
  `ALTER TABLE smartbuy_join_requests ADD COLUMN purged_at DATETIME NULL`,
  // Customer self join: the branch the applicant picked (becomes chit_members.enrolled_branch_id on approval)
  `ALTER TABLE smartbuy_join_requests ADD COLUMN branch_id VARCHAR(191) NULL`,
  // App Control: banner targeting + per-language images (link_url stays readable; an https link_url reads as link_type 'url')
  `ALTER TABLE app_banners ADD COLUMN link_type VARCHAR(12) NOT NULL DEFAULT 'none'`,
  `ALTER TABLE app_banners ADD COLUMN link_target VARCHAR(500) NULL`,
  `ALTER TABLE app_banners ADD COLUMN audience VARCHAR(12) NOT NULL DEFAULT 'all'`,
  `ALTER TABLE app_banners ADD COLUMN image_en TEXT NULL`,
  `ALTER TABLE app_banners ADD COLUMN image_ta TEXT NULL`,
  `ALTER TABLE app_banners ADD COLUMN image_si TEXT NULL`,
  // Anonymous banner counters (cloud-only, NOT synced): one row per banner per Asia/Colombo day. No personal data.
  `CREATE TABLE IF NOT EXISTS app_banner_stats (
       banner_id VARCHAR(191) NOT NULL,
       day DATE NOT NULL,
       impressions INT NOT NULL DEFAULT 0,
       taps INT NOT NULL DEFAULT 0,
       PRIMARY KEY (banner_id, day),
       INDEX idx_banner_stats_day (day)
     )`,
  `ALTER TABLE customer_orders ADD COLUMN channel VARCHAR(8) NOT NULL DEFAULT 'pos'`,
  `ALTER TABLE customer_orders ADD COLUMN app_user_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN assigned_agent_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN delivery_fee DECIMAL(14,2) NOT NULL DEFAULT 0`,
  `ALTER TABLE customer_orders ADD COLUMN payment_method VARCHAR(24) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN wallet_amount DECIMAL(14,2) NOT NULL DEFAULT 0`,
  `ALTER TABLE customer_orders ADD COLUMN delivery_otp_hash VARCHAR(160) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN needs_call_confirmation TINYINT(1) NOT NULL DEFAULT 0`,
  `ALTER TABLE customer_orders ADD COLUMN estimated_delivery_date DATETIME NULL`,
  `ALTER TABLE customer_orders ADD COLUMN status_history TEXT NULL`,
  `ALTER TABLE customer_orders ADD COLUMN payment_reference VARCHAR(255) NULL`,
  `ALTER TABLE customer_orders ADD INDEX idx_customer_orders_app_user (app_user_id)`,
  // Agent-assisted ordering (v1.1 M6): who placed the order for whom, and the wallet reservation that pays part of it.
  `ALTER TABLE customer_orders ADD COLUMN placed_by_agent_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN on_behalf_of_customer_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_orders ADD COLUMN wallet_transaction_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_orders ADD INDEX idx_customer_orders_placed_by (placed_by_agent_id)`,
  // Cloud-only (NOT synced, never reaches a POS PC): a keyed hash of the member's NIC, made when the join request is
  // submitted, so an agent's "buy for customer" can be checked after the 30-day NIC wipe. The NIC itself is not kept.
  `CREATE TABLE IF NOT EXISTS smartbuy_nic_verifiers (
       request_id VARCHAR(191) NOT NULL PRIMARY KEY,
       nic_hmac CHAR(64) NOT NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`,
  // Cloud-only: one row per verified "buying for customer" session, and every verification attempt (for the lockout).
  `CREATE TABLE IF NOT EXISTS agent_proxy_sessions (
       id VARCHAR(64) NOT NULL PRIMARY KEY,
       agent_id VARCHAR(191) NOT NULL,
       member_id VARCHAR(191) NOT NULL,
       customer_id VARCHAR(191) NOT NULL,
       expires_at DATETIME NOT NULL,
       ended_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_proxy_sessions_agent (agent_id, created_at)
     )`,
  `CREATE TABLE IF NOT EXISTS agent_proxy_attempts (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       agent_id VARCHAR(191) NOT NULL,
       member_id VARCHAR(191) NOT NULL,
       ok TINYINT(1) NOT NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_proxy_attempts (agent_id, member_id, created_at)
     )`,
  `ALTER TABLE customer_orders ADD INDEX idx_customer_orders_agent (assigned_agent_id)`,
  `ALTER TABLE customer_orders ADD COLUMN invoice_id VARCHAR(191) NULL`,
  `ALTER TABLE invoices ADD COLUMN source_order_id VARCHAR(191) NULL`,
  `ALTER TABLE invoices ADD COLUMN delivery_fee DECIMAL(14,2) NOT NULL DEFAULT 0`,
  `ALTER TABLE invoices ADD UNIQUE INDEX uq_invoices_source_order (source_order_id)`,
  `ALTER TABLE customer_order_items ADD COLUMN net_unit_price DECIMAL(14,4) NULL`,
  `ALTER TABLE customer_order_items ADD COLUMN tax_rate DECIMAL(5,2) NULL`,
  `ALTER TABLE customer_order_items ADD COLUMN tax_amount DECIMAL(14,2) NULL`,
  `ALTER TABLE customer_order_items ADD COLUMN variant_id VARCHAR(191) NULL`,
  `ALTER TABLE customer_order_items ADD COLUMN variant_name VARCHAR(255) NULL`,
  `ALTER TABLE customer_order_items ADD COLUMN product_name VARCHAR(255) NULL`,

  // ── Smart Buy wallet (cloud-only, see lib/walletSync.ts) ──────────────
  // Wallet spends a till pushed that the ledger could not cover, until an admin collects or writes them off.
  `CREATE TABLE IF NOT EXISTS smartbuy_wallet_reviews (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       transaction_id VARCHAR(191) NOT NULL,
       wallet_id VARCHAR(191) NULL,
       customer_id VARCHAR(191) NOT NULL,
       invoice_id VARCHAR(191) NULL,
       redemption_id VARCHAR(191) NULL,
       amount DECIMAL(14,2) NOT NULL,
       ledger_balance DECIMAL(14,2) NOT NULL,
       source VARCHAR(64) NULL,
       payload TEXT NOT NULL,
       device_id VARCHAR(255) NULL,
       status VARCHAR(16) NOT NULL DEFAULT 'open',
       reason TEXT NULL,
       resolved_by VARCHAR(191) NULL,
       resolved_at DATETIME NULL,
       collection_method VARCHAR(24) NULL,
       collection_reference VARCHAR(255) NULL,
       write_off_transaction_id VARCHAR(191) NULL,
       ${TS},
       UNIQUE KEY uq_wallet_review_txn (transaction_id),
       INDEX idx_wallet_review_status (status, created_at),
       INDEX idx_wallet_review_invoice (invoice_id)
     )`,
  // Money reserved by a till that requires internet for wallet payments, until its ledger line arrives.
  `CREATE TABLE IF NOT EXISTS smartbuy_wallet_holds (
       transaction_id VARCHAR(191) NOT NULL PRIMARY KEY,
       customer_id VARCHAR(191) NOT NULL,
       amount DECIMAL(14,2) NOT NULL,
       device_id VARCHAR(255) NULL,
       expires_at DATETIME NOT NULL,
       ${TS},
       INDEX idx_wallet_hold_customer (customer_id, expires_at)
     )`,
  // ── SMS gateway (v1.1 N): all cloud-only. The API token and queued numbers / texts are stored encrypted (AES-GCM).
  `CREATE TABLE IF NOT EXISTS sms_settings (
       id VARCHAR(20) NOT NULL PRIMARY KEY,
       provider VARCHAR(24) NOT NULL DEFAULT 'textlk',
       enabled TINYINT(1) NOT NULL DEFAULT 0,
       sender_id VARCHAR(20) NULL,
       token_enc TEXT NULL,
       unit_cost DECIMAL(10,4) NOT NULL DEFAULT 0,
       low_balance_units INT NOT NULL DEFAULT 100,
       last_balance DECIMAL(14,2) NULL,
       last_balance_at DATETIME NULL,
       updated_by VARCHAR(100) NULL,
       ${TS}
     )`,
  // One row per event the admin has edited / switched on. No row = the code default, switched off.
  `CREATE TABLE IF NOT EXISTS sms_templates (
       event_key VARCHAR(40) NOT NULL PRIMARY KEY,
       enabled TINYINT(1) NOT NULL DEFAULT 0,
       text_en TEXT NULL,
       text_ta TEXT NULL,
       text_si TEXT NULL,
       updated_by VARCHAR(100) NULL,
       ${TS}
     )`,
  // The queue AND the delivery log. The number and text are only kept (encrypted) while the message is waiting.
  `CREATE TABLE IF NOT EXISTS sms_log (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       event_key VARCHAR(40) NOT NULL,
       dedupe_key VARCHAR(191) NOT NULL,
       to_masked VARCHAR(20) NOT NULL,
       to_hash CHAR(64) NOT NULL,
       to_enc TEXT NULL,
       body_enc TEXT NULL,
       units INT NOT NULL DEFAULT 0,
       encoding VARCHAR(8) NULL,
       status VARCHAR(12) NOT NULL DEFAULT 'queued',
       skip_reason VARCHAR(40) NULL,
       attempts INT NOT NULL DEFAULT 0,
       next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       provider VARCHAR(24) NULL,
       provider_message_id VARCHAR(100) NULL,
       cost DECIMAL(12,4) NULL,
       user_id VARCHAR(191) NULL,
       last_error VARCHAR(300) NULL,
       sent_at DATETIME NULL,
       ${TS},
       UNIQUE KEY uq_sms_log_dedupe (dedupe_key),
       INDEX idx_sms_log_queue (status, next_attempt_at),
       INDEX idx_sms_log_created (created_at)
     )`,
  // Blacklist (never send) and opt-out (the customer said no to non-transactional SMS). Keyed by a hash of the number.
  `CREATE TABLE IF NOT EXISTS sms_suppressions (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       phone_hash CHAR(64) NOT NULL,
       phone_masked VARCHAR(20) NOT NULL,
       kind VARCHAR(12) NOT NULL,
       reason VARCHAR(200) NULL,
       created_by VARCHAR(100) NULL,
       ${TS},
       UNIQUE KEY uq_sms_supp (phone_hash, kind)
     )`,
  // Delivery verification / hand-over code: issued with the out-for-delivery SMS, checked by the app and the POS.
  `CREATE TABLE IF NOT EXISTS delivery_verification (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       order_id VARCHAR(191) NOT NULL,
       code_hash CHAR(64) NOT NULL,
       expires_at DATETIME NOT NULL,
       attempts INT NOT NULL DEFAULT 0,
       verified_at DATETIME NULL,
       superseded_at DATETIME NULL,
       ${TS},
       INDEX idx_delivery_verification_order (order_id, created_at)
     )`,
  // P6b: feature switches. Only RESTRICTIONS are ever stored (a row with enabled = 0); no row = on. Cloud-only.
  `CREATE TABLE IF NOT EXISTS app_role_features (
       role_key VARCHAR(20) NOT NULL,
       feature VARCHAR(40) NOT NULL,
       enabled TINYINT(1) NOT NULL DEFAULT 1,
       updated_by VARCHAR(100) NULL,
       ${TS},
       PRIMARY KEY (role_key, feature)
     )`,
  `CREATE TABLE IF NOT EXISTS app_user_feature_overrides (
       user_id VARCHAR(191) NOT NULL,
       feature VARCHAR(40) NOT NULL,
       enabled TINYINT(1) NOT NULL DEFAULT 0,
       updated_by VARCHAR(100) NULL,
       ${TS},
       PRIMARY KEY (user_id, feature),
       INDEX idx_app_user_feature_overrides_feature (feature)
     )`,
  // ── P6c: staff profile for people created by the staff import / office-staff path (cloud-only) ──
  // Only what the app side needs: kind (office = Director/AGM, no commission), the NIC as a KEYED hash (never the number), join date.
  // Salary, bank and targets from the spreadsheet are NOT stored here: they stay in the POS-only payroll record.
  `CREATE TABLE IF NOT EXISTS staff_profiles (
       agent_id VARCHAR(191) NOT NULL PRIMARY KEY,
       kind VARCHAR(12) NOT NULL DEFAULT 'field',
       nic_hmac CHAR(64) NULL,
       join_date DATE NULL,
       source_no INT NULL,
       created_by VARCHAR(100) NULL,
       ${TS},
       INDEX idx_staff_profiles_nic (nic_hmac)
     )`,
  // ── M7: a Smart Buy customer registered by an agent in the field, with the membership fee the agent collected (cloud-only) ──
  // One row exists only for a COMPLETED registration (the agent ticked "payment collected"); there is no draft row.
  // The NIC is kept as a keyed hash (duplicate check) and never as the number. notes = the agent's meeting notes about the customer.
  `CREATE TABLE IF NOT EXISTS smartbuy_registrations (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       client_event_id VARCHAR(64) NOT NULL,
       agent_id VARCHAR(191) NOT NULL,
       branch_id VARCHAR(191) NULL,
       customer_id VARCHAR(191) NOT NULL,
       member_id VARCHAR(191) NOT NULL,
       scheme_id VARCHAR(191) NOT NULL,
       app_user_id VARCHAR(191) NULL,
       full_name VARCHAR(255) NOT NULL,
       phone VARCHAR(20) NOT NULL,
       nic_hmac CHAR(64) NULL,
       notes TEXT NULL,
       fee_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
       payment_collected TINYINT(1) NOT NULL DEFAULT 0,
       collected_by_agent_id VARCHAR(191) NULL,
       collected_at DATETIME NULL,
       receipt_number VARCHAR(40) NOT NULL,
       login_created TINYINT(1) NOT NULL DEFAULT 0,
       ${TS},
       UNIQUE KEY uq_sb_reg_event (agent_id, client_event_id),
       UNIQUE KEY uq_sb_reg_receipt (receipt_number),
       INDEX idx_sb_reg_agent (agent_id, created_at),
       INDEX idx_sb_reg_branch (branch_id, created_at),
       INDEX idx_sb_reg_nic (nic_hmac),
       INDEX idx_sb_reg_updated (updated_at)
     )`,
  // v1.1 B: the 6-digit code that must be typed before the Smart Buy wallet can be spent (SMS event wallet_spend_otp). Cloud-only; only a keyed hash of the code.
  `CREATE TABLE IF NOT EXISTS wallet_spend_otps (
       id CHAR(36) NOT NULL PRIMARY KEY,
       customer_id VARCHAR(191) NOT NULL,
       requested_by_user_id VARCHAR(191) NULL,
       code_hash CHAR(64) NOT NULL,
       attempts INT NOT NULL DEFAULT 0,
       expires_at DATETIME NOT NULL,
       used_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_wallet_otp_customer (customer_id, created_at)
     )`,
  // v1.2: the 6-digit code texted for "Forgot password" (SMS event password_reset_otp). Cloud-only; only a keyed hash of the code.
  `CREATE TABLE IF NOT EXISTS password_reset_otps (
       id CHAR(36) NOT NULL PRIMARY KEY,
       user_id VARCHAR(191) NOT NULL,
       code_hash CHAR(64) NOT NULL,
       attempts INT NOT NULL DEFAULT 0,
       expires_at DATETIME NOT NULL,
       used_at DATETIME NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       INDEX idx_pw_otp_user (user_id, created_at)
     )`,
  // the first-period contribution taken at registration (the chit_contributions row has the registration id)
  `ALTER TABLE sms_settings ADD COLUMN languages VARCHAR(20) NOT NULL DEFAULT 'en,ta'`,
  `ALTER TABLE smartbuy_registrations ADD COLUMN cycle_no INT NULL`,
  `ALTER TABLE smartbuy_registrations ADD COLUMN contribution_id VARCHAR(191) NULL`,
  // v1.2: cash handover. An agent hands the cash they collected (Smart Buy contributions + COD) to their branch manager; the manager accepts and a voucher is issued.
  // Cloud-only. The items snapshot what was collected from whom and when; a source (sb contribution / cod order) can be in at most ONE handover.
  `CREATE TABLE IF NOT EXISTS cash_handovers (
       id CHAR(36) NOT NULL PRIMARY KEY,
       agent_id VARCHAR(191) NOT NULL,
       branch_id VARCHAR(191) NULL,
       client_event_id VARCHAR(64) NOT NULL,
       amount DECIMAL(12,2) NOT NULL DEFAULT 0,
       sb_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
       cod_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
       items_count INT NOT NULL DEFAULT 0,
       status VARCHAR(16) NOT NULL DEFAULT 'pending',
       voucher_no VARCHAR(40) NULL,
       requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       decided_at DATETIME NULL,
       decided_by_staff_id VARCHAR(191) NULL,
       decided_by_name VARCHAR(255) NULL,
       reject_reason VARCHAR(300) NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       UNIQUE KEY uq_cash_ho_event (agent_id, client_event_id),
       UNIQUE KEY uq_cash_ho_voucher (voucher_no),
       INDEX idx_cash_ho_agent (agent_id, requested_at),
       INDEX idx_cash_ho_branch (branch_id, requested_at),
       INDEX idx_cash_ho_status (status, requested_at)
     )`,
  `CREATE TABLE IF NOT EXISTS cash_handover_items (
       id CHAR(36) NOT NULL PRIMARY KEY,
       handover_id CHAR(36) NOT NULL,
       source VARCHAR(8) NOT NULL,
       source_id VARCHAR(191) NOT NULL,
       customer_name VARCHAR(255) NULL,
       reference VARCHAR(80) NULL,
       amount DECIMAL(12,2) NOT NULL DEFAULT 0,
       collected_at DATETIME NULL,
       UNIQUE KEY uq_cash_hi_source (source, source_id),
       INDEX idx_cash_hi_handover (handover_id)
     )`,
  // v1.4: winners announced from the POS (one row per draw + winning member). `credited` once an admin approved the award and the wallet ledger line was written (ledger line id = the announcement id, so the credit can only ever be written once).
  `CREATE TABLE IF NOT EXISTS winner_announcements (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       scheme_id CHAR(36) NOT NULL,
       draw_id CHAR(36) NOT NULL,
       cycle_no INT NOT NULL,
       winner_member_id CHAR(36) NOT NULL,
       winner_customer_id CHAR(36) NULL,
       award_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
       status VARCHAR(12) NOT NULL DEFAULT 'announced',
       announced_by VARCHAR(100) NULL,
       announced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       approved_by VARCHAR(100) NULL,
       approved_at DATETIME NULL,
       wallet_txn_id VARCHAR(191) NULL,
       note VARCHAR(300) NULL,
       ${TS},
       UNIQUE KEY uq_winner_draw_member (draw_id, winner_member_id),
       INDEX idx_winner_scheme (scheme_id, cycle_no),
       INDEX idx_winner_customer (winner_customer_id)
     )`,
  // v1.2: a customer an agent added with "Add member" but WITHOUT a Smart Buy scheme (no member / registration row exists): idempotency + optional NIC photo refs
  `CREATE TABLE IF NOT EXISTS agent_added_customers (
       id VARCHAR(191) NOT NULL PRIMARY KEY,
       client_event_id VARCHAR(64) NOT NULL,
       agent_id VARCHAR(191) NOT NULL,
       branch_id VARCHAR(191) NULL,
       customer_id VARCHAR(191) NOT NULL,
       app_user_id VARCHAR(191) NULL,
       login_created TINYINT(1) NOT NULL DEFAULT 0,
       nic_front_ref VARCHAR(80) NULL,
       nic_back_ref VARCHAR(80) NULL,
       created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       UNIQUE KEY uq_agent_added_event (agent_id, client_event_id),
       INDEX idx_agent_added_agent (agent_id, created_at)
     )`,
  // v1.2: the cash a delivery agent actually took on a COD order (set when the order is completed; older orders stay NULL and are never counted)
  `ALTER TABLE customer_orders ADD COLUMN cod_cash_collected DECIMAL(12,2) NULL`,
  `ALTER TABLE field_visits ADD COLUMN address VARCHAR(500) NULL`,
  `ALTER TABLE field_visits ADD COLUMN accuracy_m DECIMAL(8,1) NULL`,
  // v1.2: optional NIC photos of a member added by an agent (private file refs, same store as join requests)
  `ALTER TABLE smartbuy_registrations ADD COLUMN nic_front_ref VARCHAR(80) NULL`,
  `ALTER TABLE smartbuy_registrations ADD COLUMN nic_back_ref VARCHAR(80) NULL`,
  // vc16: winner announcement video link (shown to every customer of the scheme); and the agent-registered customer's NIC number (the POS admin customer view shows it)
  `ALTER TABLE winner_announcements ADD COLUMN video_url VARCHAR(500) NULL`,
  `ALTER TABLE customers ADD COLUMN nic VARCHAR(50) NULL`,
  `ALTER TABLE customers ADD COLUMN notes TEXT NULL`,
  `ALTER TABLE smartbuy_registrations ADD COLUMN nic_number VARCHAR(20) NULL`,
  `ALTER TABLE smartbuy_registrations ADD COLUMN address VARCHAR(512) NULL`,
  // vc16: NIC numbers are stored encrypted (nic1:<base64>), which is longer than the NIC itself - widen the two columns
  `ALTER TABLE customers MODIFY COLUMN nic VARCHAR(255) NULL`,
  `ALTER TABLE smartbuy_registrations MODIFY COLUMN nic_number VARCHAR(255) NULL`,
]
