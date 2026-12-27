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
exports.CLOUD_BRANDING_KEYS = void 0;
exports.decryptSecret = decryptSecret;
exports.pushBrandingToCloud = pushBrandingToCloud;
exports.refreshBrandingFromCloud = refreshBrandingFromCloud;
exports.ensureSettingsDefaults = ensureSettingsDefaults;
exports.registerSettingsHandlers = registerSettingsHandlers;
const cloudEndpoint_1 = require("../lib/cloudEndpoint");
const electron_1 = require("electron");
const companyWorkspace_1 = require("../services/companyWorkspace");
const electron_2 = require("electron");
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const database_1 = require("../database");
const cloudApi_1 = require("../services/cloudApi");
const auditLog_1 = require("../services/auditLog");
const ipcHandler_1 = require("./ipcHandler");
const companyBranding_1 = require("../services/companyBranding");
var companyBranding_2 = require("../services/companyBranding");
Object.defineProperty(exports, "CLOUD_BRANDING_KEYS", { enumerable: true, get: function () { return companyBranding_2.CLOUD_BRANDING_KEYS; } });
const store = (0, companyWorkspace_1.createCompanyStore)();
const MASKED_SECRET = '********';
const FALLBACK_KEY = crypto_1.default.createHash('sha256').update('pos-erp-local-settings-key').digest();
const SECRET_KEYS = new Set([
    'smtp_password',
    'sms_api_key',
    'sms_api_secret',
    'sms_api_token',
    'db_password',
    'cloud_api_key',
    'api_secret',
    'api_token',
    'support_passcode',
    's3_secret_key',
    'whatsapp_access_token',
    'whatsapp_twilio_token',
]);
const DEFAULTS = {
    keywords_enabled: false,
    bulk_import_v2_enabled: false,
    enforce_unique_codes: true,
    // Company
    company_name: 'Nature Plantation',
    company_address: '',
    company_phone: '',
    company_email: '',
    company_website: '',
    company_tin: '',
    company_legal_name: '',
    support_email: '',
    support_phone: '',
    invoice_note: 'Goods once sold will not be taken back or exchanged.',
    // Business Type & Industry configuration
    supermarket_stock_enabled: false,
    business_type: 'retail', // 'retail' | 'supermarket' | 'furniture'
    allow_negative_stock: false,
    auto_print_thermal: false,
    weighing_scale_barcode: true,
    counter_prefix: '',
    // Branch
    branch_id: 'b1111111-1111-4111-8111-111111111111',
    branch_name: 'Main Branch',
    // Currency & Tax
    currency: 'LKR',
    currency_symbol: 'Rs.',
    tax_label: 'VAT',
    // Receipt
    receipt_header: 'Nature Plantation',
    receipt_footer: 'Thank you for shopping with us!',
    low_stock_threshold: 5,
    // Sync
    cloud_api_url: '',
    cloud_api_key: '',
    theme: 'dark',
    // Support unlock — gates the hidden Cloud API URL panel (activation page +
    // admin settings). DB-backed (encrypted at rest via SECRET_KEYS) so it can
    // be changed per-install from Settings instead of being baked into source.
    support_passcode: 'NF@2026',
    // SMTP
    email_enabled: false,
    smtp_host: '',
    smtp_port: 587,
    smtp_encryption: 'TLS',
    smtp_username: '',
    smtp_password: '',
    smtp_from_email: '',
    smtp_from_name: '',
    smtp_reply_to: '',
    // SMS / OTP
    sms_enabled: false,
    sms_provider_name: '',
    sms_api_base_url: '',
    sms_api_key: '',
    sms_api_secret: '',
    sms_sender_id: '',
    sms_http_method: 'POST',
    sms_content_type: 'application/json',
    sms_custom_headers: '',
    sms_body_template: '{"mobile":"{phone}","message":"{message}","otp":"{otp}"}',
    // Branding
    company_logo_url: '',
    login_logo_url: '',
    pos_bill_logo_url: '',
    invoice_logo_url: '',
    favicon_url: '',
    footer_text: '',
    // Cloud database/API/security
    db_type: 'PostgreSQL',
    db_host: '',
    db_port: 5432,
    db_name: '',
    db_username: '',
    db_password: '',
    db_ssl_enabled: true,
    db_region: '',
    session_timeout_minutes: 30,
    password_min_length: 8,
    password_require_uppercase: true,
    password_require_number: true,
    password_require_symbol: false,
    two_factor_enabled: false,
    ip_restrictions: '',
    offline_sync_enabled: true,
    sync_interval_minutes: 5,
    failed_sync_retry_minutes: 10,
    backup_schedule: 'daily',
    backup_destination: 'local',
    backup_retention: 10,
    // AWS S3 / S3-compatible Storage
    s3_enabled: false,
    s3_bucket: '',
    s3_region: 'us-east-1',
    s3_access_key: '',
    s3_secret_key: '',
    s3_endpoint: '', // leave blank for AWS, set for MinIO/Wasabi/B2
    s3_cdn_url: '', // optional CDN prefix
    // Smart Buy (Scheme Management) — company-wide defaults, pre-fill new
    // schemes but every field stays per-scheme overridable at creation.
    smartbuy_default_min_members: 50,
    smartbuy_default_late_payment_days: 5,
    smartbuy_default_late_fee_amount: 0,
    smartbuy_default_repayment_months: 12,
    smartbuy_enforce_registration_lock: true,
    // Above this amount, a commission payout notifies Super Admin ("large
    // payout") in addition to the agent — a lightweight fraud/error check on
    // unusually large batches, not a hard limit.
    smartbuy_large_payout_threshold: 50000,
    // From this day of the month onward, a branch with zero SmartBuy
    // collections so far this month triggers a "branch performance alert" to
    // Super Admin — gives collection time to start before flagging it.
    smartbuy_branch_alert_day: 15,
    // Notification triggers — per event, per channel. Bill/Installment/Smart
    // Buy/Low Stock default ON for Email+SMS (+WhatsApp for Smart Buy, which
    // already supported it) to preserve today's already-shipped behavior;
    // Quotation and the brand-new SMS/WhatsApp bill channels default OFF since
    // nothing sends them today and a new channel shouldn't start firing
    // unannounced. See electron/services/chitNotifications.ts's
    // notif(event, channel) helper for how these are read.
    notif_bill_email: true,
    notif_bill_sms: false,
    notif_bill_whatsapp: false,
    notif_quotation_email: false,
    notif_quotation_sms: false,
    notif_quotation_whatsapp: false,
    notif_installment_email: true,
    notif_installment_sms: true,
    notif_installment_whatsapp: false,
    notif_chit_email: true,
    notif_chit_sms: true,
    notif_chit_whatsapp: true,
    notif_low_stock_email: true,
    notif_low_stock_sms: true,
    notif_low_stock_whatsapp: false,
};
function encryptSecret(value) {
    if (!value)
        return '';
    try {
        if (electron_2.safeStorage.isEncryptionAvailable()) {
            return `safe:${electron_2.safeStorage.encryptString(value).toString('base64')}`;
        }
    }
    catch {
        // Fall through to deterministic local fallback.
    }
    const iv = crypto_1.default.randomBytes(12);
    const cipher = crypto_1.default.createCipheriv('aes-256-gcm', FALLBACK_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `aes:${Buffer.concat([iv, tag, encrypted]).toString('base64')}`;
}
function decryptSecret(value) {
    const text = String(value || '');
    if (!text)
        return '';
    try {
        if (text.startsWith('safe:')) {
            return electron_2.safeStorage.decryptString(Buffer.from(text.slice(5), 'base64'));
        }
        if (text.startsWith('aes:')) {
            const raw = Buffer.from(text.slice(4), 'base64');
            const iv = raw.subarray(0, 12);
            const tag = raw.subarray(12, 28);
            const encrypted = raw.subarray(28);
            const decipher = crypto_1.default.createDecipheriv('aes-256-gcm', FALLBACK_KEY, iv);
            decipher.setAuthTag(tag);
            return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
        }
    }
    catch {
        return '';
    }
    return text;
}
function normalizeForStorage(payload, current) {
    const next = { ...payload };
    for (const key of SECRET_KEYS) {
        if (!(key in next))
            continue;
        const value = String(next[key] || '');
        if (!value || value === MASKED_SECRET) {
            delete next[key];
        }
        else {
            next[key] = encryptSecret(value);
        }
    }
    return { ...current, ...next };
}
function normalizeForFrontend(settings) {
    const result = { ...settings };
    for (const key of SECRET_KEYS) {
        if (result[key])
            result[key] = MASKED_SECRET;
    }
    return result;
}
function auditSettingsUpdate(keys) {
    try {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        (0, auditLog_1.logAudit)(db, {
            userId: user?.id || null, branchId: user?.branch_id || null,
            action: 'SETTINGS_UPDATE', tableName: 'app_settings', recordId: 'global',
            newValues: { keys },
        });
    }
    catch {
        // Settings must still save if audit logging is unavailable.
    }
}
function getCloudApiFromSettings() {
    const settings = store.get('app_settings');
    const baseUrl = String(settings?.cloud_api_url || '').trim();
    const apiKey = decryptSecret(settings?.cloud_api_key).trim();
    if (!baseUrl || !apiKey)
        return null;
    const deviceId = store.get('device_id') ?? null;
    return new cloudApi_1.CloudApi({ baseUrl, apiKey, deviceId });
}
function broadcastSettingsUpdated(reason, extra = {}) {
    for (const win of electron_1.BrowserWindow.getAllWindows()) {
        try {
            win.webContents.send('settings:updated', { reason, ...extra });
        }
        catch {
            // ignore
        }
    }
}
// Upload a local app-img:// logo so other devices can load it, then return
// the public URL (or null when the upload isn't possible right now).
async function publishLocalImage(cloud, localUrl) {
    try {
        const fileName = localUrl.replace('app-img://', '');
        const filePath = (0, companyWorkspace_1.getWorkspaceDataPath)('uploads', fileName);
        if (!fs_1.default.existsSync(filePath))
            return null;
        const contentTypes = {
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
            '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
        };
        const contentType = contentTypes[path_1.default.extname(filePath).toLowerCase()];
        if (!contentType)
            return null;
        return await cloud.uploadImage(filePath, fileName, contentType);
    }
    catch (err) {
        console.error('[Settings] Branding image upload failed:', err);
        return null;
    }
}
// Push the company branding to the cloud. Retried by the sync service while
// `branding_push_pending` stays set (e.g. saved while offline).
async function pushBrandingToCloud() {
    const cloud = getCloudApiFromSettings();
    if (!cloud)
        return false;
    const settings = store.get('app_settings') || {};
    const branding = {};
    let localChanged = false;
    for (const key of companyBranding_1.CLOUD_BRANDING_KEYS) {
        let value = settings[key];
        if (typeof value === 'string' && value.startsWith('app-img://')) {
            const publicUrl = await publishLocalImage(cloud, value);
            if (!publicUrl)
                return false; // retry later — image not uploadable right now
            settings[key] = publicUrl;
            value = publicUrl;
            localChanged = true;
        }
        branding[key] = value ?? null;
    }
    if (localChanged)
        store.set('app_settings', settings);
    try {
        await cloud.putBranding(branding);
        store.set('company_branding_synced', JSON.stringify(branding));
        store.delete('branding_push_pending');
        broadcastSettingsUpdated('branding-pushed', { branding });
        return true;
    }
    catch (err) {
        console.error('[Settings] Branding push failed:', err);
        return false;
    }
}
async function refreshBrandingFromCloud() {
    const cloud = getCloudApiFromSettings();
    if (!cloud)
        return { success: false, error: 'Cloud branding is not configured' };
    try {
        const res = await cloud.getBranding();
        const branding = (res.branding || {});
        const current = store.get('app_settings') || {};
        const next = { ...current };
        let changed = false;
        for (const key of companyBranding_1.CLOUD_BRANDING_KEYS) {
            const value = branding[key];
            if (value !== undefined && next[key] !== value) {
                next[key] = value === null ? null : String(value);
                changed = true;
            }
        }
        if (next.business_type === 'supermarket') {
            if (next.allow_negative_stock !== true) {
                next.allow_negative_stock = true;
                changed = true;
            }
            if (next.weighing_scale_barcode !== true) {
                next.weighing_scale_barcode = true;
                changed = true;
            }
            if (next.auto_print_thermal !== true) {
                next.auto_print_thermal = true;
                changed = true;
            }
        }
        if (changed) {
            store.set('app_settings', next);
            store.set('company_branding_synced', JSON.stringify(branding));
            broadcastSettingsUpdated('branding-refreshed', { branding });
        }
        return { success: true, branding };
    }
    catch (err) {
        return { success: false, error: err.message };
    }
}
function ensureSettingsDefaults() {
    const saved = store.get('app_settings') || {};
    const merged = { ...DEFAULTS };
    for (const [k, v] of Object.entries(saved)) {
        if (v !== '' && v !== null && v !== undefined)
            merged[k] = v;
    }
    merged.cloud_api_url = (0, cloudEndpoint_1.canonicalCloudBaseUrl)(merged.cloud_api_url);
    store.set('app_settings', merged);
}
function registerSettingsHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'settings:get', () => {
        {
            const saved = store.get('app_settings') || {};
            const merged = { ...DEFAULTS };
            for (const [k, v] of Object.entries(saved)) {
                if (v !== '' && v !== null && v !== undefined)
                    merged[k] = v;
            }
            return { success: true, data: normalizeForFrontend(merged) };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'settings:update', (_e, payload) => {
        {
            const user = store.get('auth_user');
            const callerPerms = user?.role?.permissions
                || user?.permissions || {};
            if (!callerPerms.all && !callerPerms.settings) {
                return { success: false, error: 'Settings access required' };
            }
            const current = store.get('app_settings') || {};
            for (const key of ['keywords_enabled', 'enforce_unique_codes']) {
                if (key in payload && Boolean(payload[key]) !== (key === 'keywords_enabled' ? current[key] === true : current[key] !== false))
                    throw new Error('Use Search Keywords configuration to change keyword settings');
            }
            if ('bulk_import_v2_enabled' in payload && payload.bulk_import_v2_enabled !== (current.bulk_import_v2_enabled === true) || 'import_limits' in payload && JSON.stringify(payload.import_limits) !== JSON.stringify(current.import_limits))
                throw new Error('Use Bulk Import v2 settings to configure imports');
            if ('supermarket_stock_enabled' in payload && Boolean(payload.supermarket_stock_enabled) !== Boolean(current.supermarket_stock_enabled) && !callerPerms.all)
                throw new Error('Company Admin access required to configure supermarket stock');
            const next = normalizeForStorage(payload, current);
            next.cloud_api_url = (0, cloudEndpoint_1.canonicalCloudBaseUrl)(next.cloud_api_url);
            if (next.business_type === 'supermarket' && current.business_type !== 'supermarket') {
                next.allow_negative_stock = true;
                next.weighing_scale_barcode = true;
                next.auto_print_thermal = true;
            }
            store.set('app_settings', next);
            auditSettingsUpdate(Object.keys(payload));
            // Company Admin branding edits are company-wide: push to the cloud so
            // every activated device picks them up on its next sync.
            const payloadKeys = Object.keys(payload);
            const touchesBranding = payloadKeys.some(k => companyBranding_1.CLOUD_BRANDING_KEYS.includes(k));
            if (touchesBranding) {
                const user = store.get('auth_user');
                const perms = user?.role?.permissions
                    || user?.permissions || {};
                if (perms.all) {
                    store.set('branding_push_pending', true);
                    void pushBrandingToCloud();
                }
            }
            broadcastSettingsUpdated('settings-updated', { keys: payloadKeys });
            return { success: true };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'settings:refreshBranding', async () => {
        {
            const result = await refreshBrandingFromCloud();
            if (!result.success)
                return result;
            return { success: true, data: normalizeForFrontend(store.get('app_settings') || {}) };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'settings:revealSecret', (_e, key) => {
        {
            if (!SECRET_KEYS.has(key))
                return { success: false, error: 'Unsupported secret key' };
            const user = store.get('auth_user');
            const perms = user?.role?.permissions
                || user?.permissions || {};
            if (!perms.all)
                return { success: false, error: 'Company Admin access required' };
            const current = store.get('app_settings') || {};
            return { success: true, data: decryptSecret(current[key]) };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'settings:s3Test', async () => {
        {
            const { testConnection } = await Promise.resolve().then(() => __importStar(require('../services/s3Service')));
            const current = store.get('app_settings') || {};
            const config = {
                bucket: String(current.s3_bucket || ''),
                region: String(current.s3_region || 'us-east-1'),
                accessKey: String(current.s3_access_key || ''),
                secretKey: decryptSecret(current.s3_secret_key),
                endpoint: String(current.s3_endpoint || '') || undefined,
                cdnUrl: String(current.s3_cdn_url || '') || undefined,
            };
            if (!config.bucket || !config.accessKey || !config.secretKey) {
                return { success: false, error: 'Bucket, access key and secret key are required' };
            }
            return await testConnection(config);
        }
    });
}
