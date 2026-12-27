"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerBackupHandlers = registerBackupHandlers;
const electron_1 = require("electron");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const backupService_1 = require("../services/backupService");
const ipcHandler_1 = require("./ipcHandler");
const companyWorkspace_1 = require("../services/companyWorkspace");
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
/**
 * Resolves a caller-supplied path to a REAL backup, or null.
 *
 * Deliberately an identity allowlist, not a path-prefix test. The previous
 * `filepath.startsWith(backupDir)` compared un-normalised strings while `fs`
 * resolves `..`, so both `<dir>\..\x` and the sibling-prefix `<dir>-evil\x`
 * passed it — giving arbitrary file deletion and exfiltration (A-003).
 * Matching against what listBackups() actually enumerates removes string math
 * from the decision entirely, and additionally defeats a symlink planted inside
 * the directory, which a corrected prefix check would still accept.
 */
function resolveBackupPath(candidate) {
    if (typeof candidate !== 'string' || !candidate)
        return null;
    const target = path_1.default.resolve(candidate);
    const same = process.platform === 'win32'
        ? (a, b) => a.toLowerCase() === b.toLowerCase()
        : (a, b) => a === b;
    const match = (0, backupService_1.listBackups)().find(b => same(path_1.default.resolve(b.filepath), target));
    return match ? path_1.default.resolve(match.filepath) : null;
}
function registerBackupHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:run', async () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        return await (0, backupService_1.runBackup)();
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:list', () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        return { success: true, data: (0, backupService_1.listBackups)() };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:delete', (_e, filepath) => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const safePath = resolveBackupPath(filepath);
        if (!safePath)
            return { success: false, error: 'Invalid path' };
        fs_1.default.unlinkSync(safePath);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:openFolder', async () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const dir = (0, backupService_1.getBackupDir)();
        await electron_1.shell.openPath(dir);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:export', async (_e, filepath) => {
        // Destination is dialog-chosen (safe), but `filepath` (the SOURCE being
        // copied) comes straight from the IPC argument — without this check any
        // renderer-side call could copy an arbitrary local file out through the
        // save dialog (e.g. `backup:export('C:\\Users\\...\\credentials.json')`),
        // same class of bug as backup:delete already guards against.
        const denied = requireAdmin();
        if (denied)
            return denied;
        const safePath = resolveBackupPath(filepath);
        if (!safePath)
            return { success: false, error: 'Invalid path' };
        const result = await electron_1.dialog.showSaveDialog({
            title: 'Export Backup',
            defaultPath: path_1.default.basename(safePath),
            filters: [{ name: 'SQLite Database', extensions: ['db'] }],
        });
        if (result.canceled || !result.filePath)
            return { success: false, error: 'Cancelled' };
        fs_1.default.copyFileSync(safePath, result.filePath);
        return { success: true, path: result.filePath };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'backup:getStats', () => {
        const denied = requireAdmin();
        if (denied)
            return denied;
        const backups = (0, backupService_1.listBackups)();
        const totalSize = backups.reduce((sum, b) => sum + b.size, 0);
        const dir = (0, backupService_1.getBackupDir)();
        return {
            success: true,
            data: {
                count: backups.length,
                totalSize,
                latest: backups[0] || null,
                backupDir: dir,
            }
        };
    });
}
