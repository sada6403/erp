"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerManagementHandlers = registerManagementHandlers;
const electron_1 = require("electron");
const companyWorkspace_1 = require("../services/companyWorkspace");
const supermarketModule_1 = require("../services/supermarketModule");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
let session = null;
function owner() {
    const settings = (store.get('app_settings') || {});
    const user = (store.get('auth_user') || {});
    if (!(0, supermarketModule_1.usesSupermarketStock)(settings) || !(user.role?.permissions?.all || user.permissions?.all) || !user.id)
        throw new Error('Supermarket Company Admin access required');
    const baseUrl = String(settings.cloud_api_url || '').replace(/\/+$/, '');
    if (!baseUrl)
        throw new Error('Configure the existing Cloud API URL in Settings first');
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        throw new Error('Management requires HTTPS outside localhost');
    return { baseUrl, localUserId: String(user.id) };
}
async function request(resource, body) {
    const who = owner();
    if (!session || session.localUserId !== who.localUserId || session.baseUrl !== who.baseUrl)
        throw new Error('Connect to Management Control first');
    if (!/^[a-z-]+(?:\?[a-zA-Z0-9%=&_.:-]*)?$/.test(resource))
        throw new Error('Invalid management resource');
    const response = await electron_1.net.fetch(`${who.baseUrl}/api/management/${resource}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
    const result = await response.json();
    if (response.status === 401 || response.status === 403)
        session = null;
    return result;
}
function registerManagementHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'management:connect', async (_event, payload) => {
        const who = owner();
        const response = await electron_1.net.fetch(`${who.baseUrl}/api/management/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, platform: 'control', transport: 'bearer' }), signal: AbortSignal.timeout(30000) });
        const result = await response.json();
        if (!result.success || !result.data)
            return { success: false, error: result.error || 'Could not connect' };
        // Cloud authentication must match the current POS account, not another administrator.
        if (result.data.userId !== who.localUserId)
            return { success: false, error: 'Sign in using the same Company Admin account as this POS session' };
        session = { ...who, token: result.data.token };
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'management:read', (_event, resource) => request(resource));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'management:write', (_event, resource, body) => request(resource, body));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'management:disconnect', async () => {
        try {
            return await request('logout', {});
        }
        finally {
            session = null;
        }
    });
}
