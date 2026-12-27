"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SyncService = void 0;
exports.getSyncService = getSyncService;
const database_1 = require("../database");
const companyWorkspace_1 = require("./companyWorkspace");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const electron_1 = require("electron");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const cloudApi_1 = require("./cloudApi");
const settings_1 = require("../ipc/settings");
const companyBranding_1 = require("./companyBranding");
const roleReconcile_1 = require("./roleReconcile");
const branchReconcile_1 = require("./branchReconcile");
const productReconcile_1 = require("./productReconcile");
const licenseService_1 = require("./licenseService");
const store = (0, companyWorkspace_1.createCompanyStore)();
// Issue 36: was 10 — a large bulk push (e.g. a 447-product bulk delete)
// took ~45 cycles to drain at 10/cycle, since every cycle also pays the
// full pullChanges() cost regardless. Raised to 50 to cut that roughly 3x;
// the per-item REQUEST_DELAY_MS throttle below is untouched (shared-backend
// rate-limit protection, out of scope for this fix).
const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 5;
const REQUEST_DELAY_MS = 300;
const STALE_PROCESSING_MINUTES = 3;
const SYNC_INTERVAL_MS = 60000;
const STARTUP_SYNC_DELAY_MS = 4000;
const DRAIN_RETRY_MS = 1500;
// Issue 37 (36c) — near-instant propagation for the tables that matter most
// for a cashier's day-to-day experience (products/pricing, stock counts,
// categories) without shortening the full-table cycle. A lightweight
// watermark check every 10s is fast enough for another till to see changes
// while avoiding a permanent network request loop on low-powered devices.
// escalating to a targeted pull only when tracked data actually changed.
const WATERMARK_INTERVAL_MS = 10000;
const WATERMARK_STARTUP_DELAY_MS = 15000;
const WATERMARK_TABLES = ['categories', 'products', 'stocks', 'stock_transfers', 'branch_transfers', 'branch_transfer_items', 'data_clear_events'];
const DEFAULT_FAILED_RETRY_MINUTES = 2;
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
function notifyPendingDeletions(item) {
    try {
        const wins = electron_1.BrowserWindow?.getAllWindows ? electron_1.BrowserWindow.getAllWindows() : [];
        for (const win of wins) {
            if (!win.isDestroyed()) {
                win.webContents.send('sync:pendingDeletions', item);
            }
        }
    }
    catch {
        // In headless or test environments
    }
}
function notifyRendererDataChanged() {
    try {
        const wins = electron_1.BrowserWindow?.getAllWindows ? electron_1.BrowserWindow.getAllWindows() : [];
        for (const win of wins) {
            if (!win.isDestroyed())
                win.webContents.send('sync:dataChanged');
        }
    }
    catch {
        // Renderer may not exist yet during startup sync.
    }
}
function notifyDataClearEvent(eventId) {
    try {
        const wins = electron_1.BrowserWindow?.getAllWindows ? electron_1.BrowserWindow.getAllWindows() : [];
        for (const win of wins) {
            if (!win.isDestroyed())
                win.webContents.send('app:dataClearEvent', { eventId });
        }
    }
    catch {
        // The persisted pending event is also checked at boot and polled by App.tsx.
    }
}
class SyncService {
    constructor() {
        this.timer = null;
        this.startupTimer = null;
        this.drainTimer = null;
        this.watermarkTimer = null;
        this.watermarkStartupTimer = null;
        this.watermarkChecking = false;
        this.running = false;
        this.colCache = new Map();
        this.notNullDefaultCache = new Map();
        this.backoffUntil = 0;
        // Issue 35: reconcileDefaultRolesFromCloud() previously only ran inside
        // needsBootstrapPull() (empty local `users` table) — so an already-
        // activated device with drifted role data never self-healed on a normal
        // app update, only on first-ever activation. This flag makes the full
        // role reconciliation run once per process launch instead, regardless of
        // bootstrap state — cheap (a handful of role/user rows) and only once,
        // not on every 15s tick.
        this.startupReconcileDone = false;
    }
    start() {
        if (this.timer)
            return;
        // A hard shutdown can leave the persisted display flag set even though no
        // sync exists in this new process.
        store.set('sync_running', false);
        this.timer = setInterval(() => this.runOnce(), SYNC_INTERVAL_MS);
        // Let the renderer become interactive before the first comprehensive
        // cloud reconciliation starts. Outbox writes still call runSoon().
        this.startupTimer = setTimeout(() => {
            this.startupTimer = null;
            this.runOnce();
        }, STARTUP_SYNC_DELAY_MS);
        if (!this.watermarkTimer && !this.watermarkStartupTimer) {
            // The first full sync already covers these tables. Start the quick
            // watermark watcher only after startup work has settled.
            this.watermarkStartupTimer = setTimeout(() => {
                this.watermarkStartupTimer = null;
                void this.checkWatermark();
                this.watermarkTimer = setInterval(() => this.checkWatermark(), WATERMARK_INTERVAL_MS);
            }, WATERMARK_STARTUP_DELAY_MS);
        }
    }
    stop() {
        if (this.timer)
            clearInterval(this.timer);
        if (this.startupTimer)
            clearTimeout(this.startupTimer);
        if (this.drainTimer)
            clearTimeout(this.drainTimer);
        if (this.watermarkTimer)
            clearInterval(this.watermarkTimer);
        if (this.watermarkStartupTimer)
            clearTimeout(this.watermarkStartupTimer);
        this.timer = null;
        this.startupTimer = null;
        this.drainTimer = null;
        this.watermarkTimer = null;
        this.watermarkStartupTimer = null;
    }
    isBusy() {
        return this.running || this.watermarkChecking;
    }
    // Issue 37 (36c) — the fast path. Skips entirely while a full runOnce()
    // cycle is already in flight (it will cover these same 3 tables anyway as
    // part of its normal sweep) or while the device is locked/offline, so
    // this never does redundant or unauthorized work.
    async checkWatermark() {
        if (this.watermarkChecking || this.running)
            return;
        if (Date.now() < this.backoffUntil)
            return;
        if ((0, licenseService_1.isDeviceLocked)())
            return;
        const cloud = this.getCloudApi();
        if (!cloud)
            return;
        this.watermarkChecking = true;
        try {
            const { watermark } = await cloud.getSyncWatermark();
            if (!watermark)
                return;
            const lastSeen = store.get('last_seen_watermark');
            if (lastSeen === watermark)
                return;
            // First-ever check on a device (no lastSeen yet) — nothing to react
            // to, the normal bootstrap/full-cycle pull already covers it.
            await this.pullWatermarkTables(cloud);
            store.set('last_seen_watermark', watermark);
        }
        catch (err) {
            if (err instanceof cloudApi_1.DeviceRevokedError) {
                (0, licenseService_1.reportDeviceRevoked)(err.message);
                return;
            }
            if (err instanceof cloudApi_1.CloudRateLimitError)
                return; // let the main cycle's backoff handle it
            console.error('[SyncService] Watermark check failed:', err);
        }
        finally {
            this.watermarkChecking = false;
        }
    }
    // Targeted pull for just the watermark-tracked tables — same upsert logic
    // as the full pullChanges() loop (insertFiltered), same idempotency
    // guarantees, just scoped to the watermark tables instead of the full set and on its own cursor
    // so it never interacts with pullChanges()'s own cursor bookkeeping.
    async pullWatermarkTables(cloud) {
        await this.pullTables(cloud, WATERMARK_TABLES);
        notifyRendererDataChanged();
    }
    getCloudApi() {
        const settings = store.get('app_settings');
        const baseUrl = String(settings?.cloud_api_url || '').trim();
        // decryptSecret passes plaintext values through unchanged
        const apiKey = (0, settings_1.decryptSecret)(settings?.cloud_api_key).trim();
        if (!baseUrl || !apiKey)
            return null;
        const deviceId = store.get('device_id') ?? null;
        return new cloudApi_1.CloudApi({ baseUrl, apiKey, deviceId });
    }
    async runOnce() {
        if (process.env.POS_TEST_MODE === '1')
            return false;
        if (this.running || this.watermarkChecking)
            return false;
        if (Date.now() < this.backoffUntil)
            return false;
        // Phase 1 device-authorization work — a locked device must not push or
        // pull anything, even if it somehow still has connectivity (defense in
        // depth alongside the UI-level lock screen in App.tsx).
        if ((0, licenseService_1.isDeviceLocked)())
            return false;
        this.running = true;
        store.set('sync_running', true);
        try {
            const cloud = this.getCloudApi();
            if (!cloud)
                throw new Error('Cloud API is not configured');
            if (!await this.checkOnline(cloud))
                throw new Error('Cloud server is unavailable');
            this.resetStaleProcessing();
            this.resetFailedForAutoRetry();
            // A fresh/company-switched workspace seeds an offline Main Branch before
            // cloud activation. Repair that identity and any double-submit branch
            // codes before either pushes or pulls can make the duplicates durable.
            (0, branchReconcile_1.ensureLocalBranchIdentity)((0, database_1.getDb)(), String(store.get('device_branch_id') || '') || null);
            if (!this.startupReconcileDone) {
                this.startupReconcileDone = true;
                await this.reconcileDefaultRolesFromCloud(cloud);
                await this.reconcileUserRolesFromCloud(cloud);
            }
            if (this.needsBootstrapPull()) {
                this.ensureLocalSystemRoles();
                await this.reconcileDefaultRolesFromCloud(cloud);
                store.delete('last_pull_timestamp');
                store.delete('sync_table_cursors_v2');
                store.delete('sync_pull_errors');
                store.delete('last_deletion_pull_timestamp');
            }
            await this.processBatch(cloud);
            // Previously gated the ENTIRE pull (every table) on the local outbox
            // being fully drained — but pullChanges() already has its own correct,
            // per-record protection against clobbering a genuinely in-flight local
            // push (the `pendingIds` skip-list below), so this outer gate was only
            // ever redundant with that, and actively harmful: one slow-draining or
            // repeatedly-failing item (any table) delayed every OTHER table's pull
            // too, sometimes for the full ~2-minute resetFailedForAutoRetry cycle.
            await this.pullChanges(cloud);
            notifyRendererDataChanged();
            await this.syncBranding(cloud);
            await this.reconcileSupportSession(cloud);
            const unfinished = (0, database_1.getDb)().prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE status != 'synced'").get();
            const isolated = (0, database_1.getDb)().prepare("SELECT COUNT(*) AS n FROM sync_pull_quarantine WHERE status='pending'").get();
            const warnings = [];
            if (unfinished.n)
                warnings.push(`${unfinished.n} upload(s) queued for background retry`);
            if (isolated.n)
                warnings.push(`${isolated.n} incoming record(s) isolated for background repair`);
            if (warnings.length)
                store.set('sync_cycle_warning', warnings.join('; '));
            else
                store.delete('sync_cycle_warning');
            store.delete('sync_cycle_error');
            store.set('last_successful_sync_v2_at', new Date().toISOString());
            // Resolved rows are useful for short-term diagnostics, but must not make
            // the local database grow forever on long-running customer devices.
            (0, database_1.getDb)().prepare(`DELETE FROM sync_pull_quarantine
        WHERE status='resolved' AND datetime(resolved_at) < datetime('now','-30 days')`).run();
            return true;
        }
        catch (err) {
            store.set('sync_cycle_error', err instanceof Error ? err.message : String(err));
            if (err instanceof cloudApi_1.CloudRateLimitError) {
                this.backoffUntil = Date.now() + err.retryAfterSeconds * 1000;
                console.warn(`[SyncService] Rate limited. Retrying after ${err.retryAfterSeconds}s`);
                return false;
            }
            if (err instanceof cloudApi_1.DeviceRevokedError) {
                (0, licenseService_1.reportDeviceRevoked)(err.message);
                return false;
            }
            console.error('[SyncService]', err);
            return false;
        }
        finally {
            this.running = false;
            store.set('sync_running', false);
            if (Date.now() >= this.backoffUntil && this.safeHasPendingPushes()) {
                this.scheduleSoon(DRAIN_RETRY_MS);
            }
        }
    }
    runSoon() {
        this.scheduleSoon(250);
    }
    // Admin login is normally local-first. If one device missed the cloud user
    // row or an updated password hash, repair just that verified identity from
    // the cloud and let the caller retry the local login. The password never
    // leaves the main process and no cloud hash is exposed to the renderer.
    async repairLoginUser(email, password) {
        if ((0, licenseService_1.isDeviceLocked)())
            return false;
        const cloud = this.getCloudApi();
        if (!cloud)
            return false;
        const normalizedEmail = String(email || '').trim().toLowerCase();
        if (!normalizedEmail || !password)
            return false;
        try {
            let cloudUsers;
            try {
                // Current servers support an indexed, exact identity lookup. Keep the
                // epoch fallback so a desktop update remains compatible during a
                // rolling backend deployment.
                cloudUsers = await cloud.related('users', normalizedEmail.includes('@') ? 'email' : 'login_id', [normalizedEmail]);
            }
            catch {
                cloudUsers = await cloud.changes('users', '1970-01-01T00:00:00.000Z');
            }
            const cloudUser = cloudUsers.find(row => (String(row.email || '').trim().toLowerCase() === normalizedEmail || String(row.login_id || '').toLowerCase() === normalizedEmail)
                && ![0, false, '0'].includes(row.is_active));
            const cloudHash = String(cloudUser?.password_hash || '');
            if (!cloudUser || !cloudHash || !await bcryptjs_1.default.compare(password, cloudHash))
                return false;
            const db = (0, database_1.getDb)();
            const cloudRoleId = String(cloudUser.role_id || '');
            if (!cloudRoleId)
                return false;
            let localRole = db.prepare('SELECT id, name FROM roles WHERE id=? LIMIT 1').get(cloudRoleId);
            if (!localRole) {
                const role = (await cloud.related('roles', 'id', [cloudRoleId]))[0];
                if (!role)
                    return false;
                this.insertFiltered(db, 'roles', role);
                localRole = db.prepare('SELECT id, name FROM roles WHERE id=? OR name=? LIMIT 1')
                    .get(cloudRoleId, String(role.name || ''));
            }
            if (!localRole)
                return false;
            const branchId = cloudUser.branch_id ? String(cloudUser.branch_id) : null;
            if (branchId && !db.prepare('SELECT id FROM branches WHERE id=? LIMIT 1').get(branchId)) {
                const branch = (await cloud.related('branches', 'id', [branchId]))[0];
                if (!branch)
                    return false;
                this.insertFiltered(db, 'branches', branch);
            }
            const repairedUser = { ...cloudUser, role_id: localRole.id };
            this.insertFiltered(db, 'users', repairedUser);
            // A legacy queued profile edit may contain the old full-row password
            // hash. Keep the edit, but replace its credentials with the hash that
            // was just verified so the next upload cannot undo this repair for all
            // other devices.
            const queued = db.prepare(`SELECT id, payload FROM sync_queue
        WHERE table_name='users' AND record_id=? AND status IN ('pending','processing','failed')`)
                .all(String(cloudUser.id));
            for (const item of queued) {
                try {
                    const payload = JSON.parse(item.payload);
                    payload.password_hash = cloudHash;
                    if (cloudUser.pin_hash)
                        payload.pin_hash = cloudUser.pin_hash;
                    else
                        delete payload.pin_hash;
                    db.prepare('UPDATE sync_queue SET payload=? WHERE id=?').run(JSON.stringify(payload), item.id);
                }
                catch {
                    // A malformed queue row remains available to normal diagnostics.
                }
            }
            const repaired = db.prepare('SELECT password_hash FROM users WHERE id=? LIMIT 1')
                .get(String(cloudUser.id));
            const valid = Boolean(repaired?.password_hash && await bcryptjs_1.default.compare(password, repaired.password_hash));
            if (valid)
                notifyRendererDataChanged();
            return valid;
        }
        catch (error) {
            console.warn('[SyncService] Online login identity repair failed:', error);
            return false;
        }
    }
    scheduleSoon(ms) {
        if (this.drainTimer)
            return;
        this.drainTimer = setTimeout(() => {
            this.drainTimer = null;
            this.runOnce();
        }, ms);
    }
    async processBatch(cloud) {
        const db = (0, database_1.getDb)();
        const items = db.prepare(`
      SELECT * FROM sync_queue
      WHERE status = 'pending' AND attempts < ?
      AND (table_name != 'product_search_keywords' OR ?=1)
      ORDER BY created_at ASC, rowid ASC
      LIMIT ?
    `).all(MAX_ATTEMPTS, store.get('app_settings')?.keywords_enabled === true ? 1 : 0, BATCH_SIZE);
        if (items.length === 0)
            return;
        for (const item of items) {
            const predecessor = db.prepare(`SELECT 1 FROM sync_queue WHERE table_name=? AND record_id=?
        AND status IN ('pending','processing','failed') AND rowid < (SELECT rowid FROM sync_queue WHERE id=?) LIMIT 1`)
                .get(item.table_name, item.record_id, item.id);
            if (predecessor)
                continue;
            const claim = db.prepare(`UPDATE sync_queue SET status='processing'
        WHERE id=? AND status='pending' AND payload=? AND operation=?`).run(item.id, item.payload, item.operation);
            if (!claim.changes)
                continue;
            await this.syncItem(cloud, item, db);
            await sleep(REQUEST_DELAY_MS);
        }
    }
    resetStaleProcessing() {
        const db = (0, database_1.getDb)();
        db.prepare(`
      UPDATE sync_queue
      SET status='pending', last_error='Recovered stale processing item'
      WHERE status='processing'
        AND datetime(created_at) <= datetime('now', ?)
    `).run(`-${STALE_PROCESSING_MINUTES} minutes`);
    }
    resetFailedForAutoRetry() {
        const db = (0, database_1.getDb)();
        const result = db.prepare(`
      UPDATE sync_queue
      SET status='pending',
          attempts=0,
          last_error='Automatic retry scheduled'
      WHERE status='failed'
        AND (next_retry_at IS NULL OR datetime(next_retry_at) <= datetime('now'))
    `).run();
        if (result.changes > 0) {
            console.info(`[SyncService] Auto-retrying ${result.changes} failed sync item(s)`);
        }
    }
    hasPendingPushes() {
        const db = (0, database_1.getDb)();
        const row = db.prepare(`
      SELECT COUNT(*) as c
      FROM sync_queue
      WHERE status IN ('pending','processing') AND attempts < ?
    `).get(MAX_ATTEMPTS);
        return row.c > 0;
    }
    safeHasPendingPushes() {
        try {
            return this.hasPendingPushes();
        }
        catch {
            return false;
        }
    }
    needsBootstrapPull() {
        try {
            const db = (0, database_1.getDb)();
            const row = db.prepare(`SELECT COUNT(*) as c FROM users WHERE is_active=1`).get();
            return row.c === 0;
        }
        catch {
            return false;
        }
    }
    ensureLocalSystemRoles() {
        try {
            const db = (0, database_1.getDb)();
            db.prepare(`
        INSERT OR IGNORE INTO roles (id, name, permissions)
        VALUES
          ('3a6b8c9d-1e2f-4a3b-8c9d-1e2f3a6b8c9d', 'Company Admin', '{"all":true}'),
          ('4b7c9d0e-2f3a-5b4c-9d0e-2f3a4b7c9d0e', 'Branch Manager', '{"pos":true,"inventory":true,"reports":true,"customers":true,"employees":true,"coupons":true,"coupons_create":true,"coupons_reports":true}'),
          ('5c8d0e1f-3a4b-6c5d-0e1f-3a4b5c8d0e1f', 'Cashier', '{"pos":true,"customers":true}'),
          ('6d9e1f2a-4b5c-7d6e-1f2a-4b5c6d9e1f2a', 'Warehouse Staff', '{"inventory":true,"transfers":true}'),
          ('7e0f2a3b-5c6d-8e7f-2a3b-5c6d7e0f2a3b', 'Delivery Staff', '{"deliveries":true}')
      `).run();
        }
        catch {
            // Cloud sync can continue; insertFiltered will surface any real schema issue.
        }
    }
    // Issue 32a: ensureLocalSystemRoles() above just re-seeded the 5 default
    // roles at their fixed local placeholder ids — this is the exact
    // recurring trigger that caused the Issue 31 incident (a bootstrap pull
    // reintroducing placeholder ids that don't match this tenant's real cloud
    // role ids). Reconcile immediately, before pullChanges() processes
    // `users`, so role_id references resolve correctly on the very first
    // pass instead of falling back to a guess.
    async reconcileDefaultRolesFromCloud(cloud) {
        try {
            const cloudRoles = await cloud.changes('roles', '1970-01-01T00:00:00.000Z');
            const cloudRolesByName = {};
            for (const row of cloudRoles) {
                const name = String(row.name || '');
                const id = String(row.id || '');
                if (name && id)
                    cloudRolesByName[name] = id;
            }
            (0, roleReconcile_1.reconcileLocalDefaultRoles)((0, database_1.getDb)(), cloudRolesByName);
        }
        catch (err) {
            console.error('[SyncService] Role reconciliation failed:', err);
        }
    }
    // Issue 35: reconcileDefaultRolesFromCloud() above only fixes a role ID
    // that doesn't match between local's placeholder and cloud's real ID for
    // the 5 default role names — it can't catch a user whose role_id points
    // to a role that legitimately exists locally, just the *wrong* one (which
    // is what actually happened here: local drifted to Cashier while cloud
    // correctly held Company Admin, and ordinary incremental pulls never
    // re-fetch a user row whose cloud `updated_at` hasn't changed since the
    // last successful pull checkpoint — so a drift predating that checkpoint
    // never gets noticed). This does a full (since-epoch) fetch of every
    // cloud user, same technique as the roles fetch above, and self-heals any
    // local user whose role_id disagrees with cloud's — but only when cloud's
    // value resolves to a role that actually exists locally (never point a
    // user at a nonexistent role). Cloud has proven to be the reliable side
    // here (both the push-side resolveRoleId hardening and this incident's
    // own data confirm cloud stayed correct throughout), so it wins on a
    // confirmed disagreement — this is a targeted correction of a known-bad
    // value, not a guess.
    async reconcileUserRolesFromCloud(cloud) {
        try {
            const cloudUsers = await cloud.changes('users', '1970-01-01T00:00:00.000Z');
            const db = (0, database_1.getDb)();
            for (const cu of cloudUsers) {
                const id = String(cu.id || '');
                const cloudRoleId = String(cu.role_id || '');
                if (!id || !cloudRoleId)
                    continue;
                const hasPendingLocalEdit = db.prepare(`SELECT 1 FROM sync_queue
          WHERE table_name='users' AND record_id=? AND status IN ('pending','processing','failed') LIMIT 1`)
                    .get(id);
                // The normal incremental cursor cannot recover a cloud user row that
                // was missed or corrupted before the cursor advanced. A startup epoch
                // read is already being performed here, so use it to refresh the
                // local login directory as long as there is no unsent local edit to
                // protect. Parent rows are pulled before users during normal sync; if
                // one is still absent, defer this row to that normal repair path.
                if (!hasPendingLocalEdit) {
                    try {
                        this.insertFiltered(db, 'users', cu);
                    }
                    catch (error) {
                        console.warn(`[SyncService] Startup user repair deferred for ${String(cu.email || id)}:`, error);
                    }
                }
                const localUser = db.prepare(`SELECT role_id, email FROM users WHERE id = ?`).get(id);
                if (!localUser?.role_id || localUser.role_id === cloudRoleId)
                    continue;
                const cloudRoleExistsLocally = db.prepare(`SELECT id FROM roles WHERE id = ? LIMIT 1`).get(cloudRoleId);
                if (!cloudRoleExistsLocally)
                    continue;
                console.warn(`[SyncService] Startup role consistency check: local role_id for user ` +
                    `${localUser.email || id} disagrees with cloud (local=${localUser.role_id}, ` +
                    `cloud=${cloudRoleId}) — see Issue 35. Correcting local to match cloud.`);
                db.prepare(`UPDATE users SET role_id = ?, updated_at = datetime('now') WHERE id = ?`).run(cloudRoleId, id);
            }
        }
        catch (err) {
            console.error('[SyncService] User role consistency check failed:', err);
        }
    }
    // Server-side kill-switch for an active emergency support session (Issue
    // 33) — independent of the device's own local clock, which the whoami
    // handler's expiry check alone cannot defend against (a tampered system
    // clock could otherwise keep a support session "valid" indefinitely).
    // A no-op whenever no support session is active locally.
    async reconcileSupportSession(cloud) {
        const supportSession = store.get('support_session');
        if (!supportSession)
            return;
        try {
            const status = await cloud.getSupportSessionStatus(supportSession.id);
            if (!status.active) {
                store.delete('support_session');
                store.delete('auth_token');
                store.delete('auth_user');
            }
        }
        catch (err) {
            console.error('[SyncService] Support session status check failed:', err);
        }
    }
    async uploadOfflineImage(cloud, localUrl) {
        try {
            const fileName = localUrl.replace('app-img://', '');
            const filePath = (0, companyWorkspace_1.getWorkspaceDataPath)('uploads', fileName);
            if (!fs_1.default.existsSync(filePath)) {
                console.warn(`[SyncService] Offline image file not found: ${filePath}`);
                return null;
            }
            const extension = path_1.default.extname(filePath).toLowerCase();
            const contentTypes = {
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.png': 'image/png',
                '.gif': 'image/gif',
                '.webp': 'image/webp',
            };
            const contentType = contentTypes[extension];
            if (!contentType)
                return null;
            return await cloud.uploadImage(filePath, fileName, contentType);
        }
        catch (err) {
            console.error('[SyncService] Image upload failed:', err);
            return null;
        }
    }
    async syncItem(cloud, item, db) {
        try {
            const payload = JSON.parse(item.payload);
            if (item.table_name === 'products'
                && typeof payload.image_url === 'string'
                && payload.image_url.startsWith('app-img://')) {
                const publicUrl = await this.uploadOfflineImage(cloud, payload.image_url);
                if (publicUrl) {
                    payload.image_url = publicUrl;
                    db.prepare("UPDATE products SET image_url = ?, updated_at = datetime('now') WHERE id = ?")
                        .run(publicUrl, item.record_id);
                }
                else if (item.attempts < MAX_ATTEMPTS - 1) {
                    // Don't push a locally-only-resolvable app-img:// URL into the cloud
                    // and mark it synced — retry like any other transient failure instead.
                    throw new Error('Image upload failed; retrying before pushing product record');
                }
                else {
                    // Out of retries for the image specifically — this must NOT keep
                    // blocking the rest of the row (name/price/stock) from ever
                    // reaching other devices. Push it as-is: image_url stays
                    // app-img://... (won't render elsewhere until cloud storage is
                    // fixed and the image is re-uploaded), but everything else syncs.
                    console.warn(`[SyncService] Giving up on cloud image upload for product ${item.record_id} after ${item.attempts + 1} attempts — syncing the rest of the row with the local-only image reference.`);
                }
            }
            // Builds before queue payload coalescing was fixed could retain an INSERT
            // operation but replace its complete payload with a later partial UPDATE
            // (for example an edit request changing only to status='consumed').
            // Rehydrate every pending INSERT from the authoritative local row so
            // required fields such as edit_requests.reason are restored on upgrade.
            if (item.operation === 'INSERT' && /^[a-z][a-z0-9_]*$/.test(item.table_name)) {
                const full = db.prepare(`SELECT * FROM ${this.quoteLocalIdentifier(item.table_name)} WHERE id=? LIMIT 1`)
                    .get(item.record_id);
                if (full)
                    Object.assign(payload, full);
            }
            const effectiveOp = (item.table_name === 'stocks' && item.operation === 'UPDATE') ? 'INSERT' : item.operation;
            try {
                await this.pushWithParentRepair(cloud, db, {
                    table: item.table_name, operation: effectiveOp,
                    recordId: item.record_id, record: normalizeForCloud(payload), eventId: item.id,
                });
            }
            catch (error) {
                // Recover UPDATE-only events left by older queue coalescing code.
                if (effectiveOp !== 'UPDATE' || !(error instanceof Error) || !error.message.includes('Sync target is missing')
                    || !/^[a-z][a-z0-9_]*$/.test(item.table_name))
                    throw error;
                const full = db.prepare(`SELECT * FROM ${item.table_name} WHERE id=?`).get(item.record_id);
                if (!full)
                    throw error;
                await this.pushWithParentRepair(cloud, db, { table: item.table_name, operation: 'INSERT', recordId: item.record_id, eventId: item.id,
                    record: normalizeForCloud({ ...full, ...payload }) });
            }
            if (item.table_name === 'stocks' && item.operation !== 'DELETE') {
                const baseline = { quantity: Number(payload.quantity), damaged_qty: Number(payload.damaged_qty ?? 0) };
                db.prepare('INSERT OR REPLACE INTO sync_stock_baselines (record_id,quantity,damaged_qty) VALUES (?,?,?)')
                    .run(item.record_id, baseline.quantity, baseline.damaged_qty);
                const newer = db.prepare("SELECT id,payload FROM sync_queue WHERE table_name='stocks' AND record_id=? AND status='pending'")
                    .all(item.record_id);
                for (const event of newer)
                    db.prepare('UPDATE sync_queue SET payload=? WHERE id=?')
                        .run(JSON.stringify({ ...JSON.parse(event.payload), _base_stock: baseline }), event.id);
            }
            db.prepare(`UPDATE sync_queue SET status='synced', failure_cycles=0, next_retry_at=NULL, synced_at=datetime('now') WHERE id=?`)
                .run(item.id);
        }
        catch (err) {
            if (err instanceof cloudApi_1.CloudRateLimitError) {
                db.prepare(`UPDATE sync_queue SET status='pending', attempts=?, last_error=? WHERE id=?`)
                    .run(item.attempts, err.message, item.id);
                throw err;
            }
            const message = err instanceof Error ? err.message : String(err);
            const attempts = item.attempts + 1;
            const status = attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
            if (status === 'failed') {
                const settings = store.get('app_settings');
                const baseMinutes = Math.max(1, Number(settings?.failed_sync_retry_minutes || DEFAULT_FAILED_RETRY_MINUTES));
                const failureCycles = Number(item.failure_cycles || 0) + 1;
                const retryMinutes = Math.min(360, baseMinutes * (2 ** Math.min(failureCycles - 1, 8)));
                db.prepare(`UPDATE sync_queue SET status='failed', attempts=?, failure_cycles=?,
          next_retry_at=datetime('now', ?), last_error=? WHERE id=?`)
                    .run(attempts, failureCycles, `+${retryMinutes} minutes`, message, item.id);
            }
            else {
                db.prepare(`UPDATE sync_queue SET status='pending', attempts=?, next_retry_at=NULL, last_error=? WHERE id=?`)
                    .run(attempts, message, item.id);
            }
        }
    }
    async pushWithParentRepair(cloud, db, request, ancestors = new Set()) {
        try {
            await cloud.push(request);
            return;
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const missingColumn = message.match(/FOREIGN KEY \(`([^`]+)`\)/i)?.[1];
            if (!missingColumn || !/^[a-z][a-z0-9_]*$/.test(request.table))
                throw error;
            const foreignKey = db.prepare(`PRAGMA foreign_key_list(${this.quoteLocalIdentifier(request.table)})`).all().find(candidate => candidate.from === missingColumn && candidate.to === 'id');
            if (!foreignKey || !/^[a-z][a-z0-9_]*$/.test(foreignKey.table))
                throw error;
            // UPDATE queue rows are intentionally partial. If the server detects a
            // missing parent on an existing cloud row, recover the relationship from
            // the complete local child instead of giving up because the edited field
            // itself was not part of this payload.
            const completeChild = request.record[missingColumn] === undefined
                ? db.prepare(`SELECT * FROM ${this.quoteLocalIdentifier(request.table)} WHERE id=? LIMIT 1`)
                    .get(request.recordId)
                : undefined;
            const parentIdValue = request.record[missingColumn] ?? completeChild?.[missingColumn];
            if (parentIdValue === null || parentIdValue === undefined || parentIdValue === '')
                throw error;
            const parentId = String(parentIdValue);
            const parentKey = `${foreignKey.table}:${parentId}`;
            if (ancestors.has(parentKey))
                throw error;
            const parent = db.prepare(`SELECT * FROM ${this.quoteLocalIdentifier(foreignKey.table)} WHERE id=? LIMIT 1`)
                .get(parentId);
            if (!parent)
                throw error;
            const nextAncestors = new Set(ancestors);
            nextAncestors.add(parentKey);
            const repairEventId = `parent-repair:${(0, crypto_1.createHash)('sha256')
                .update(`${request.eventId}:${parentKey}`)
                .digest('hex')}`;
            await this.pushWithParentRepair(cloud, db, {
                table: foreignKey.table,
                operation: 'INSERT',
                recordId: parentId,
                record: normalizeForCloud(parent),
                eventId: repairEventId,
            }, nextAncestors);
            // The failed child transaction has no receipt, so the original event
            // id remains safe to retry after its exact missing parent is restored.
            await cloud.push(request);
        }
    }
    async pullChanges(cloud) {
        let failure;
        try {
            await this.pullTables(cloud, ['branches', 'warehouses', 'roles', 'users', 'categories', 'suppliers', 'products', ...((0, database_1.getDb)().prepare("SELECT 1 FROM sqlite_master WHERE name='product_batch_identities'").get() ? ['product_batch_identities'] : []), 'stocks', 'customers', 'agents', 'positions', 'regions', 'zones', 'invoices', 'invoice_items', 'payments', 'installment_plans', 'installments', 'installment_payments', 'returns', 'return_items', 'chit_scheme_templates', 'chit_schemes', 'chit_members', 'chit_draws', 'chit_contributions', 'chit_scheme_branches', 'withdrawal_requests', 'stock_transfers', 'stock_movements', 'deliveries', 'purchase_orders', 'purchase_items', 'installment_schedule', 'installment_reminders', 'customer_orders', 'customer_order_items', 'branch_transfers', 'branch_transfer_items', 'branch_transfer_mismatches', 'branch_transfer_logs', 'branch_transfer_prints', 'coupons', 'coupon_redemptions', 'expense_categories', 'expenses', 'capital_transactions', 'cash_sessions', 'loyalty_config', 'loyalty_transactions', 'product_uom', ...((0, database_1.getDb)().prepare("SELECT 1 FROM sqlite_master WHERE name='product_barcodes'").get() ? ['product_barcodes'] : []), 'product_batches', 'purchase_returns', 'purchase_return_items', 'sale_batch_allocations', 'return_batch_allocations', 'product_attributes', 'product_attribute_values', 'product_variants', 'product_variant_stocks', 'audit_logs', 'edit_requests', 'credit_ledger', 'stock_count_sessions', 'stock_count_items', 'discounts', 'agent_remittances', 'smartbuy_wallet', 'smartbuy_wallet_transactions', 'smartbuy_transfer_history', 'commission_rules', 'commission_ledger', 'commission_payouts', 'commission_approval_logs', 'commission_statement_history', 'commission_rule_history', 'chit_payment_reminders', 'held_carts', 'data_clear_events', 'app_password_reset_requests', 'app_banners', 'app_settings', 'product_reviews']);
        }
        catch (error) {
            failure = error;
        }
        try {
            await this.pullTables(cloud, ['supplier_payments']);
        }
        catch (error) {
            failure = failure || error;
        }
        if (store.get('app_settings')?.keywords_enabled === true && (0, database_1.getDb)().prepare("SELECT 1 FROM sqlite_master WHERE name='product_search_keywords' AND type='table'").get()) {
            try {
                await this.pullTables(cloud, ['product_search_keywords']);
            }
            catch (error) {
                failure = failure || error;
            }
        }
        try {
            await this.pullDeletions(cloud, (0, database_1.getDb)());
        }
        catch (error) {
            failure = failure || error;
        }
        if (failure)
            throw failure;
    }
    async pullTables(cloud, tables) {
        const db = (0, database_1.getDb)();
        // Derive parent-first order from the actual migrated SQLite schema.
        const remainingTables = new Set(tables);
        const orderedTables = [];
        while (remainingTables.size) {
            const ready = [...remainingTables].filter(table => db.prepare(`PRAGMA foreign_key_list(${table})`).all()
                .every(fk => fk.table === table || !remainingTables.has(fk.table)));
            if (!ready.length) {
                orderedTables.push(...remainingTables);
                break;
            }
            for (const table of ready) {
                orderedTables.push(table);
                remainingTables.delete(table);
            }
        }
        // v2 intentionally starts at epoch: the old global cursor skipped failed rows.
        const cursors = (store.get('sync_table_cursors_v2') || {});
        const errors = { ...(store.get('sync_pull_errors') || {}) };
        const failures = [];
        // One exact lookup per missing parent during this pull. This keeps repair
        // bounded even when many child rows reference the same missing record.
        const parentRepairCache = new Map();
        let batch;
        try {
            batch = await cloud.batchChanges(orderedTables.map(table => ({
                table, since: cursors[table] || '1970-01-01T00:00:00.000Z',
            })));
        }
        catch {
            // Rolling-deploy compatibility: an updated desktop may briefly reach an
            // older backend. Fall back to the existing per-table endpoint.
        }
        for (const table of orderedTables) {
            const since = cursors[table] || '1970-01-01T00:00:00.000Z';
            try {
                const batched = batch?.[table];
                if (batched?.error)
                    throw new Error(batched.error);
                let freshRows = batched?.data ?? await cloud.changes(table, since);
                // Preserve the existing complete pagination path for unusually large
                // tables instead of accepting a truncated batch page.
                if (batched?.truncated)
                    freshRows = await cloud.changes(table, since);
                if (table === 'data_clear_events' && freshRows.length) {
                    freshRows = [freshRows.reduce((latest, row) => String(row.cleared_at) > String(latest.cleared_at) ? row : latest)];
                }
                // Retrying quarantined rows is independent from the table cursor. The
                // payload is durable, so a malformed/orphaned row can be left behind
                // while all newer, valid rows continue to arrive on this device.
                const quarantined = db.prepare(`SELECT record_id, payload FROM sync_pull_quarantine
          WHERE table_name=? AND operation='UPSERT' AND status='pending'
            AND datetime(next_attempt_at) <= datetime('now')
          ORDER BY first_seen_at ASC LIMIT 200`).all(table)
                    .flatMap(item => {
                    try {
                        return [{ key: item.record_id, row: JSON.parse(item.payload) }];
                    }
                    catch {
                        db.prepare(`UPDATE sync_pull_quarantine SET attempts=attempts+1,
                last_error='Stored quarantine payload is invalid JSON', last_attempt_at=datetime('now'),
                next_attempt_at=datetime('now','+1 hour')
                WHERE table_name=? AND record_id=? AND operation='UPSERT'`).run(table, item.record_id);
                        return [];
                    }
                });
                const work = new Map();
                for (const item of quarantined)
                    work.set(item.key, item.row);
                for (const row of freshRows)
                    work.set(String(row.id || this.pullRowIdentity(row)), row);
                const rows = [...work.values()];
                const stockBalances = new Map();
                const stockConflicts = new Set();
                if (table === 'stocks')
                    for (const row of rows) {
                        const key = JSON.stringify([row.product_id, row.branch_id, row.warehouse_id ?? null]);
                        const balance = JSON.stringify([Number(row.quantity), Number(row.damaged_qty ?? 0)]);
                        if (stockBalances.has(key) && stockBalances.get(key) !== balance)
                            stockConflicts.add(key);
                        stockBalances.set(key, balance);
                    }
                const pending = new Set(db.prepare(`SELECT record_id FROM sync_queue
          WHERE table_name=? AND status IN ('pending','processing','failed')`).all(table).map(r => r.record_id));
                const lastRowErrors = new Map();
                // Retry once after inserting the other parents in a self-referencing table.
                let remaining = rows;
                for (let pass = 0; pass < 2; pass++) {
                    const retry = [];
                    let applied = 0;
                    for (const row of remaining) {
                        // Row applies are synchronous SQLite writes on the main process;
                        // hand control back regularly so the window keeps painting.
                        if (++applied % 20 === 0)
                            await new Promise(resolve => setImmediate(resolve));
                        const recordId = String(row.id || this.pullRowIdentity(row));
                        if (pending.has(recordId)) {
                            // The unsent local edit is authoritative. Skipping the older
                            // cloud copy is safe; its successful push will create a newer
                            // cloud change that a later pull will receive.
                            this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                            continue;
                        }
                        try {
                            if (table === 'stocks') {
                                const key = JSON.stringify([row.product_id, row.branch_id, row.warehouse_id ?? null]);
                                if (stockConflicts.has(key))
                                    throw new Error('Conflicting duplicate stock balances need reconciliation');
                                const local = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS ?')
                                    .get(row.product_id, row.branch_id, row.warehouse_id ?? null);
                                if (local && pending.has(local.id)) {
                                    this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                                    continue;
                                }
                            }
                            if (!Number.isFinite(Date.parse(String(row.updated_at)))) {
                                throw new Error('Cloud row is missing a valid updated_at');
                            }
                            if (table === 'data_clear_events') {
                                if (String(row.id) !== store.get('last_acknowledged_clear_event_id')) {
                                    const eventId = String(row.id);
                                    store.set('pending_clear_event_id', eventId);
                                    notifyDataClearEvent(eventId);
                                }
                            }
                            if (table === 'products' && [0, false, '0'].includes(row.is_active)) {
                                const product = db.prepare('SELECT name, sku, is_active FROM products WHERE id=?').get(row.id);
                                if (product?.is_active === 1) {
                                    db.prepare(`INSERT INTO pending_sync_deletions
                    (id,table_name,record_id,action,record_name,record_sku,deleted_at,status)
                    VALUES (?,'products',?,'deactivate',?,?,?,'pending')
                    ON CONFLICT(id) DO UPDATE SET deleted_at=excluded.deleted_at`).run(`deact_${row.id}`, String(row.id), product.name, product.sku, String(row.updated_at));
                                    this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                                    continue;
                                }
                            }
                            // The cloud has no customers.outstanding_due, so the POS balance never syncs. A cash payment created
                            // in the cloud by the mobile app (COD collected by the delivery agent) is new to this device:
                            // apply it to the local balance once, the way a counter payment would have.
                            const isNewAppCodPayment = table === 'payments' && /^COD /.test(String(row.reference ?? ''))
                                && !db.prepare('SELECT 1 FROM payments WHERE id=?').get(row.id);
                            this.insertFiltered(db, table, row);
                            if (isNewAppCodPayment) {
                                const inv = db.prepare('SELECT customer_id FROM invoices WHERE id=?').get(row.invoice_id);
                                if (inv?.customer_id && Number(row.amount) > 0) {
                                    db.prepare(`UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?`)
                                        .run(Number(row.amount), inv.customer_id);
                                }
                            }
                            if (table === 'stocks') {
                                const local = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS ?')
                                    .get(row.product_id, row.branch_id, row.warehouse_id ?? null);
                                db.prepare('INSERT OR REPLACE INTO sync_stock_baselines (record_id,quantity,damaged_qty) VALUES (?,?,?)')
                                    .run(local.id, Number(row.quantity), Number(row.damaged_qty ?? 0));
                            }
                            this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                        }
                        catch (error) {
                            // A parent can be absent locally even though its cloud row is
                            // older than this device's table cursor (for example after a
                            // partial local cleanup). Fetch only that exact parent and
                            // retry the child instead of rewinding a whole table to epoch.
                            if (/foreign key|has not arrived|missing cloud/i.test(error instanceof Error ? error.message : String(error))) {
                                try {
                                    const repaired = await this.repairMissingParents(cloud, db, table, row, parentRepairCache);
                                    if (repaired) {
                                        this.insertFiltered(db, table, row);
                                        if (table === 'stocks')
                                            this.recordStockBaseline(db, row);
                                        this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                                        continue;
                                    }
                                    // The cloud itself has no such parent (it was deleted there and the cloud has no FK to cascade).
                                    // For an optional ON DELETE SET NULL reference, keep the row and clear the dangling reference,
                                    // exactly what the local cascade would have done, instead of isolating the row forever.
                                    if (await this.clearOrphanedOptionalReferences(cloud, db, table, row)) {
                                        this.insertFiltered(db, table, row);
                                        this.resolvePullQuarantine(db, table, recordId, 'UPSERT');
                                        continue;
                                    }
                                }
                                catch {
                                    // An older backend may not support exact parent lookup yet.
                                    // Preserve the original row error and normal retry behavior
                                    // until the rolling deployment completes.
                                }
                            }
                            retry.push(row);
                            lastRowErrors.set(recordId, error instanceof Error ? error.message : String(error));
                        }
                    }
                    remaining = retry;
                    if (!retry.length)
                        break;
                }
                for (const row of remaining) {
                    const recordId = String(row.id || this.pullRowIdentity(row));
                    this.quarantinePullRow(db, table, recordId, 'UPSERT', row, lastRowErrors.get(recordId) || 'Record could not be applied locally');
                }
                if (remaining.length) {
                    console.warn(`[SyncService] Isolated ${remaining.length} ${table} row(s); continuing the sync cycle`);
                }
                let latest = Date.parse(since);
                for (const row of freshRows) {
                    const timestamp = Date.parse(String(row.updated_at));
                    if (Number.isFinite(timestamp))
                        latest = Math.max(latest, timestamp);
                }
                // A quarantined payload is already durable, so the cursor is free to
                // advance. The server checkpoint is preferred because it also covers
                // malformed rows whose updated_at cannot be parsed.
                if (batched?.checkpoint)
                    cursors[table] = new Date(batched.checkpoint).toISOString();
                else if (freshRows.length && latest > Date.parse(since)) {
                    cursors[table] = new Date(latest).toISOString();
                }
                store.set('sync_table_cursors_v2', cursors);
                delete errors[table];
            }
            catch (error) {
                errors[table] = error instanceof Error ? error.message : String(error);
                failures.push(table);
                if (error instanceof cloudApi_1.CloudRateLimitError || error instanceof cloudApi_1.DeviceRevokedError) {
                    store.set('sync_pull_errors', errors);
                    throw error;
                }
            }
            store.set('sync_pull_errors', errors);
        }
        if (failures.length)
            throw new Error(`Cloud sync incomplete: ${failures.join(', ')}`);
    }
    pullRowIdentity(row) {
        return `payload-${(0, crypto_1.createHash)('sha256').update(JSON.stringify(row)).digest('hex')}`;
    }
    quarantinePullRow(db, table, recordId, operation, payload, error) {
        const id = `${operation}:${table}:${recordId}`;
        const previous = db.prepare('SELECT attempts, source_updated_at FROM sync_pull_quarantine WHERE id=?')
            .get(id);
        const sourceUpdatedAt = String(payload.updated_at || payload.deleted_at || '');
        const attempts = previous && previous.source_updated_at === sourceUpdatedAt ? previous.attempts + 1 : 1;
        const retrySeconds = Math.min(3600, 15 * (2 ** Math.min(attempts - 1, 8)));
        db.prepare(`INSERT INTO sync_pull_quarantine
      (id,table_name,record_id,operation,payload,source_updated_at,attempts,last_error,status,first_seen_at,last_attempt_at,next_attempt_at,resolved_at)
      VALUES (?,?,?,?,?,?,?,?,'pending',datetime('now'),datetime('now'),datetime('now',?),NULL)
      ON CONFLICT(id) DO UPDATE SET
        payload=excluded.payload,
        source_updated_at=excluded.source_updated_at,
        attempts=excluded.attempts,
        last_error=excluded.last_error,
        status='pending',
        last_attempt_at=datetime('now'),
        next_attempt_at=excluded.next_attempt_at,
        resolved_at=NULL`).run(id, table, recordId, operation, JSON.stringify(payload), sourceUpdatedAt, attempts, error.slice(0, 2000), `+${retrySeconds} seconds`);
    }
    resolvePullQuarantine(db, table, recordId, operation) {
        db.prepare(`UPDATE sync_pull_quarantine
      SET status='resolved', resolved_at=datetime('now'), last_attempt_at=datetime('now')
      WHERE id=? AND status='pending'`).run(`${operation}:${table}:${recordId}`);
    }
    // Applies deletion tombstones (see backend/app/api/sync/deletions/route.ts)
    // — the changes-based pull above can only ever see rows that still exist,
    // so a hard-deleted row (e.g. a deleted branch) simply isn't in a
    // `WHERE updated_at > since` result set anymore and would otherwise linger
    // forever on any device that already had it. Tracks its OWN cursor
    // (`last_deletion_pull_timestamp`), separate from `last_pull_timestamp`.
    //
    // Issue 36: this used to `break` the whole loop on the first row that
    // failed to delete (e.g. FOREIGN KEY constraint failed — this app runs
    // SQLite with foreign_keys=ON, so a branch that still has a local `stocks`
    // row, a chit redemption, a discount, etc. referencing a product being
    // deleted will hit exactly this). That `break` meant ONE conflicted row
    // permanently froze `last_deletion_pull_timestamp`, and since the cursor
    // never advanced, every future cycle re-fetched the exact same batch and
    // hit the exact same conflict again — forever, blocking every OTHER
    // table's deletions too, surviving even an app restart. Reproduced
    // live against real production tombstone data during Issue 36's
    // investigation: a single conflicting row blocked all 447 pending
    // deletions in the same batch, indefinitely.
    //
    // Each tombstone is attempted independently. A blocked deletion is saved
    // in sync_pull_quarantine, the cloud cursor still advances, and exponential
    // background retry resolves it after the local references are removed.
    async pullDeletions(cloud, db) {
        const lastPull = store.get('last_deletion_pull_timestamp') || '1970-01-01T00:00:00.000Z';
        let freshDeletions = [];
        try {
            freshDeletions = await cloud.deletions(lastPull);
        }
        catch (err) {
            if (err instanceof cloudApi_1.CloudRateLimitError)
                throw err;
            throw err;
        }
        const quarantined = db.prepare(`SELECT table_name, record_id, payload FROM sync_pull_quarantine
      WHERE operation='DELETE' AND status='pending'
        AND datetime(next_attempt_at) <= datetime('now')
      ORDER BY first_seen_at ASC LIMIT 200`).all()
            .flatMap(item => {
            try {
                return [JSON.parse(item.payload)];
            }
            catch {
                db.prepare(`UPDATE sync_pull_quarantine SET attempts=attempts+1,
            last_error='Stored quarantine payload is invalid JSON', last_attempt_at=datetime('now'),
            next_attempt_at=datetime('now','+1 hour')
            WHERE table_name=? AND record_id=? AND operation='DELETE'`).run(item.table_name, item.record_id);
                return [];
            }
        });
        const work = new Map();
        for (const deletion of quarantined)
            work.set(`${deletion.table_name}:${deletion.record_id}`, deletion);
        for (const deletion of freshDeletions)
            work.set(`${deletion.table_name}:${deletion.record_id}`, deletion);
        const deletions = [...work.values()];
        if (deletions.length === 0)
            return;
        // Defense in depth: table_name in this response can only ever be one of
        // ALLOWED_TABLES (assertTable() gates every write to sync_deletions on
        // the server), but this is a raw-identifier DELETE, so re-validate the
        // shape locally before ever interpolating it into SQL.
        const SAFE_TABLE_NAME = /^[a-z][a-z0-9_]*$/;
        for (const d of deletions) {
            if (!SAFE_TABLE_NAME.test(d.table_name) || !d.record_id) {
                this.quarantinePullRow(db, d.table_name || 'invalid_table', d.record_id || this.pullRowIdentity(d), 'DELETE', d, 'Malformed cloud deletion entry');
                continue;
            }
            try {
                if (d.table_name === 'products') {
                    // Requirement 5, 7: DO NOT silently delete local products!
                    const existingProduct = db.prepare(`SELECT id, name, sku FROM products WHERE id = ?`).get(d.record_id);
                    if (existingProduct) {
                        const pendingId = `del_${d.record_id}`;
                        db.prepare(`
              INSERT INTO pending_sync_deletions
                (id, table_name, record_id, action, record_name, record_sku, detected_at, deleted_at, status)
              VALUES
                (?, 'products', ?, 'delete', ?, ?, datetime('now'), ?, 'pending')
              ON CONFLICT(id) DO UPDATE SET
                status=CASE WHEN excluded.deleted_at > pending_sync_deletions.deleted_at THEN 'pending' ELSE pending_sync_deletions.status END,
                deleted_at=MAX(pending_sync_deletions.deleted_at,excluded.deleted_at)
            `).run(pendingId, d.record_id, existingProduct.name, existingProduct.sku, d.deleted_at);
                        notifyPendingDeletions({
                            id: pendingId,
                            tableName: 'products',
                            recordId: d.record_id,
                            action: 'delete',
                            productName: existingProduct.name,
                            productSku: existingProduct.sku,
                        });
                        // Do not silently delete local product! Stage it into pending deletions.
                        this.resolvePullQuarantine(db, d.table_name, d.record_id, 'UPSERT');
                        this.resolvePullQuarantine(db, d.table_name, d.record_id, 'DELETE');
                        continue;
                    }
                }
                db.prepare(`DELETE FROM ${d.table_name} WHERE id = ?`).run(d.record_id);
                // A cloud tombstone is authoritative for a row that this device may
                // previously have isolated as a failed incoming UPSERT. Resolve both
                // directions so the stale payload is not retried forever.
                this.resolvePullQuarantine(db, d.table_name, d.record_id, 'UPSERT');
                this.resolvePullQuarantine(db, d.table_name, d.record_id, 'DELETE');
            }
            catch (err) {
                console.warn(`[SyncService] Isolated blocked deletion ${d.table_name}(${d.record_id}); background repair will retry it:`, err);
                const message = err instanceof Error ? err.message : String(err);
                this.quarantinePullRow(db, d.table_name, d.record_id, 'DELETE', d, message);
            }
        }
        let latest = Date.parse(lastPull);
        for (const deletion of freshDeletions) {
            const timestamp = Date.parse(deletion.deleted_at);
            if (Number.isFinite(timestamp))
                latest = Math.max(latest, timestamp);
        }
        if (latest > Date.parse(lastPull)) {
            store.set('last_deletion_pull_timestamp', new Date(latest).toISOString());
        }
    }
    // Company branding: retry a pending local push first, otherwise pull the
    async pullLatestBranding() {
        const cloud = this.getCloudApi();
        if (cloud) {
            await this.syncBranding(cloud);
        }
    }
    // Fetch company-wide branding and apply it to this device's app_settings.
    async syncBranding(cloud) {
        try {
            if (store.get('branding_push_pending')) {
                const pushed = await (0, settings_1.pushBrandingToCloud)();
                if (!pushed)
                    return; // keep local edit; don't let a pull overwrite it
            }
            const { branding } = await cloud.getBranding();
            if (!branding)
                return;
            const incoming = JSON.stringify(branding);
            const settings = store.get('app_settings') || {};
            const needsSmtpSync = branding.smtp && typeof branding.smtp === 'object' && Boolean(branding.smtp.host) && !settings.smtp_host;
            // The marker can survive a partial or old-version settings cache. Check
            // the actual fields too, so a device repairs missing contact details.
            const needsBrandingSync = (0, companyBranding_1.hasCloudBrandingDifferences)(settings, branding);
            if (!needsSmtpSync && !needsBrandingSync && incoming === String(store.get('company_branding_synced') || ''))
                return;
            let changed = false;
            for (const key of companyBranding_1.CLOUD_BRANDING_KEYS) {
                if (!(key in branding))
                    continue;
                const value = branding[key];
                if (value === null || value === undefined)
                    continue; // never set at company level
                const next = String(value);
                if (String(settings[key] ?? '') !== next) {
                    settings[key] = next;
                    changed = true;
                }
            }
            if (branding.smtp && typeof branding.smtp === 'object') {
                const smtp = branding.smtp;
                if (smtp.host) {
                    if (settings.email_enabled !== true) {
                        settings.email_enabled = true;
                        changed = true;
                    }
                    if (settings.smtp_host !== String(smtp.host)) {
                        settings.smtp_host = String(smtp.host);
                        changed = true;
                    }
                    if (smtp.port && settings.smtp_port !== Number(smtp.port)) {
                        settings.smtp_port = Number(smtp.port);
                        changed = true;
                    }
                    const enc = Number(smtp.port) === 465 || Boolean(smtp.secure) ? 'SSL' : 'TLS';
                    if (settings.smtp_encryption !== enc) {
                        settings.smtp_encryption = enc;
                        changed = true;
                    }
                    if (smtp.user && settings.smtp_username !== String(smtp.user)) {
                        settings.smtp_username = String(smtp.user);
                        changed = true;
                    }
                    if (smtp.pass && smtp.pass !== '********' && settings.smtp_password !== String(smtp.pass)) {
                        settings.smtp_password = String(smtp.pass);
                        changed = true;
                    }
                    if (smtp.from_name && settings.smtp_from_name !== String(smtp.from_name)) {
                        settings.smtp_from_name = String(smtp.from_name);
                        changed = true;
                    }
                    if (smtp.from_email && settings.smtp_from_email !== String(smtp.from_email)) {
                        settings.smtp_from_email = String(smtp.from_email);
                        changed = true;
                    }
                }
            }
            if (changed)
                store.set('app_settings', settings);
            store.set('company_branding_synced', incoming);
        }
        catch (err) {
            if (err instanceof cloudApi_1.CloudRateLimitError)
                throw err;
            console.error('[SyncService] Branding sync failed:', err);
        }
    }
    getColumns(db, table) {
        if (this.colCache.has(table))
            return this.colCache.get(table);
        const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
        this.colCache.set(table, cols);
        return cols;
    }
    /** Columns that are NOT NULL with a DEFAULT locally: a NULL from the cloud must fall back to that default, not reject the row. */
    getDefaultedNotNullColumns(db, table) {
        let set = this.notNullDefaultCache.get(table);
        if (!set) {
            set = new Set(db.prepare(`PRAGMA table_info(${table})`).all()
                .filter(c => c.notnull === 1 && c.dflt_value !== null).map(c => c.name));
            this.notNullDefaultCache.set(table, set);
        }
        return set;
    }
    quoteLocalIdentifier(value) {
        return `"${value.replace(/"/g, '""')}"`;
    }
    recordStockBaseline(db, row) {
        const local = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS ?')
            .get(row.product_id, row.branch_id, row.warehouse_id ?? null);
        if (!local)
            return;
        db.prepare('INSERT OR REPLACE INTO sync_stock_baselines (record_id,quantity,damaged_qty) VALUES (?,?,?)')
            .run(local.id, Number(row.quantity), Number(row.damaged_qty ?? 0));
    }
    /** Clears optional (ON DELETE SET NULL) references whose parent does not exist locally AND is confirmed absent in the cloud. Mutates `row`; returns true if anything was cleared. */
    async clearOrphanedOptionalReferences(cloud, db, table, row) {
        if (typeof cloud.related !== 'function')
            return false;
        const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${this.quoteLocalIdentifier(table)})`).all();
        let cleared = false;
        for (const foreignKey of foreignKeys) {
            if (foreignKey.to !== 'id' || String(foreignKey.on_delete).toUpperCase() !== 'SET NULL')
                continue;
            const value = row[foreignKey.from];
            if (value === null || value === undefined || value === '')
                continue;
            const parentId = String(value);
            const parentTableSql = this.quoteLocalIdentifier(foreignKey.table);
            if (db.prepare(`SELECT 1 FROM ${parentTableSql} WHERE id=? LIMIT 1`).get(parentId))
                continue;
            // A thrown lookup (old backend, network) propagates and leaves the row isolated for the normal retry.
            const parentRows = await cloud.related(foreignKey.table, 'id', [parentId]);
            if (parentRows.some(candidate => String(candidate.id) === parentId))
                continue;
            row[foreignKey.from] = null;
            cleared = true;
        }
        return cleared;
    }
    async repairMissingParents(cloud, db, table, row, cache, ancestors = new Set()) {
        if (typeof cloud.related !== 'function')
            return false;
        const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${this.quoteLocalIdentifier(table)})`).all();
        let repairedAny = false;
        for (const foreignKey of foreignKeys) {
            // Exact repair is intentionally limited to the standard id references.
            // Composite/business-key relationships continue through normal pulls.
            if (foreignKey.to !== 'id')
                continue;
            const value = row[foreignKey.from];
            if (value === null || value === undefined || value === '')
                continue;
            const parentId = String(value);
            const parentTable = foreignKey.table;
            const parentTableSql = this.quoteLocalIdentifier(parentTable);
            const parentColumnSql = this.quoteLocalIdentifier(foreignKey.to);
            if (db.prepare(`SELECT 1 FROM ${parentTableSql} WHERE ${parentColumnSql}=? LIMIT 1`).get(parentId))
                continue;
            const key = `${parentTable}:${parentId}`;
            if (ancestors.has(key))
                continue;
            let repair = cache.get(key);
            if (!repair) {
                repair = (async () => {
                    const parentRows = await cloud.related(parentTable, 'id', [parentId]);
                    const parent = parentRows.find(candidate => String(candidate.id) === parentId);
                    if (!parent)
                        return false;
                    const nextAncestors = new Set(ancestors);
                    nextAncestors.add(key);
                    await this.repairMissingParents(cloud, db, parentTable, parent, cache, nextAncestors);
                    this.insertFiltered(db, parentTable, parent);
                    return Boolean(db.prepare(`SELECT 1 FROM ${parentTableSql} WHERE ${parentColumnSql}=? LIMIT 1`).get(parentId));
                })();
                cache.set(key, repair);
            }
            repairedAny = (await repair) || repairedAny;
        }
        return repairedAny;
    }
    insertFiltered(db, table, row) {
        if (table === 'product_search_keywords') {
            if (!['global', 'branch'].includes(String(row.scope_type)) || row.user_id != null || row.terminal_id != null)
                throw new Error('Private keyword rejected from company sync');
            const old = db.prepare('SELECT * FROM product_search_keywords WHERE id=?').get(row.id);
            if (old) {
                if (old.scope_key !== row.scope_key || old.product_id !== row.product_id)
                    throw new Error('Keyword identity conflict requires review');
                if (Number(old.version) > Number(row.version))
                    return;
                if (Number(old.version) === Number(row.version)) {
                    if (['keyword', 'keyword_normalized', 'review_status', 'source'].some(key => old[key] !== row[key]) || Number(old.is_active) !== Number(row.is_active))
                        throw new Error('Concurrent keyword edit requires review');
                    return;
                }
            }
        }
        if (table === 'branches') {
            (0, branchReconcile_1.reconcileIncomingBranch)(db, String(row.id || ''), row.code);
        }
        if (table === 'products') {
            (0, productReconcile_1.reconcileIncomingProduct)(db, String(row.id || ''), row.sku);
        }
        const validColumns = this.getColumns(db, table);
        const defaulted = this.getDefaultedNotNullColumns(db, table);
        const localRow = {};
        for (const [key, value] of Object.entries(row)) {
            if (!validColumns.has(key))
                continue;
            // Older cloud rows can carry NULL (e.g. products.unit pushed by an earlier POS version). Skip the key so the local
            // DEFAULT applies; otherwise the whole row is isolated and a new/second POS device never receives the product.
            if ((value === null || value === undefined) && defaulted.has(key))
                continue;
            if (typeof value === 'boolean')
                localRow[key] = value ? 1 : 0;
            else if (value !== null && typeof value === 'object')
                localRow[key] = JSON.stringify(value);
            else
                localRow[key] = value;
        }
        const keys = Object.keys(localRow);
        if (keys.length === 0)
            return;
        // Roles are UNIQUE(name). A cloud role with the same name but a different
        // id (e.g. the locally-seeded system roles vs. the company's real cloud
        // role rows) would make INSERT OR REPLACE delete-then-reinsert on
        // conflict — which fails with a foreign key error if any local user
        // still references the row being deleted. Update the existing
        // name-matched row in place instead of replacing it.
        if (table === 'roles') {
            const existingByName = db.prepare(`SELECT id FROM roles WHERE name = ? LIMIT 1`).get(String(localRow.name));
            if (existingByName?.id && existingByName.id !== localRow.id) {
                // Issue 32a consistency-check safeguard: a role name existing on
                // both sides with a different id is exactly the drift that caused
                // the Issue 31 incident. This doesn't auto-fix it (the reconcile
                // call in runOnce()/activation.ts is what actively fixes the 5
                // known default roles) — it just makes sure any remaining drift is
                // never silent, including for a role name reconciliation doesn't
                // cover (e.g. one that was renamed to collide with another).
                console.warn(`[SyncService] Role-ID drift detected: local role "${localRow.name}" has id ${existingByName.id}, ` +
                    `but the cloud's same-named role has id ${localRow.id}. Updating local role's other fields in place ` +
                    `(name/permissions), but NOT changing its id — existing users keep their current role assignment.`);
                const updateKeys = keys.filter(k => k !== 'id');
                if (updateKeys.length > 0) {
                    db.prepare(`UPDATE roles SET ${updateKeys.map(k => `${k}=?`).join(',')} WHERE id=?`).run(...updateKeys.map(k => localRow[k]), existingByName.id);
                }
                return;
            }
        }
        if (table === 'categories' && localRow.parent_id) {
            const parentId = String(localRow.parent_id);
            const exists = db.prepare(`SELECT id FROM categories WHERE id = ? LIMIT 1`).get(parentId);
            if (!exists)
                throw new Error('Category parent has not arrived yet');
        }
        // Stocks: NULL warehouse_id defeats the UNIQUE(product_id,branch_id,warehouse_id)
        // constraint (SQL NULL never equals NULL), so a blind INSERT OR REPLACE by `id`
        // can leave the existing local row untouched and insert a second row for the
        // same product+branch — doubling the quantity everywhere it's summed. Match by
        // the real business key first and update in place instead.
        if (table === 'stocks' && localRow.product_id && localRow.branch_id) {
            const existingByKey = db.prepare(`
        SELECT id FROM stocks WHERE product_id = ? AND branch_id = ? AND warehouse_id IS ?
      `).get(String(localRow.product_id), String(localRow.branch_id), localRow.warehouse_id != null ? String(localRow.warehouse_id) : null);
            if (existingByKey?.id) {
                const updateKeys = keys.filter(k => k !== 'id');
                if (updateKeys.length > 0) {
                    db.prepare(`UPDATE stocks SET ${updateKeys.map(k => `${k}=?`).join(',')} WHERE id=?`).run(...updateKeys.map(k => localRow[k]), existingByKey.id);
                }
                return;
            }
        }
        if (table === 'stock_movements') {
            if (localRow.created_by) {
                const userId = String(localRow.created_by);
                const exists = db.prepare(`SELECT id FROM users WHERE id = ? LIMIT 1`).get(userId);
                if (!exists) {
                    const fallback = db.prepare(`
            SELECT id FROM users
            WHERE is_active = 1
            ORDER BY
              CASE
                WHEN lower(email) LIKE '%admin%' THEN 0
                WHEN lower(name) LIKE '%admin%' THEN 1
                ELSE 2
              END,
              created_at ASC
            LIMIT 1
          `).get();
                    localRow.created_by = fallback?.id ?? null;
                }
            }
            if (localRow.reference_transfer_id) {
                const transferId = String(localRow.reference_transfer_id);
                const exists = db.prepare(`SELECT id FROM stock_transfers WHERE id = ? LIMIT 1`).get(transferId);
                if (!exists)
                    localRow.reference_transfer_id = null;
            }
        }
        // Users table: preserve local-only fields (pin, 2FA) and clear lockout on cloud update.
        // Cloud schema has no login_attempts/locked_until/pin/two_factor_* columns, so a plain
        // INSERT OR REPLACE would wipe them. Use upsert instead.
        if (table === 'users') {
            if (localRow.role_id) {
                const roleId = String(localRow.role_id);
                const exists = db.prepare(`SELECT id FROM roles WHERE id = ? LIMIT 1`).get(roleId);
                if (!exists) {
                    // Issue 32a: this used to silently GUESS a replacement role by
                    // matching "admin"/"manager" substrings in the email/name,
                    // defaulting to Cashier otherwise — this is what silently
                    // downgraded a real Company Admin to Cashier during the Issue 31
                    // incident (their name/email had no such substring). Never guess
                    // a role. Preserve whatever role this user already has locally
                    // (if any); only fall back to unassigned if there's truly nothing
                    // to preserve — and always log loudly so it surfaces for review
                    // instead of silently changing someone's access.
                    const existingLocal = db.prepare(`
            SELECT u.role_id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?
          `).get(String(localRow.id));
                    console.warn(`[SyncService] Pulled user ${localRow.email || localRow.id} references role_id ${roleId}, ` +
                        `which does not exist locally (role-ID drift — see Issue 32a). ` +
                        (existingLocal?.role_id
                            ? `Keeping this user's existing local role_id (${existingLocal.role_id}) instead of guessing.`
                            : `No existing local role for this user — leaving role_id unassigned instead of guessing. Needs admin review.`));
                    localRow.role_id = existingLocal?.role_id ?? null;
                }
            }
            if (localRow.branch_id && !db.prepare('SELECT id FROM branches WHERE id=?').get(String(localRow.branch_id))) {
                throw new Error('User references a missing cloud branch; restore the branch before importing this user');
            }
            // A blank credential from the cloud must never overwrite a real local hash
            // (protects against records damaged by the old password-wipe bug).
            const cloudUpdateCols = keys.filter(k => {
                if (!['name', 'email', 'phone', 'password_hash', 'pin_hash', 'role_id',
                    'branch_id', 'is_active', 'last_login_at', 'updated_at'].includes(k))
                    return false;
                if ((k === 'password_hash' || k === 'pin_hash') && !localRow[k])
                    return false;
                return true;
            });
            const setClauses = [
                ...cloudUpdateCols.map(k => `${k}=excluded.${k}`),
                'login_attempts=0', 'locked_until=NULL',
            ];
            db.prepare(`INSERT INTO users (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})
         ON CONFLICT(id) DO UPDATE SET ${setClauses.join(',')}`).run(...keys.map(k => localRow[k]));
            // Auto-repair: if the cloud copy lost its password hash (old wipe bug) but we
            // still have a good one locally, push our copy back up.
            if (!row.password_hash) {
                const local = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(String(row.id));
                if (local?.password_hash) {
                    void Promise.resolve().then(() => __importStar(require('./syncQueue'))).then(({ enqueueUserRow }) => enqueueUserRow(String(row.id))).catch(() => undefined);
                }
            }
            return;
        }
        try {
            db.prepare(`INSERT INTO ${table} (${keys.join(',')})
         VALUES (${keys.map(() => '?').join(',')})
         ON CONFLICT(id) DO UPDATE SET ${keys.filter(k => k !== 'id').map(k => `${k}=excluded.${k}`).join(',') || 'id=excluded.id'}`).run(...keys.map(key => localRow[key]));
        }
        catch (err) {
            // pullTables persists one actionable summary per table instead of
            // flooding logs with the same historical constraint failure each cycle.
            throw err;
        }
    }
    async checkOnline(cloud) {
        try {
            const health = await cloud.health();
            return health.status === 'ok' && health.database === 'connected';
        }
        catch {
            return false;
        }
    }
}
exports.SyncService = SyncService;
let singleton = null;
function getSyncService() {
    if (!singleton)
        singleton = new SyncService();
    return singleton;
}
function normalizeForCloud(payload) {
    // `pin` is the legacy plaintext PIN — never ship it; only pin_hash syncs.
    const localOnlyFields = ['synced_at', 'items', 'payment', 'password', 'pin'];
    const result = { ...payload };
    for (const field of localOnlyFields)
        delete result[field];
    // Never push empty credentials — they must not blank a real hash in the cloud
    if (result.password_hash === '' || result.password_hash === null)
        delete result.password_hash;
    if (result.pin_hash === '' || result.pin_hash === null)
        delete result.pin_hash;
    return result;
}
