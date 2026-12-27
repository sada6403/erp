"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerMonitorHandlers = registerMonitorHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const ipcHandler_1 = require("./ipcHandler");
const companyWorkspace_1 = require("../services/companyWorkspace");
const companyWorkspace_2 = require("../services/companyWorkspace");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
/** Company-Admin-only, matching RequireSuperAdmin on the corresponding route. */
function requireAdmin() {
    return currentPerms().all ? null : { success: false, error: 'Company Admin access required' };
}
function registerMonitorHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'monitor:health', () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const db = (0, database_1.getDb)();
        const userDataPath = (0, companyWorkspace_2.getActiveWorkspaceDir)();
        const dbPath = path_1.default.join(userDataPath, 'pos-erp.db');
        // DB file size
        let dbSize = 0;
        try {
            dbSize = fs_1.default.statSync(dbPath).size;
        }
        catch { }
        // Table row counts
        const tables = ['invoices', 'products', 'customers', 'users', 'sync_queue', 'notifications'];
        const tableCounts = tables.map(name => {
            try {
                const row = db.prepare(`SELECT COUNT(*) as c FROM ${name}`).get();
                return { name, count: row.c };
            }
            catch {
                return { name, count: 0 };
            }
        });
        // Sync queue stats
        let syncPending = 0;
        let syncFailed = 0;
        try {
            const sq = db.prepare(`SELECT status, COUNT(*) as c FROM sync_queue GROUP BY status`).all();
            sq.forEach(r => {
                if (r.status === 'pending')
                    syncPending = r.c;
                if (r.status === 'failed')
                    syncFailed = r.c;
            });
        }
        catch { }
        // Unread notifications
        let unreadNotifications = 0;
        try {
            const n = db.prepare(`SELECT COUNT(*) as c FROM notifications WHERE is_read = 0`).get();
            unreadNotifications = n.c;
        }
        catch { }
        // Memory
        const memUsage = process.memoryUsage();
        const sysMem = { total: os_1.default.totalmem(), free: os_1.default.freemem() };
        // Uptime
        const appUptimeSeconds = Math.floor(process.uptime());
        // CPU model
        const cpuModel = os_1.default.cpus()[0]?.model ?? 'Unknown';
        const cpuCount = os_1.default.cpus().length;
        // Platform info
        const platform = `${os_1.default.platform()} ${os_1.default.release()}`;
        return {
            success: true,
            data: {
                db: {
                    sizeBytes: dbSize,
                    sizeMb: (dbSize / 1024 / 1024).toFixed(2),
                    path: dbPath,
                },
                tables: tableCounts,
                sync: { pending: syncPending, failed: syncFailed },
                notifications: { unread: unreadNotifications },
                memory: {
                    heapUsedMb: (memUsage.heapUsed / 1024 / 1024).toFixed(1),
                    heapTotalMb: (memUsage.heapTotal / 1024 / 1024).toFixed(1),
                    rssMb: (memUsage.rss / 1024 / 1024).toFixed(1),
                    sysTotalMb: (sysMem.total / 1024 / 1024).toFixed(0),
                    sysFreeMb: (sysMem.free / 1024 / 1024).toFixed(0),
                    sysUsedPct: ((1 - sysMem.free / sysMem.total) * 100).toFixed(1),
                },
                system: {
                    platform,
                    cpuModel,
                    cpuCount,
                    appUptimeSeconds,
                    nodeVersion: process.version,
                },
            }
        };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'monitor:vacuum', () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const db = (0, database_1.getDb)();
        db.exec('VACUUM');
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'monitor:integrity', () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const db = (0, database_1.getDb)();
        const result = db.prepare(`PRAGMA integrity_check`).all();
        const passed = result.length === 1 && result[0].integrity_check === 'ok';
        return { success: true, data: { passed, details: result.map(r => r.integrity_check) } };
    });
}
