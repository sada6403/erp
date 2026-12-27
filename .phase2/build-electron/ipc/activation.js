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
exports.isSupportUnlocked = isSupportUnlocked;
exports.verifySupportPasscode = verifySupportPasscode;
exports.getOrCreateDeviceId = getOrCreateDeviceId;
exports.getDeviceFingerprint = getDeviceFingerprint;
exports.registerActivationHandlers = registerActivationHandlers;
const electron_1 = require("electron");
const companyWorkspace_1 = require("../services/companyWorkspace");
const os_1 = __importDefault(require("os"));
const crypto_1 = require("crypto");
const licenseService_1 = require("../services/licenseService");
const settings_1 = require("./settings");
const ipcHandler_1 = require("./ipcHandler");
const database_1 = require("../database");
const branchReconcile_1 = require("../services/branchReconcile");
const roleReconcile_1 = require("../services/roleReconcile");
const admin_1 = require("./admin");
const cloudApi_1 = require("../services/cloudApi");
const cloudEndpoint_1 = require("../lib/cloudEndpoint");
const store = (0, companyWorkspace_1.createCompanyStore)();
// Deliberately process-memory only. Restarting the app discards both the
// opaque request secret and any verified grant, so approval cannot become a
// durable bypass stored in electron-store or renderer localStorage.
let companySwitchRequest = null;
let companySwitchGrant = null;
let supportUnlockedUntil = 0;
function isSupportUnlocked() {
    return supportUnlockedUntil > Date.now();
}
function currentCloud() {
    const settings = store.get('app_settings') || {};
    const baseUrl = normalizeApiUrl(String(settings.cloud_api_url || ''));
    const apiKey = (0, settings_1.decryptSecret)(settings.cloud_api_key).trim();
    const deviceId = String(store.get('device_id') || getOrCreateDeviceId()).trim();
    if (!apiKey)
        throw new Error('This device is not connected to the cloud');
    return new cloudApi_1.CloudApi({ baseUrl, apiKey, deviceId });
}
function hasValidCompanySwitchGrant() {
    if (isSupportUnlocked())
        return true;
    if (!companySwitchGrant || companySwitchGrant.expiresAt <= Date.now()) {
        companySwitchGrant = null;
        return false;
    }
    const companyId = String(store.get('activation_company_id') || '');
    const deviceId = String(store.get('device_id') || getOrCreateDeviceId());
    return companySwitchGrant.companyId === companyId && companySwitchGrant.deviceId === deviceId;
}
// Support passcode — unlocks the hidden Cloud API URL settings (activation
// page + admin settings). DB-backed via app_settings.support_passcode
// (encrypted at rest, seeded to 'NF@2026' by settings.ts's DEFAULTS, changeable
// from Settings without a rebuild) rather than hardcoded in source.
function verifySupportPasscode(input) {
    const settings = store.get('app_settings');
    const expected = Buffer.from((0, settings_1.decryptSecret)(settings?.support_passcode) || 'NF@2026');
    const received = Buffer.from(String(input ?? ''));
    return expected.length === received.length && (0, crypto_1.timingSafeEqual)(expected, received);
}
function normalizeApiUrl(url) {
    // The direct HTTP :4001 endpoint is closed; activation must use the HTTPS API like sync does.
    return (0, cloudEndpoint_1.canonicalCloudBaseUrl)(url.trim().replace(/\/+$/, '') ||
        process.env.VITE_CLOUD_API_URL?.trim().replace(/\/+$/, '') ||
        process.env.CLOUD_API_URL?.trim().replace(/\/+$/, '') ||
        'https://posadmin.nfplantation.com');
}
function htmlSummary(text) {
    const title = text.match(/<title[^>]*>(.*?)<\/title>/is)?.[1];
    return (title ?? text)
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
}
function parseJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}
function activationSessionShape(extra = {}, targetStore = store) {
    const cached = (0, licenseService_1.getCachedLicense)();
    return {
        portal: 'admin',
        scope: { level: 'owner', branchId: null, subBranchId: null },
        branch_id: null,
        sub_branch_id: null,
        device_id: getOrCreateDeviceId(targetStore),
        licenseId: targetStore.get('device_license_key') ?? null,
        enabledModules: (0, licenseService_1.getEnabledModules)() ?? cached?.modules ?? [],
        enabledFeatures: [],
        limits: {
            maxUsers: (0, licenseService_1.getMaxUsers)(),
            maxBranches: (0, licenseService_1.getMaxBranches)(),
        },
        ...extra,
    };
}
function getOrCreateDeviceId(targetStore = store) {
    let id = targetStore.get('device_uuid');
    if (!id) {
        id = (0, crypto_1.randomUUID)();
        targetStore.set('device_uuid', id);
    }
    return id;
}
function getDeviceFingerprint() {
    // Combine stable hardware traits into a reproducible fingerprint
    const cpuModel = os_1.default.cpus()[0]?.model ?? 'unknown-cpu';
    const totalMem = String(os_1.default.totalmem());
    const hostname = os_1.default.hostname();
    const platform = os_1.default.platform();
    // Primary non-loopback MAC address
    const nets = os_1.default.networkInterfaces();
    const mac = Object.values(nets)
        .flat()
        .find(n => n && !n.internal && n.mac !== '00:00:00:00:00:00')
        ?.mac ?? 'no-mac';
    const raw = [hostname, platform, cpuModel, totalMem, mac].join('|');
    return (0, crypto_1.createHash)('sha256').update(raw).digest('hex');
}
function registerActivationHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:isActivated', () => {
        return Boolean(store.get('device_activated'));
    });
    // Multi-device forced lock screen (Issue 30). Checked at boot, before any
    // normal UI — purely local, no network needed, so the lock persists even
    // if this device later goes offline after already detecting the event.
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:getPendingClearEvent', () => {
        const pending = store.get('pending_clear_event_id');
        const acknowledged = store.get('last_acknowledged_clear_event_id');
        const locked = Boolean(pending) && pending !== acknowledged;
        return { locked, eventId: locked ? pending : null };
    });
    // Phase 1 device-authorization work — checked at boot (before the normal
    // login screen) and re-polled periodically by the renderer, purely from
    // local electron-store state set by licenseService.ts's /api/brand poll
    // and syncService.ts's DeviceRevokedError handling. No network call here
    // itself — this just reads whatever the main process already knows.
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:getDeviceLockStatus', () => ({
        locked: (0, licenseService_1.isDeviceLocked)(),
        reason: (0, licenseService_1.getDeviceLockReason)(),
        deviceId: store.get('device_id') ?? null,
    }));
    // The lock screen's one button. Deliberately unauthenticated — this fires
    // before any login screen even renders, same as admin:forceReset firing
    // with no logged-in user. Reuses the exact same deletion routine as the
    // password-gated Clear All Data (Issue 29), never a second implementation.
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:refreshAfterClear', async () => {
        const pending = store.get('pending_clear_event_id');
        if (!pending)
            return { success: true };
        const appSettings = store.get('app_settings') || {};
        const apiUrl = String(appSettings.cloud_api_url || '').trim();
        const apiKey = (0, settings_1.decryptSecret)(appSettings.cloud_api_key).trim();
        if (!apiUrl || !apiKey) {
            return { success: false, error: 'Cannot refresh — this device is not connected to the cloud' };
        }
        const cloud = new cloudApi_1.CloudApi({ baseUrl: apiUrl, apiKey, deviceId: store.get('device_id') ?? null });
        try {
            await cloud.health();
        }
        catch {
            return { success: false, error: 'Unable to reach the cloud — check your internet connection and try again' };
        }
        try {
            (0, admin_1.wipeLocalTransactionalData)((0, database_1.getDb)());
        }
        catch (err) {
            return { success: false, error: 'Failed to reset local data: ' + (err.message || '') };
        }
        // Force a full re-pull — the same "first sync" mechanism a newly
        // activated device already uses (see this file's own activation success
        // handler below), rather than a delta from a cursor that no longer
        // matches reality after a wipe.
        store.set('last_pull_timestamp', '1970-01-01T00:00:00.000Z');
        store.delete('sync_table_cursors_v2');
        store.delete('sync_pull_errors');
        store.delete('last_successful_sync_v2_at');
        store.delete('sync_cycle_error');
        store.delete('last_seen_watermark');
        try {
            const { getSyncService } = await Promise.resolve().then(() => __importStar(require('../services/syncService')));
            getSyncService().runSoon();
        }
        catch { /* best-effort trigger, same as the activation flow's own call */ }
        store.set('last_acknowledged_clear_event_id', pending);
        return { success: true };
    });
    // Gate for the hidden server-settings panels (activation page + settings)
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:verifySupportPasscode', (_event, passcode) => {
        const ok = verifySupportPasscode(passcode);
        if (ok) {
            supportUnlockedUntil = Date.now() + 30 * 60 * 1000; // 30 minutes grant
        }
        return { success: ok };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:getDeviceInfo', () => ({
        device_id: getOrCreateDeviceId(),
        device_name: os_1.default.hostname(),
        os_info: `${os_1.default.type()} ${os_1.default.release()}`,
    }));
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:requestCompanySwitchAccess', async () => {
        if (!store.get('device_activated')) {
            return { success: false, error: 'This device is not activated yet' };
        }
        try {
            const result = await currentCloud().requestProductKeyAccess(os_1.default.hostname());
            companySwitchGrant = null;
            companySwitchRequest = {
                requestId: result.request_id,
                requestSecret: result.request_secret,
                expiresAt: new Date(result.expires_at).getTime(),
            };
            return { success: true, status: result.status, expires_at: result.expires_at };
        }
        catch (error) {
            return { success: false, error: error.message || 'Unable to send approval request' };
        }
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:getCompanySwitchAccessStatus', async () => {
        if (!companySwitchRequest)
            return { success: false, status: 'none' };
        if (companySwitchRequest.expiresAt <= Date.now()) {
            companySwitchRequest = null;
            return { success: true, status: 'expired' };
        }
        try {
            const result = await currentCloud().getProductKeyAccessStatus(companySwitchRequest.requestId, companySwitchRequest.requestSecret);
            return { success: true, ...result };
        }
        catch (error) {
            return { success: false, error: error.message || 'Unable to check approval status' };
        }
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:verifyCompanySwitchCode', async (_event, code) => {
        const normalized = String(code || '').trim();
        if (!/^\d{4}$/.test(normalized)) {
            return { success: false, error: 'Enter the 4-digit approval code' };
        }
        if (!companySwitchRequest) {
            return { success: false, error: 'Send a new access request first' };
        }
        try {
            const result = await currentCloud().verifyProductKeyAccess(companySwitchRequest.requestId, companySwitchRequest.requestSecret, normalized);
            if (!result.success)
                return { success: false, error: 'Approval code was not accepted' };
            companySwitchGrant = {
                companyId: String(store.get('activation_company_id') || ''),
                deviceId: String(store.get('device_id') || getOrCreateDeviceId()),
                expiresAt: Date.now() + Math.min(Number(result.grant_expires_in_seconds || 300), 300) * 1000,
            };
            companySwitchRequest = null;
            return { success: true };
        }
        catch (error) {
            return { success: false, error: error.message || 'Unable to verify approval code' };
        }
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:cancelCompanySwitchAccess', () => {
        companySwitchRequest = null;
        companySwitchGrant = null;
        return { success: true };
    });
    async function electronFetch(url, init) {
        const signal = init?.signal || AbortSignal.timeout(12000);
        const fetchFn = (typeof electron_1.net !== 'undefined' && typeof electron_1.net.fetch === 'function') ? electron_1.net.fetch : fetch;
        return fetchFn(url, { ...init, signal });
    }
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:verifyCompanyKey', async (_event, payload) => {
        const companyKey = payload.company_key?.trim();
        if (!companyKey) {
            return { success: false, error: 'Company key is required' };
        }
        const apiUrl = normalizeApiUrl(payload.cloud_api_url ?? '');
        const verifyUrl = `${apiUrl}/api/activate/verify?company_key=${encodeURIComponent(companyKey)}`;
        let res;
        let responseText;
        try {
            res = await electronFetch(verifyUrl);
            responseText = await res.text();
        }
        catch {
            return {
                success: false,
                error: 'Unable to reach the activation server. Please check your internet connection.',
            };
        }
        const data = parseJson(responseText);
        if (!data) {
            const detail = htmlSummary(responseText);
            return {
                success: false,
                error: `Activation server returned invalid response (${res.status} ${res.statusText}).${detail ? ` - ${detail}` : ''}`,
            };
        }
        if (!res.ok) {
            return { success: false, error: String(data.error ?? 'Verification failed') };
        }
        const plan = (0, companyWorkspace_1.planCompanyWorkspace)({
            companyId: data.company_id ? String(data.company_id) : null,
            companyKey,
            companyName: data.company_name ? String(data.company_name) : '',
        });
        if (store.get('device_activated') && !(0, licenseService_1.isDeviceLocked)() && plan.workspaceChanged && !hasValidCompanySwitchGrant()) {
            return { success: false, error: 'Super Admin approval is required before changing the company key' };
        }
        return {
            success: true,
            ...activationSessionShape(),
            ...data,
            local_workspace_exists: plan.workspaceExists,
            will_switch_company: plan.workspaceChanged,
        };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:activate', async (_event, payload) => {
        const wasAlreadyActivated = Boolean(store.get('device_activated'));
        const { company_key, license_key, cloud_api_url, branch_id } = payload;
        if (!company_key?.trim() && !license_key?.trim()) {
            return { success: false, error: 'Company key or license key is required' };
        }
        const apiUrl = normalizeApiUrl(cloud_api_url ?? '');
        let verifiedCompany = {};
        if (company_key?.trim()) {
            const verifyUrl = `${apiUrl}/api/activate/verify?company_key=${encodeURIComponent(company_key.trim())}`;
            let verifyRes;
            let verifyText;
            try {
                verifyRes = await electronFetch(verifyUrl);
                verifyText = await verifyRes.text();
            }
            catch {
                return { success: false, error: 'Unable to reach the activation server. Please check your internet connection.' };
            }
            verifiedCompany = parseJson(verifyText) ?? {};
            if (!verifyRes.ok || !Object.keys(verifiedCompany).length) {
                return { success: false, error: String(verifiedCompany.error ?? 'Company key verification failed') };
            }
        }
        const workspacePlan = (0, companyWorkspace_1.planCompanyWorkspace)({
            companyId: verifiedCompany.company_id ? String(verifiedCompany.company_id) : null,
            companyKey: company_key?.trim() || license_key?.trim() || 'legacy-license',
            companyName: verifiedCompany.company_name ? String(verifiedCompany.company_name) : '',
        });
        if (store.get('device_activated') && !(0, licenseService_1.isDeviceLocked)() && workspacePlan.workspaceChanged && !hasValidCompanySwitchGrant()) {
            return { success: false, error: 'Super Admin approval has expired. Return to login and request access again.' };
        }
        const targetStore = (0, companyWorkspace_1.createWorkspaceStore)(workspacePlan.workspaceId);
        const device_id = getOrCreateDeviceId(targetStore);
        const device_name = payload.device_name?.trim() || os_1.default.hostname();
        const os_info = `${os_1.default.type()} ${os_1.default.release()}`;
        const device_fingerprint = getDeviceFingerprint();
        targetStore.set('device_fingerprint', device_fingerprint);
        const body = { device_id, device_name, os_info, app_version: electron_1.app.getVersion(), device_fingerprint };
        if (company_key?.trim())
            body.company_key = company_key.trim();
        else
            body.license_key = license_key.trim();
        if (branch_id)
            body.branch_id = branch_id;
        const activateUrl = `${apiUrl}/api/activate`;
        let res;
        let responseText;
        try {
            res = await electronFetch(activateUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            responseText = await res.text();
        }
        catch {
            return { success: false, error: 'Unable to reach the activation server. Please check your internet connection.' };
        }
        const data = parseJson(responseText);
        if (!data) {
            const detail = htmlSummary(responseText);
            return {
                success: false,
                error: `Activation server returned invalid response (${res.status} ${res.statusText}).${detail ? ` - ${detail}` : ''}`,
            };
        }
        if (!res.ok)
            return { success: false, error: String(data.error ?? 'Activation failed') };
        // Persist activation state
        targetStore.set('device_activated', true);
        if (license_key?.trim())
            targetStore.set('device_license_key', license_key.trim());
        else
            targetStore.delete('device_license_key');
        if (company_key?.trim())
            targetStore.set('device_company_key', company_key.trim());
        targetStore.set('device_id', device_id);
        targetStore.set('activation_company_id', data.company_id ?? verifiedCompany.company_id ?? '');
        targetStore.set('activation_company_name', data.company_name ?? verifiedCompany.company_name ?? '');
        // A company switch always returns to that company's login screen. Never
        // revive a cached user/session from the last time this workspace was open.
        targetStore.delete('auth_token');
        targetStore.delete('auth_user');
        targetStore.delete('support_session');
        const activatedBranchId = data.branch_id || branch_id;
        if (activatedBranchId)
            targetStore.set('device_branch_id', String(activatedBranchId));
        else
            targetStore.delete('device_branch_id');
        // Phase 1 device-authorization work — a fresh activation (including a
        // RE-activation of a previously-locked/revoked device) always starts a
        // clean authorization state, never restores whatever was there before.
        targetStore.set('device_authorization_version', 1);
        targetStore.set('offline_authorization_expires_at', Date.now() + licenseService_1.OFFLINE_LEASE_MS);
        targetStore.delete('device_locked');
        targetStore.delete('device_lock_reason');
        // Force a full bootstrap re-pull rather than trusting whatever local
        // data/cursor this device already had — matters most for the
        // re-activation case (a previously revoked device coming back).
        targetStore.delete('last_pull_timestamp');
        targetStore.delete('sync_table_cursors_v2');
        targetStore.delete('sync_pull_errors');
        targetStore.delete('last_successful_sync_v2_at');
        targetStore.delete('sync_cycle_error');
        targetStore.delete('last_seen_watermark');
        // Auto-save api_key + branding into app_settings
        const current = targetStore.get('app_settings') ?? {};
        targetStore.set('app_settings', {
            ...current,
            cloud_api_url: apiUrl,
            cloud_api_key: data.api_key,
            company_name: data.company_name || current.company_name || '',
            brand_color: data.brand_color ?? null,
            brand_logo_url: data.brand_logo_url ?? null,
        });
        // Re-point the locally-seeded Main Branch (id b1111111-...) onto whichever
        // real cloud branch was picked during activation, so the local branch
        // BECOMES that branch instead of the next sync pulling the cloud's own
        // copy down as a second, duplicate row (see branchReconcile.ts). Keeps
        // all locally-recorded staff/sales/stock under the branch, just under its
        // real cloud id from here on.
        if (branch_id && !workspacePlan.workspaceChanged) {
            try {
                (0, branchReconcile_1.reconcileLocalMainBranch)((0, database_1.getDb)(), String(branch_id));
            }
            catch (err) {
                console.error('[Activation] Branch reconciliation failed:', err);
            }
        }
        // Same reconciliation for the 5 default roles (Issue 32a) — the local
        // install seeds them with fixed placeholder ids, but the cloud
        // generated its own random UUID() for this tenant's rows. Fetch this
        // tenant's actual role rows and re-point local references onto the
        // real cloud ids, so a later full re-pull never has to fall back to
        // guessing which role a user belongs to.
        if (!workspacePlan.workspaceChanged) {
            try {
                const cloud = new cloudApi_1.CloudApi({ baseUrl: apiUrl, apiKey: String(data.api_key || ''), deviceId: device_id });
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
                console.error('[Activation] Role reconciliation failed:', err);
            }
        }
        (0, companyWorkspace_1.activateCompanyWorkspace)({
            ...workspacePlan,
            companyId: data.company_id ? String(data.company_id) : workspacePlan.companyId,
            companyName: String(data.company_name || verifiedCompany.company_name || workspacePlan.companyName),
        });
        // A successful company change consumes the short-lived in-memory grant.
        // A failed activation keeps it available for a retry until its expiry.
        if (wasAlreadyActivated)
            companySwitchGrant = null;
        // Kick off an immediate full sync so the device shows the company's
        // existing data (users, branches, products, sales, branding) right away.
        if (!workspacePlan.workspaceChanged) {
            try {
                const { getSyncService } = await Promise.resolve().then(() => __importStar(require('../services/syncService')));
                getSyncService().runSoon();
            }
            catch (err) {
                console.warn('[Activation] Could not trigger initial sync:', err);
            }
        }
        return {
            success: true,
            company_name: data.company_name,
            device_name,
            brand_color: data.brand_color ?? null,
            brand_logo_url: data.brand_logo_url ?? null,
            restart_required: workspacePlan.workspaceChanged,
            workspace_id: workspacePlan.workspaceId,
            ...activationSessionShape({
                company_id: data.company_id ?? null,
                licenseId: data.api_key ?? null,
                branch_id: data.branch_id ?? null,
            }, targetStore),
        };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:restartForWorkspace', () => {
        setTimeout(() => {
            electron_1.app.relaunch();
            electron_1.app.exit(0);
        }, 250);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:deactivate', () => {
        store.delete('device_activated');
        store.delete('device_license_key');
        store.delete('activation_company_name');
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'app:getActivationInfo', () => ({
        activated: Boolean(store.get('device_activated')),
        company_name: store.get('activation_company_name') ?? '',
        device_id: getOrCreateDeviceId(),
        device_name: os_1.default.hostname(),
        device_fingerprint: store.get('device_fingerprint') ?? getDeviceFingerprint(),
        company_id: store.get('activation_company_id') ?? null,
        workspace_id: (0, companyWorkspace_1.getActiveWorkspaceId)(),
    }));
}
