"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerRegionHandlers = registerRegionHandlers;
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
function canManageLocations(perms) {
    return Boolean(perms.all || perms.employees);
}
// Zones and Regions — supporting master data for Agent Management's Role &
// Location section (spec: Zone is the broader grouping, e.g. "Jaffna";
// Region the narrower one within it, e.g. "Vaddukoddai"). Deliberately
// simple, mirroring `branches`' shape: list/create/update only, no delete —
// deactivate via is_active instead, so an existing agent's region_id never
// dangles.
function registerRegionHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'zones:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const where = filters.includeInactive ? '' : 'WHERE is_active = 1';
        return { success: true, data: db.prepare(`SELECT * FROM zones ${where} ORDER BY name`).all() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'zones:create', async (_e, p) => {
        const perms = currentPerms();
        if (!canManageLocations(perms))
            return { success: false, error: 'Employee management access required' };
        const name = String(p.name || '').trim();
        if (!name)
            return { success: false, error: 'Zone name is required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const id = crypto_1.default.randomUUID();
        const row = { id, name, code: p.code ? String(p.code).trim() : null, is_active: 1 };
        db.prepare(`INSERT INTO zones (id, name, code, is_active) VALUES (@id, @name, @code, @is_active)`).run(row);
        await (0, syncQueue_1.enqueuSync)('zones', id, 'INSERT', row);
        (0, auditLog_1.logAudit)(db, { userId: caller.id || null, action: 'ZONE_CREATED', tableName: 'zones', recordId: id, newValues: { name } });
        return { success: true, data: { id } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'zones:update', async (_e, id, p) => {
        const perms = currentPerms();
        if (!canManageLocations(perms))
            return { success: false, error: 'Employee management access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const existing = db.prepare('SELECT id FROM zones WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Zone not found' };
        const update = {};
        if (p.name !== undefined)
            update.name = String(p.name || '').trim();
        if (p.code !== undefined)
            update.code = p.code ? String(p.code).trim() : null;
        if (p.is_active !== undefined)
            update.is_active = p.is_active ? 1 : 0;
        if (update.name === '')
            return { success: false, error: 'Zone name is required' };
        const fields = Object.keys(update).map(k => `${k} = @${k}`).join(', ');
        if (fields)
            db.prepare(`UPDATE zones SET ${fields}, updated_at = datetime('now') WHERE id = @id`).run({ ...update, id });
        await (0, syncQueue_1.enqueuSync)('zones', id, 'UPDATE', { id, ...update });
        (0, auditLog_1.logAudit)(db, { userId: caller.id || null, action: 'ZONE_UPDATED', tableName: 'zones', recordId: id, newValues: update });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'regions:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const conditions = [];
        const params = [];
        if (!filters.includeInactive)
            conditions.push('r.is_active = 1');
        if (filters.zoneId) {
            conditions.push('r.zone_id = ?');
            params.push(filters.zoneId);
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const rows = db.prepare(`
      SELECT r.*, z.name as zone_name
      FROM regions r
      LEFT JOIN zones z ON z.id = r.zone_id
      ${where}
      ORDER BY z.name, r.name
    `).all(...params);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'regions:create', async (_e, p) => {
        const perms = currentPerms();
        if (!perms.all)
            return { success: false, error: 'Company Admin access required' };
        const name = String(p.name || '').trim();
        if (!name)
            return { success: false, error: 'Region name is required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        if (p.zone_id) {
            const zone = db.prepare('SELECT id FROM zones WHERE id = ?').get(p.zone_id);
            if (!zone)
                return { success: false, error: 'Selected zone not found' };
        }
        const id = crypto_1.default.randomUUID();
        const row = { id, name, code: p.code ? String(p.code).trim() : null, zone_id: p.zone_id || null, is_active: 1 };
        db.prepare(`INSERT INTO regions (id, name, code, zone_id, is_active) VALUES (@id, @name, @code, @zone_id, @is_active)`).run(row);
        await (0, syncQueue_1.enqueuSync)('regions', id, 'INSERT', row);
        (0, auditLog_1.logAudit)(db, { userId: caller.id || null, action: 'REGION_CREATED', tableName: 'regions', recordId: id, newValues: { name } });
        return { success: true, data: { id } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'regions:update', async (_e, id, p) => {
        const perms = currentPerms();
        if (!perms.all)
            return { success: false, error: 'Company Admin access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const existing = db.prepare('SELECT id FROM regions WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Region not found' };
        const update = {};
        if (p.name !== undefined)
            update.name = String(p.name || '').trim();
        if (p.code !== undefined)
            update.code = p.code ? String(p.code).trim() : null;
        if (p.zone_id !== undefined) {
            if (p.zone_id) {
                const zone = db.prepare('SELECT id FROM zones WHERE id = ?').get(p.zone_id);
                if (!zone)
                    return { success: false, error: 'Selected zone not found' };
            }
            update.zone_id = p.zone_id || null;
        }
        if (p.is_active !== undefined)
            update.is_active = p.is_active ? 1 : 0;
        if (update.name === '')
            return { success: false, error: 'Region name is required' };
        const fields = Object.keys(update).map(k => `${k} = @${k}`).join(', ');
        if (fields)
            db.prepare(`UPDATE regions SET ${fields}, updated_at = datetime('now') WHERE id = @id`).run({ ...update, id });
        await (0, syncQueue_1.enqueuSync)('regions', id, 'UPDATE', { id, ...update });
        (0, auditLog_1.logAudit)(db, { userId: caller.id || null, action: 'REGION_UPDATED', tableName: 'regions', recordId: id, newValues: update });
        return { success: true };
    });
}
