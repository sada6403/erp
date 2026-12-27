"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerSalesTeamHandlers = registerSalesTeamHandlers;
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
function requireAdmin() {
    const caller = authUser();
    const perms = caller.role?.permissions || caller.permissions || {};
    if (!caller.id || !perms.all)
        throw new Error('Only Super Admin can manage the sales team');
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
const audit = (caller, action, table, recordId, newValues) => (0, auditLog_1.logAudit)((0, database_1.getDb)(), { userId: caller.id || null, branchId: caller.branch_id || null, action, tableName: table, recordId, newValues });
function registerSalesTeamHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:assignments', async () => {
        requireAdmin();
        return { success: true, data: await getCloud().staffAssignments() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:assign', async (_e, input) => {
        const caller = requireAdmin();
        const body = {
            staff_id: String(input?.staff_id || ''), level_key: String(input?.level_key || ''),
            ...(input?.reports_to_staff_id ? { reports_to_staff_id: String(input.reports_to_staff_id) } : {}),
        };
        const res = await getCloud().staffAssign(body);
        audit(caller, 'SALES_TEAM_ASSIGN', 'staff_assignments', String(res.id ?? body.staff_id), body);
        return { success: true, data: res };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:unassign', async (_e, staffId) => {
        const caller = requireAdmin();
        const res = await getCloud().staffUnassign(String(staffId));
        audit(caller, 'SALES_TEAM_UNASSIGN', 'staff_assignments', String(staffId), { staff_id: String(staffId) });
        return { success: true, data: res };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:overview', async (_e, period) => {
        requireAdmin();
        return { success: true, data: await getCloud().staffOverview(period ? String(period) : undefined) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:targets', async (_e, staffId) => {
        requireAdmin();
        return { success: true, data: (await getCloud().staffTargets(String(staffId))).items };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'salesTeam:setTarget', async (_e, input) => {
        const caller = requireAdmin();
        const body = {
            staff_id: String(input?.staff_id || ''), period: String(input?.period || ''), amount: Number(input?.amount),
            ...(input?.registrations_target !== undefined && input?.registrations_target !== '' && input?.registrations_target !== null ? { registrations_target: Number(input.registrations_target) } : {}),
        };
        const res = await getCloud().staffTargetSet(body);
        audit(caller, 'SALES_TEAM_TARGET_SET', 'staff_targets', String(res.id ?? body.staff_id), body);
        return { success: true, data: res };
    });
}
