"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.keywordActor = keywordActor;
exports.registerKeywordHandlers = registerKeywordHandlers;
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const database_1 = require("../database");
const companyWorkspace_1 = require("../services/companyWorkspace");
const keywords_1 = require("../services/keywords");
const keywordMigration_1 = require("../services/keywordMigration");
const ipcHandler_1 = require("./ipcHandler");
const auditLog_1 = require("../services/auditLog");
const store = (0, companyWorkspace_1.createCompanyStore)();
function keywordActor() {
    const session = store.get('auth_user');
    if (!session?.id)
        throw new Error('Sign in to manage search keywords');
    const row = (0, database_1.getDb)().prepare('SELECT u.id,u.branch_id,r.name AS role_name,r.permissions FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.is_active=1').get(session.id);
    if (!row)
        throw new Error('Active user required');
    return { userId: row.id, branchId: row.branch_id, terminalId: String(store.get('device_id') || store.get('keyword_terminal_id') || ''), roleName: row.role_name, permissions: JSON.parse(row.permissions || '{}') };
}
function settings() { return store.get('app_settings') || {}; }
function service() {
    if (settings().keywords_enabled !== true)
        throw new Error('Search keywords are disabled');
    return new keywords_1.KeywordService((0, database_1.getDb)(), keywordActor(), settings().enforce_unique_codes !== false);
}
function changed() { for (const win of electron_1.BrowserWindow.getAllWindows())
    win.webContents.send('keywords:changed'); }
function registerKeywordHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:status', () => {
        const actor = keywordActor();
        return { success: true, data: { enabled: settings().keywords_enabled === true, uniqueCodes: settings().enforce_unique_codes !== false, admin: Boolean(actor.permissions.all), manage: (0, keywords_1.managesKeywords)(actor), own: (0, keywords_1.ownsKeywords)(actor), userId: actor.userId } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:configure', async (_e, input) => {
        const actor = keywordActor();
        if (!actor.permissions.all)
            throw new Error('Company Admin access required');
        if (typeof input?.enabled !== 'boolean' || typeof input.uniqueCodes !== 'boolean')
            throw new Error('Invalid keyword settings');
        let backup;
        if (input.enabled) {
            const sqlPath = electron_1.app.isPackaged ? path_1.default.join(process.resourcesPath, 'database/migrations/keywords.up.sql') : path_1.default.join(electron_1.app.getAppPath(), 'database/migrations/keywords.up.sql');
            backup = await (0, keywordMigration_1.migrateKeywords)((0, database_1.getDb)(), (0, companyWorkspace_1.getWorkspaceDataPath)('backups'), fs_1.default.readFileSync(sqlPath, 'utf8'));
            if (!store.get('device_id') && !store.get('keyword_terminal_id'))
                store.set('keyword_terminal_id', (0, crypto_1.randomUUID)());
        }
        store.set('app_settings', { ...settings(), keywords_enabled: input.enabled, enforce_unique_codes: input.uniqueCodes });
        (0, auditLog_1.logAudit)((0, database_1.getDb)(), { userId: actor.userId, branchId: actor.branchId, action: 'KEYWORD_SETTINGS_UPDATED', tableName: 'settings', newValues: { keywords_enabled: input.enabled, enforce_unique_codes: input.uniqueCodes, backup } });
        changed();
        return { success: true, data: { backup } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:snapshot', () => {
        const actor = keywordActor();
        return { success: true, data: { enabled: settings().keywords_enabled === true, context: actor, keywords: settings().keywords_enabled === true ? service().snapshot() : [] } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:list', (_e, options) => ({ success: true, data: service().list(options) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:save', (_e, input) => { const data = service().save(input); changed(); return { success: true, data }; });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:remove', (_e, id) => { service().remove(id); changed(); return { success: true }; });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'keywords:review', (_e, ids, decision) => { service().review(ids, decision); changed(); return { success: true }; });
}
