"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerAuthHandlers = registerAuthHandlers;
const database_1 = require("../database");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const loginIdentity_1 = require("../services/loginIdentity");
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const companyWorkspace_1 = require("../services/companyWorkspace");
const crypto_1 = __importDefault(require("crypto"));
const emailService_1 = require("../services/emailService");
const totpService_1 = require("../services/totpService");
const settings_1 = require("./settings");
const syncQueue_1 = require("../services/syncQueue");
const syncService_1 = require("../services/syncService");
const auditLog_1 = require("../services/auditLog");
const licenseService_1 = require("../services/licenseService");
const pinPolicy_1 = require("../services/pinPolicy");
const ipcHandler_1 = require("./ipcHandler");
const cloudApi_1 = require("../services/cloudApi");
const store = (0, companyWorkspace_1.createCompanyStore)();
// In-memory OTP store — intentionally cleared on app restart
const otpStore = new Map();
function getJwtSecret() {
    let secret = store.get('jwt_secret');
    if (!secret) {
        secret = crypto_1.default.randomBytes(64).toString('hex');
        store.set('jwt_secret', secret);
    }
    return secret;
}
const JWT_SECRET = getJwtSecret();
function readPermissions(user) {
    try {
        const roleObj = user.role;
        const raw = user.role_permissions ?? user.permissions ?? roleObj?.permissions ?? {};
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
    }
    catch {
        return {};
    }
}
function resolveSessionScope(user) {
    const roleObj = user.role;
    const roleName = String(user.role_name || roleObj?.name || '').trim().toLowerCase();
    if (String(user.role_id || roleObj?.id || '') === 'management-web-only' || roleName === 'management web only')
        throw new Error('This account is restricted to its assigned management platform');
    // roles.session_scope is the stable identifier for restricted-portal roles
    // (replaces matching on the role's display name, which breaks silently if
    // the role gets renamed). Falls back to the legacy name match only for
    // roles created before this column existed.
    const sessionScope = String(user.role_session_scope || roleObj?.session_scope || '').trim();
    const branchId = user.branch_id ? String(user.branch_id) : null;
    const isOwner = roleName === 'company admin' || roleName === 'owner' || roleName === 'super admin'
        || Boolean((readPermissions(user)).all);
    const isBranchManager = roleName === 'branch manager';
    const isCashier = roleName === 'cashier';
    const isSmartBuyManager = sessionScope === 'smartBuy' || (!sessionScope && roleName === 'smart buy manager');
    const isAgent = sessionScope === 'agent';
    if (isOwner) {
        return { portal: 'admin', scope: { level: 'owner', branchId: null, subBranchId: null } };
    }
    if (isBranchManager) {
        if (!branchId)
            throw new Error('Branch Manager account must be assigned to a branch before login');
        return { portal: 'admin', scope: { level: 'branch', branchId, subBranchId: null } };
    }
    if (isAgent) {
        const db = (0, database_1.getDb)();
        const agent = db.prepare('SELECT id, branch_id, status FROM agents WHERE user_id = ?').get(user.id);
        if (!agent)
            throw new Error('This account has no linked Agent profile. Contact your administrator.');
        if (agent.status !== 'active')
            throw new Error('Agent profile is inactive.');
        if (!agent.branch_id)
            throw new Error('Agent profile must be assigned to a branch before login');
        return { portal: 'admin', scope: { level: 'agent', branchId: agent.branch_id, subBranchId: null, agentId: agent.id } };
    }
    if (isSmartBuyManager) {
        if (!branchId)
            throw new Error('Smart Buy Manager account must be assigned to a branch before login');
        return { portal: 'admin', scope: { level: 'smartBuy', branchId, subBranchId: null } };
    }
    if (isCashier) {
        if (!branchId)
            throw new Error('Cashier account must be assigned to a branch before login');
        return { portal: 'pos', scope: { level: 'subBranch', branchId, subBranchId: branchId } };
    }
    if (!branchId) {
        throw new Error('Account must be assigned to a branch before login');
    }
    return { portal: 'pos', scope: { level: 'subBranch', branchId, subBranchId: branchId } };
}
function resolveSessionMeta(user) {
    const roleObj = user.role;
    const permissions = readPermissions(user);
    const enabledFeatures = Object.entries(permissions)
        .filter(([, value]) => Boolean(value))
        .map(([key]) => key);
    const cachedLicense = (0, licenseService_1.getCachedLicense)();
    return {
        enabledModules: (0, licenseService_1.getEnabledModules)() ?? cachedLicense?.modules ?? [],
        enabledFeatures,
        limits: {
            maxUsers: (0, licenseService_1.getMaxUsers)(),
            maxBranches: (0, licenseService_1.getMaxBranches)(),
        },
        licenseId: store.get('device_license_key')
            ?? store.get('device_company_key')
            ?? null,
        deviceId: store.get('device_id') ?? null,
        permissions,
    };
}
function buildAuthUserPayload(user, company) {
    const { portal, scope } = resolveSessionScope(user);
    const meta = resolveSessionMeta(user);
    const roleObj = user.role;
    return {
        id: String(user.id),
        name: String(user.name || ''),
        email: String(user.email || ''),
        login_id: String(user.login_id || ''),
        company_id: company?.id ?? null,
        portal,
        role_id: user.role_id ? String(user.role_id) : undefined,
        role: {
            id: String(user.role_id || ''),
            name: String(user.role_name || roleObj?.name || 'User'),
            permissions: meta.permissions,
            created_at: '',
        },
        branch: user.branch_id ? { id: String(user.branch_id), name: String(user.branch_name || ''), is_active: true, created_at: '', updated_at: '' } : undefined,
        branch_id: user.branch_id ? String(user.branch_id) : null,
        sub_branch_id: null,
        permissions: meta.permissions,
        enabledModules: meta.enabledModules,
        enabledFeatures: meta.enabledFeatures,
        limits: meta.limits,
        licenseId: meta.licenseId,
        deviceId: meta.deviceId,
        scope,
        company: company ? { id: company.id, name: company.name, slug: company.slug } : undefined,
        business_type: String((store.get('app_settings') || {}).business_type || 'retail'),
    };
}
function loadCurrentAuthUser(userId) {
    const db = (0, database_1.getDb)();
    return db.prepare(`
      SELECT u.*, r.name as role_name, r.permissions as role_permissions, r.session_scope as role_session_scope,
             b.name as branch_name
      FROM users u
      LEFT JOIN roles r ON r.id = u.role_id
      LEFT JOIN branches b ON b.id = u.branch_id
      WHERE u.id = ?
      LIMIT 1
    `).get(userId);
}
function getCloudApi() {
    const appSettings = store.get('app_settings') || {};
    const apiUrl = String(appSettings.cloud_api_url || '').trim();
    const apiKey = (0, settings_1.decryptSecret)(appSettings.cloud_api_key).trim();
    if (!apiUrl || !apiKey)
        return null;
    const deviceId = store.get('device_id') ?? null;
    return new cloudApi_1.CloudApi({ baseUrl: apiUrl, apiKey, deviceId });
}
// Best-effort: tells the backend a support session has ended so it's
// audited and the token can never be reused, then always clears local
// state regardless of whether the network call succeeded (a device that
// goes offline mid-session must still be able to log itself out).
async function endSupportSessionIfAny(userId) {
    const supportSession = store.get('support_session');
    if (!supportSession)
        return;
    const cloud = getCloudApi();
    if (cloud) {
        try {
            await cloud.endSupportSession(supportSession.id);
        }
        catch {
            // offline or unreachable — local cleanup still proceeds below
        }
    }
    const db = (0, database_1.getDb)();
    (0, auditLog_1.logAudit)(db, { userId: userId ?? null, action: 'SUPPORT_SESSION_ENDED', newValues: { session_id: supportSession.id } });
    store.delete('support_session');
}
function registerAuthHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:loginOptions', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const branchId = String(payload?.branch_id || '').trim();
        const users = branchId
            ? db.prepare(`
            SELECT u.id, u.name, u.email, u.pin, u.pin_hash, u.branch_id, r.name as role_name
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.is_active = 1 AND (u.branch_id = ? OR u.branch_id IS NULL)
          `).all(branchId)
            : db.prepare(`
            SELECT u.id, u.name, u.email, u.pin, u.pin_hash, u.branch_id, r.name as role_name
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.is_active = 1
          `).all();
        const pinUsers = users.filter(user => String(user.pin || '').trim().length > 0 ||
            String(user.pin_hash || '').trim().length > 0);
        const admin = users.find(user => {
            const roleName = String(user.role_name || '').toLowerCase();
            const email = String(user.email || '').toLowerCase();
            return roleName.includes('admin') || email.includes('admin');
        }) || users[0];
        return {
            success: true,
            data: {
                users: users.length,
                pin_users: pinUsers.length,
                admin_email: admin?.email ? String(admin.email) : '',
            },
        };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:login', async (_e, { email, identifier, password }) => {
        const db = (0, database_1.getDb)();
        if ((0, loginIdentity_1.hasLoginIds)(db))
            (0, loginIdentity_1.backfillLoginIds)(db);
        const normalizedEmail = String(identifier || email || '').trim().toLowerCase();
        const findLocalUser = () => db.prepare(`
          SELECT u.*, r.name as role_name, r.permissions as role_permissions, r.session_scope as role_session_scope,
                 b.name as branch_name
          FROM users u
          LEFT JOIN roles r ON r.id = u.role_id
          LEFT JOIN branches b ON b.id = u.branch_id
          WHERE (LOWER(TRIM(u.email)) = ? OR LOWER(u.login_id) = ?)
        `).get(normalizedEmail, normalizedEmail);
        let user = findLocalUser();
        let repairAttempted = false;
        const repairFromCloud = async () => {
            if (repairAttempted)
                return false;
            repairAttempted = true;
            const repaired = await (0, syncService_1.getSyncService)().repairLoginUser(normalizedEmail, String(password || ''));
            if (repaired)
                user = findLocalUser();
            return repaired;
        };
        if (!user) {
            await repairFromCloud();
            if (!user) {
                (0, auditLog_1.logAudit)(db, { action: 'LOGIN_FAILED', newValues: { email: normalizedEmail, reason: 'User not found locally or in cloud' } });
                return { success: false, error: 'Invalid credentials' };
            }
        }
        // Check account active
        if (!user.is_active) {
            await repairFromCloud();
            if (!user?.is_active)
                return { success: false, error: 'Account is disabled. Contact your administrator.' };
        }
        // Check account lockout
        if (user.locked_until) {
            const lockedUntil = new Date(user.locked_until);
            if (lockedUntil > new Date()) {
                const mins = Math.ceil((lockedUntil.getTime() - Date.now()) / 60000);
                return { success: false, error: `Account locked. Try again in ${mins} minute(s).` };
            }
            // Lock expired — reset
            db.prepare(`UPDATE users SET login_attempts=0, locked_until=NULL WHERE id=?`).run(user.id);
        }
        if (!user.password_hash) {
            await repairFromCloud();
            if (!user?.password_hash) {
                return { success: false, error: 'Password is not set for this account. Ask admin to set a password or PIN.' };
            }
        }
        let valid = await bcryptjs_1.default.compare(String(password || ''), user.password_hash);
        if (!valid && await repairFromCloud() && user?.password_hash) {
            valid = await bcryptjs_1.default.compare(String(password || ''), user.password_hash);
        }
        if (!valid) {
            const attempts = (Number(user.login_attempts) || 0) + 1;
            const locked = attempts >= 5;
            db.prepare(`UPDATE users SET login_attempts=?, locked_until=? WHERE id=?`)
                .run(attempts, locked ? new Date(Date.now() + 15 * 60000).toISOString() : null, user.id);
            (0, auditLog_1.logAudit)(db, {
                userId: user.id, branchId: user.branch_id,
                action: 'LOGIN_FAILED', newValues: { attempts, locked },
            });
            if (locked)
                return { success: false, error: 'Too many failed attempts. Account locked for 15 minutes.' };
            return { success: false, error: `Invalid credentials. ${5 - attempts} attempt(s) remaining.` };
        }
        // Reset failed attempts on success
        db.prepare(`UPDATE users SET login_attempts=0, locked_until=NULL WHERE id=?`).run(user.id);
        // Check 2FA
        if (user.two_factor_enabled && user.two_factor_secret) {
            const tempToken = jsonwebtoken_1.default.sign({ userId: user.id, type: '2fa_pending' }, JWT_SECRET, { expiresIn: '5m' });
            return { success: true, requiresTwoFactor: true, tempToken };
        }
        // Check force password change
        if (user.force_password_change) {
            const tempToken = jsonwebtoken_1.default.sign({ userId: user.id, type: 'force_pw_change' }, JWT_SECRET, { expiresIn: '15m' });
            return { success: true, requiresPasswordChange: true, tempToken, userName: user.name };
        }
        // Update last login
        db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
        // Audit log
        (0, auditLog_1.logAudit)(db, { userId: user.id, branchId: user.branch_id, action: 'LOGIN' });
        const payload = buildAuthUserPayload(user);
        const token = jsonwebtoken_1.default.sign(payload, JWT_SECRET, { expiresIn: '12h' });
        store.set('auth_token', token);
        store.set('auth_user', payload);
        return { success: true, data: { user: payload, token } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:pinLogin', async (_e, { pin, branch_id }) => {
        const db = (0, database_1.getDb)();
        // A PIN is only meaningful scoped to one branch — matching it against
        // every branch's users system-wide would let the same PIN value log in
        // as a different user on a different branch. The terminal branch is
        // always selected before PIN entry in the UI (LoginPage.tsx), so this
        // is never a legitimate empty case.
        if (!branch_id) {
            return { success: false, error: 'Select a branch before entering a PIN' };
        }
        // PIN login is for staff/cashier roles only — admin-type accounts are
        // excluded from the candidate set entirely (not just rejected after a
        // match), so an admin's PIN — if one somehow exists on an old row —
        // can never be used to sign in here.
        const users = db.prepare(`
        SELECT u.*, r.name as role_name, r.permissions as role_permissions, r.session_scope as role_session_scope,
               b.name as branch_name
        FROM users u
        LEFT JOIN roles r ON r.id = u.role_id
        LEFT JOIN branches b ON b.id = u.branch_id
        WHERE u.is_active = 1 AND u.branch_id = ?
      `).all(branch_id).filter(u => !(0, pinPolicy_1.isAdminTypeRole)(readPermissions(u)));
        let matchedUser;
        for (const u of users) {
            if (u.pin_hash) {
                const match = await bcryptjs_1.default.compare(String(pin), String(u.pin_hash));
                if (match) {
                    matchedUser = u;
                    break;
                }
            }
            else if (u.pin && String(u.pin).trim() === String(pin).trim()) {
                // Legacy plaintext PIN — accept once, then upgrade to a hash and
                // sync it so the PIN starts working on the company's other devices.
                const upgraded = await bcryptjs_1.default.hash(String(pin).trim(), 10);
                db.prepare(`UPDATE users SET pin_hash=?, pin=NULL, updated_at=datetime('now') WHERE id=?`)
                    .run(upgraded, u.id);
                await (0, syncQueue_1.enqueueUserRow)(String(u.id));
                u.pin_hash = upgraded;
                matchedUser = u;
                break;
            }
        }
        if (!matchedUser) {
            // PIN lookup doesn't identify a single target user in advance (unlike
            // email/password login), so per-user lockout doesn't apply the same
            // way — log the failed attempt against the branch instead, never the
            // PIN value itself.
            (0, auditLog_1.logAudit)(db, { branchId: String(branch_id), action: 'PIN_LOGIN_FAILED' });
            return { success: false, error: 'Invalid PIN' };
        }
        const user = matchedUser;
        const payload = buildAuthUserPayload(user);
        const token = jsonwebtoken_1.default.sign(payload, JWT_SECRET, { expiresIn: '12h' });
        store.set('auth_token', token);
        store.set('auth_user', payload);
        return { success: true, data: { user: payload, token } };
    });
    ipcMain.handle('auth:whoami', async () => {
        const user = store.get('auth_user');
        const token = store.get('auth_token');
        if (!token || !user)
            return { success: true, data: null };
        // Local clock check for an active support session (Issue 33) — the
        // JWT's own `exp` (set to the same deadline at redemption time) would
        // already reject a stale token below, but checking here first gives a
        // clean forced-logout instead of falling through to the generic
        // "invalid token" catch. A second, clock-independent check runs from
        // SyncService against the server (see reconcileSupportSession).
        const supportSession = store.get('support_session');
        if (supportSession && new Date(supportSession.expiresAt) <= new Date()) {
            await endSupportSessionIfAny(user.id);
            store.delete('auth_token');
            store.delete('auth_user');
            return { success: true, data: null };
        }
        try {
            const decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
            // Migrate old sessions where role was stored as a plain string
            if (typeof user.role === 'string') {
                store.delete('auth_token');
                store.delete('auth_user');
                return { success: true, data: null }; // force re-login
            }
            const fresh = decoded?.id ? loadCurrentAuthUser(decoded.id) : undefined;
            if (!fresh || !fresh.is_active) {
                store.delete('auth_token');
                store.delete('auth_user');
                return { success: true, data: null };
            }
            const payload = buildAuthUserPayload(fresh);
            if (supportSession) {
                payload.isSupportSession = true;
                payload.supportSessionId = supportSession.id;
                payload.supportSessionExpiresAt = supportSession.expiresAt;
            }
            store.set('auth_user', payload);
            return { success: true, data: payload };
        }
        catch {
            store.delete('auth_token');
            store.delete('auth_user');
            return { success: true, data: null };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:logout', async () => {
        const user = store.get('auth_user');
        await endSupportSessionIfAny(user?.id);
        store.delete('auth_token');
        store.delete('auth_user');
        return { success: true };
    });
    // ── Emergency support access (Issue 33) ────────────────────────────────
    // Redeems a single-use, time-boxed token generated by a Super Admin from
    // the portal. Requires connectivity — there is no offline bypass. Logs
    // the redeemed user in via the SAME local session shape as a normal
    // login, tagged with isSupportSession/supportSessionExpiresAt so the UI
    // can show a persistent banner and the local JWT's own expiry matches the
    // token's remaining validity (defense in depth independent of the
    // electron-store flag).
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:redeemSupportToken', async (_e, { token }) => {
        const cloud = getCloudApi();
        if (!cloud) {
            return { success: false, error: 'This device is not connected to the cloud — support access requires an internet connection.' };
        }
        const deviceId = store.get('device_id') ?? null;
        let result;
        try {
            result = await cloud.redeemSupportToken(String(token || '').trim(), deviceId);
        }
        catch (err) {
            return { success: false, error: err.message || 'Unable to reach the cloud — check your internet connection.' };
        }
        if (!result.success || !result.user || !result.session_id || !result.expires_at) {
            return { success: false, error: result.error || 'Invalid support token' };
        }
        const localUser = loadCurrentAuthUser(result.user.id);
        if (!localUser) {
            return { success: false, error: 'This device has not synced this company’s admin account yet. Sync the device, then try again.' };
        }
        if (!localUser.is_active) {
            return { success: false, error: 'The Company Admin account on this device is inactive.' };
        }
        const payload = buildAuthUserPayload(localUser);
        payload.isSupportSession = true;
        payload.supportSessionId = result.session_id;
        payload.supportSessionExpiresAt = result.expires_at;
        const ttlSeconds = Math.max(1, Math.floor((new Date(result.expires_at).getTime() - Date.now()) / 1000));
        const token_ = jsonwebtoken_1.default.sign(payload, JWT_SECRET, { expiresIn: ttlSeconds });
        store.set('auth_token', token_);
        store.set('auth_user', payload);
        store.set('support_session', { id: result.session_id, expiresAt: result.expires_at });
        const db = (0, database_1.getDb)();
        (0, auditLog_1.logAudit)(db, {
            userId: localUser.id, branchId: localUser.branch_id,
            action: 'SUPPORT_SESSION_REDEEMED', newValues: { session_id: result.session_id, expires_at: result.expires_at },
        });
        return { success: true, data: { user: payload, token: token_ } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:endSupportSession', async () => {
        const user = store.get('auth_user');
        await endSupportSessionIfAny(user?.id);
        store.delete('auth_token');
        store.delete('auth_user');
        return { success: true };
    });
    // ── 2FA: verify OTP after password login ─────────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:2fa:verify', async (_e, { tempToken, otp }) => {
        const decoded = jsonwebtoken_1.default.verify(tempToken, JWT_SECRET);
        if (decoded.type !== '2fa_pending')
            return { success: false, error: 'Invalid token' };
        const db = (0, database_1.getDb)();
        const user = db.prepare(`
        SELECT u.*, r.name as role_name, r.permissions as role_permissions, r.session_scope as role_session_scope, b.name as branch_name
        FROM users u
        LEFT JOIN roles r ON r.id = u.role_id
        LEFT JOIN branches b ON b.id = u.branch_id
        WHERE u.id = ? AND u.is_active = 1
      `).get(decoded.userId);
        if (!user)
            return { success: false, error: 'User not found' };
        if (!(0, totpService_1.verifyTOTP)(user.two_factor_secret, otp)) {
            return { success: false, error: 'Invalid authentication code' };
        }
        db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
        (0, auditLog_1.logAudit)(db, { userId: user.id, branchId: user.branch_id, action: 'LOGIN_2FA' });
        const payload = buildAuthUserPayload(user);
        const token = jsonwebtoken_1.default.sign(payload, JWT_SECRET, { expiresIn: '12h' });
        store.set('auth_token', token);
        store.set('auth_user', payload);
        return { success: true, data: { user: payload, token } };
    });
    // ── 2FA: setup — generate secret + QR code ───────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:2fa:setup', async (_e, { userId }) => {
        const db = (0, database_1.getDb)();
        const user = db.prepare(`SELECT email FROM users WHERE id = ?`).get(userId);
        if (!user)
            return { success: false, error: 'User not found' };
        const secret = (0, totpService_1.generateSecret)();
        const qrDataUrl = await (0, totpService_1.generateQrDataUrl)(secret, user.email);
        // Store temp secret but do NOT enable yet (user must confirm)
        db.prepare(`UPDATE users SET two_factor_secret = ? WHERE id = ?`).run(secret, userId);
        return { success: true, data: { secret, qrDataUrl } };
    });
    // ── 2FA: confirm — verify OTP to activate 2FA ────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:2fa:confirm', async (_e, { userId, otp }) => {
        const db = (0, database_1.getDb)();
        const user = db.prepare(`SELECT two_factor_secret FROM users WHERE id = ?`).get(userId);
        if (!user?.two_factor_secret)
            return { success: false, error: 'Setup not started — call auth:2fa:setup first' };
        if (!(0, totpService_1.verifyTOTP)(user.two_factor_secret, otp)) {
            return { success: false, error: 'Invalid code — please try again' };
        }
        db.prepare(`UPDATE users SET two_factor_enabled = 1 WHERE id = ?`).run(userId);
        (0, auditLog_1.logAudit)(db, { userId, action: '2FA_ENABLED' });
        return { success: true };
    });
    // ── 2FA: disable ─────────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:2fa:disable', async (_e, { userId, otp }) => {
        const db = (0, database_1.getDb)();
        const user = db.prepare(`SELECT two_factor_secret, two_factor_enabled FROM users WHERE id = ?`).get(userId);
        if (!user)
            return { success: false, error: 'User not found' };
        if (!user.two_factor_enabled)
            return { success: false, error: '2FA is not enabled' };
        if (!(0, totpService_1.verifyTOTP)(user.two_factor_secret, otp)) {
            return { success: false, error: 'Invalid code' };
        }
        db.prepare(`UPDATE users SET two_factor_enabled = 0, two_factor_secret = NULL WHERE id = ?`).run(userId);
        (0, auditLog_1.logAudit)(db, { userId, action: '2FA_DISABLED' });
        return { success: true };
    });
    // ── 2FA: status ──────────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:2fa:status', async (_e, { userId }) => {
        const db = (0, database_1.getDb)();
        const user = db.prepare(`SELECT two_factor_enabled FROM users WHERE id = ?`).get(userId);
        return { success: true, data: { enabled: Boolean(user?.two_factor_enabled) } };
    });
    // ── Forgot password: generate OTP and send via email if SMTP configured ───
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:forgotPassword', async (_e, { email }) => {
        const db = (0, database_1.getDb)();
        const targetEmail = email.toLowerCase().trim();
        try {
            const cloud = getCloudApi();
            if (cloud) {
                const response = await cloud.requestPasswordReset(targetEmail);
                if (response.success)
                    return { success: true, linkRequested: true };
            }
        }
        catch { /* Local OTP/admin reset remains available offline. */ }
        const user = db.prepare(`SELECT id, name, email FROM users WHERE LOWER(email) = ? AND is_active = 1`).get(targetEmail);
        if (!user) {
            // Don't reveal whether this email exists — return generic success.
            return { success: true, sent: false, noSmtp: true };
        }
        const otp = String(Math.floor(100000 + Math.random() * 900000));
        otpStore.set(targetEmail, {
            otp,
            expires: Date.now() + 10 * 60 * 1000,
            userId: user.id,
        });
        // Pull latest company SMTP settings from cloud if local settings are missing/disabled
        const currentSettings = store.get('app_settings') || {};
        if (!currentSettings.smtp_host || !currentSettings.email_enabled) {
            try {
                await (0, syncService_1.getSyncService)().pullLatestBranding();
            }
            catch {
                // Keep local fallback if offline
            }
        }
        const mailRes = await (0, emailService_1.sendEmail)({
            to: targetEmail,
            subject: 'Password Reset Code — Enterprise POS',
            html: `
          <div style="font-family:sans-serif;max-width:480px;margin:auto">
            <h2 style="color:#4f46e5">Password Reset Request</h2>
            <p>Hello <strong>${user.name}</strong>,</p>
            <p>Your password reset code is:</p>
            <div style="font-size:36px;font-weight:bold;letter-spacing:10px;padding:20px;background:#f1f5f9;border-radius:8px;text-align:center;color:#1e293b">
              ${otp}
            </div>
            <p style="color:#64748b;font-size:13px">This code expires in 10 minutes. If you did not request this, contact your administrator.</p>
          </div>`,
            text: `Your Enterprise POS password reset code is: ${otp}\nExpires in 10 minutes.`,
        });
        if (mailRes.success) {
            (0, auditLog_1.logAudit)(db, { userId: user.id, action: 'PASSWORD_RESET_OTP_SENT', newValues: { email: targetEmail } });
            return { success: true, sent: true };
        }
        if (mailRes.error?.includes('not enabled') || mailRes.error?.includes('not configured')) {
            return { success: true, sent: false, noSmtp: true };
        }
        return { success: false, error: mailRes.error || 'Failed to send reset email' };
    });
    // ── Reset password using OTP ──────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:resetWithOtp', async (_e, { email, otp, newPassword }) => {
        const key = email.toLowerCase().trim();
        const entry = otpStore.get(key);
        if (!entry)
            return { success: false, error: 'No reset request found. Please request a new code.' };
        if (Date.now() > entry.expires) {
            otpStore.delete(key);
            return { success: false, error: 'Code has expired. Please request a new one.' };
        }
        if (entry.otp !== otp.trim())
            return { success: false, error: 'Invalid code. Please try again.' };
        if (!newPassword || newPassword.length < 8)
            return { success: false, error: 'Password must be at least 8 characters.' };
        const db = (0, database_1.getDb)();
        const hash = await bcryptjs_1.default.hash(newPassword, 10);
        db.prepare(`
        UPDATE users SET password_hash=?, force_password_change=0,
          login_attempts=0, locked_until=NULL, updated_at=datetime('now')
        WHERE id=?
      `).run(hash, entry.userId);
        (0, auditLog_1.logAudit)(db, { userId: entry.userId, action: 'PASSWORD_RESET_OTP' });
        await (0, syncQueue_1.enqueueUserRow)(entry.userId);
        otpStore.delete(key);
        return { success: true };
    });
    // ── Change own password (requires current password) ───────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:changePassword', async (_e, { userId, currentPassword, newPassword }) => {
        const session = store.get('auth_user');
        const sessionUserId = String(session?.id || '');
        if (!sessionUserId)
            return { success: false, error: 'Authentication required' };
        if (userId && String(userId) !== sessionUserId) {
            return { success: false, error: 'You can only change your own password' };
        }
        const db = (0, database_1.getDb)();
        const user = db.prepare(`SELECT id, password_hash, branch_id FROM users WHERE id = ? AND is_active = 1`).get(sessionUserId);
        if (!user)
            return { success: false, error: 'User not found' };
        const valid = await bcryptjs_1.default.compare(currentPassword, user.password_hash);
        if (!valid)
            return { success: false, error: 'Current password is incorrect' };
        if (newPassword.length < 8)
            return { success: false, error: 'Password must be at least 8 characters' };
        const hash = await bcryptjs_1.default.hash(newPassword, 10);
        db.prepare(`UPDATE users SET password_hash=?, force_password_change=0, updated_at=datetime('now') WHERE id=?`).run(hash, sessionUserId);
        (0, auditLog_1.logAudit)(db, { userId: sessionUserId, branchId: user.branch_id, action: 'PASSWORD_CHANGED' });
        await (0, syncQueue_1.enqueueUserRow)(sessionUserId);
        return { success: true };
    });
    // ── Complete forced password change (uses tempToken from login) ───────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'auth:completeForcePasswordChange', async (_e, { tempToken, newPassword }) => {
        const decoded = jsonwebtoken_1.default.verify(tempToken, JWT_SECRET);
        if (decoded.type !== 'force_pw_change')
            return { success: false, error: 'Invalid token' };
        if (newPassword.length < 8)
            return { success: false, error: 'Password must be at least 8 characters' };
        const db = (0, database_1.getDb)();
        const user = db.prepare(`
        SELECT u.*, r.name as role_name, r.permissions as role_permissions, r.session_scope as role_session_scope, b.name as branch_name
        FROM users u LEFT JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id
        WHERE u.id = ? AND u.is_active = 1
      `).get(decoded.userId);
        if (!user)
            return { success: false, error: 'User not found' };
        const hash = await bcryptjs_1.default.hash(newPassword, 10);
        db.prepare(`UPDATE users SET password_hash=?, force_password_change=0, last_login_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(hash, decoded.userId);
        (0, auditLog_1.logAudit)(db, { userId: decoded.userId, branchId: user.branch_id, action: 'PASSWORD_CHANGED' });
        await (0, syncQueue_1.enqueueUserRow)(decoded.userId);
        const payload = buildAuthUserPayload(user);
        const token = jsonwebtoken_1.default.sign(payload, JWT_SECRET, { expiresIn: '12h' });
        store.set('auth_token', token);
        store.set('auth_user', payload);
        return { success: true, data: { user: payload, token } };
    });
}
