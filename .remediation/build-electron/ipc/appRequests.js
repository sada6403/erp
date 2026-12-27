"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerAppRequestHandlers = registerAppRequestHandlers;
const database_1 = require("../database");
const companyWorkspace_1 = require("../services/companyWorkspace");
const cloudApi_1 = require("../services/cloudApi");
const auditLog_1 = require("../services/auditLog");
const ipcHandler_1 = require("./ipcHandler");
const settings_1 = require("./settings");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions || caller.permissions || {};
}
function requireAdmin() {
    const caller = authUser();
    if (!caller.id || !currentPerms(caller).all)
        throw new Error('Only Super Admin can review mobile app requests');
    return caller;
}
function getCloud() {
    const s = store.get('app_settings') || {};
    const baseUrl = String(s.cloud_api_url || '').trim();
    const apiKey = (0, settings_1.decryptSecret)(s.cloud_api_key).trim();
    if (!baseUrl || !apiKey)
        throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)');
    return new cloudApi_1.CloudApi({ baseUrl, apiKey, deviceId: store.get('device_id') ?? null });
}
const actor = (c) => String(c.name || c.email || '') || undefined;
const dataUrl = (img) => `data:${img.contentType};base64,${img.bytes.toString('base64')}`;
/**
 * Cloud customers have no NIC column (privacy decision), and the cloud wipes the NIC 30 days after the decision.
 * So at approval time the POS remembers {customer_id: nic} (persisted) and writes it into the local customer as soon as that
 * row has synced down. Idempotent: only fills an empty NIC; the entry is dropped once applied.
 */
const PENDING_KEY = 'pending_member_nic';
function applyPendingNic(extra = []) {
    const pending = { ...(store.get(PENDING_KEY) || {}) };
    for (const r of extra)
        if (r.status === 'approved' && r.customer_id && r.nic_number)
            pending[String(r.customer_id)] = String(r.nic_number);
    const db = (0, database_1.getDb)();
    let changed = false;
    for (const [customerId, nic] of Object.entries(pending)) {
        const row = db.prepare(`SELECT id FROM customers WHERE id = ?`).get(customerId);
        if (!row)
            continue;
        db.prepare(`UPDATE customers SET nic = ? WHERE id = ? AND (nic IS NULL OR nic = '')`).run(nic, customerId);
        delete pending[customerId];
        changed = true;
    }
    if (changed || extra.length)
        store.set(PENDING_KEY, pending);
}
function rememberNic(customerId, nic) {
    const pending = { ...(store.get(PENDING_KEY) || {}) };
    pending[customerId] = nic;
    store.set(PENDING_KEY, pending);
    // the customer row arrives with the next sync pull (30 s cycle); also applied whenever the screen is opened
    for (const ms of [35000, 70000, 130000])
        setTimeout(() => { try {
            applyPendingNic();
        }
        catch { /* retried on next list */ } }, ms);
}
function registerAppRequestHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'joinRequests:list', async (_e, filters = {}) => {
        requireAdmin();
        const res = await getCloud().joinRequestsList(filters.status ? String(filters.status) : undefined);
        applyPendingNic(res.items);
        return { success: true, data: res.items };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'joinRequests:photo', async (_e, id, side) => {
        requireAdmin();
        return { success: true, data: dataUrl(await getCloud().joinRequestPhoto(String(id), side === 'back' ? 'back' : 'front')) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'joinRequests:decide', async (_e, id, decision, reason) => {
        const caller = requireAdmin();
        if (decision !== 'approve' && decision !== 'reject')
            throw new Error('Invalid decision');
        // read the NIC while the request is still pending (it is wiped from the cloud 30 days after the decision)
        const nic = decision === 'approve'
            ? String(((await getCloud().joinRequestsList('pending')).items.find(r => r.id === id) || {}).nic_number || '')
            : '';
        const res = await getCloud().joinRequestDecide(String(id), { decision, reason: reason ? String(reason).slice(0, 300) : undefined, decided_by: actor(caller) });
        if (decision === 'approve' && nic && typeof res.customer_id === 'string')
            rememberNic(res.customer_id, nic);
        (0, auditLog_1.logAudit)((0, database_1.getDb)(), {
            userId: caller.id || null, branchId: caller.branch_id || null,
            action: decision === 'approve' ? 'APP_JOIN_APPROVED' : 'APP_JOIN_REJECTED', tableName: 'smartbuy_join_requests', recordId: String(id),
            newValues: { decision, member_id: res.member_id ?? null },
        });
        return { success: true, data: res };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'paymentSlips:list', async (_e, filters = {}) => {
        requireAdmin();
        const res = await getCloud().paymentSlipsList(filters.status ? String(filters.status) : undefined);
        return { success: true, data: res.items };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'paymentSlips:image', async (_e, id) => {
        requireAdmin();
        return { success: true, data: dataUrl(await getCloud().paymentSlipImage(String(id))) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'paymentSlips:decide', async (_e, id, decision, reason) => {
        const caller = requireAdmin();
        if (decision !== 'verify' && decision !== 'reject')
            throw new Error('Invalid decision');
        const res = await getCloud().paymentSlipDecide(String(id), { decision, reason: reason ? String(reason).slice(0, 300) : undefined, reviewed_by: actor(caller) });
        (0, auditLog_1.logAudit)((0, database_1.getDb)(), {
            userId: caller.id || null, branchId: caller.branch_id || null,
            action: decision === 'verify' ? 'APP_SLIP_VERIFIED' : 'APP_SLIP_REJECTED', tableName: 'order_payment_slips', recordId: String(id),
            newValues: { decision },
        });
        return { success: true, data: res };
    });
}
