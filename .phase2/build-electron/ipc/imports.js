"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerImportHandlers = registerImportHandlers;
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const database_1 = require("../database");
const ipcHandler_1 = require("./ipcHandler");
const companyWorkspace_1 = require("../services/companyWorkspace");
const keywords_1 = require("./keywords");
const importRegistry_1 = require("../lib/importRegistry");
const importJobs_1 = require("../services/importJobs");
const importMigration_1 = require("../services/importMigration");
const importFile_1 = require("../services/importFile");
const purchaseBills_1 = require("../services/purchaseBills");
const auditLog_1 = require("../services/auditLog");
const store = (0, companyWorkspace_1.createCompanyStore)();
const jobs = new Map();
const settings = () => store.get('app_settings') || {};
const actor = () => { const user = (0, keywords_1.keywordActor)(); return { ...user, branchId: user.branchId || String(settings().branch_id || '') }; };
function service() {
    const workspace = (0, companyWorkspace_1.getActiveWorkspaceId)(), user = actor(), keywordsEnabled = settings().keywords_enabled === true, uniqueCodes = settings().enforce_unique_codes !== false;
    const result = new importJobs_1.ImportJobs((0, database_1.getDb)(), user, { enabled: settings().bulk_import_v2_enabled === true, keywordsEnabled, uniqueCodes, limits: settings().import_limits, actor, assertContext: () => { if ((0, companyWorkspace_1.getActiveWorkspaceId)() !== workspace || settings().bulk_import_v2_enabled !== true || (settings().keywords_enabled === true) !== keywordsEnabled || (settings().enforce_unique_codes !== false) !== uniqueCodes)
            throw new Error('Import workspace or feature settings changed; review the job before resuming'); } });
    result.purge();
    return result;
}
function changed() { for (const win of electron_1.BrowserWindow.getAllWindows())
    win.webContents.send('sync:dataChanged', { reason: 'bulk-import' }); }
function registerImportHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:status', (_e, id) => {
        if (id)
            return { success: true, data: service().status(id) };
        const user = actor();
        return { success: true, data: { enabled: settings().bulk_import_v2_enabled === true, admin: Boolean(user.permissions.all), limits: (0, importFile_1.importLimits)(settings().import_limits), types: importRegistry_1.IMPORT_TYPES.filter(type => user.permissions.all || !type.admin && user.permissions[type.permission]) } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:configure', async (_e, input) => {
        const user = actor();
        if (!user.permissions.all)
            throw new Error('Company Admin access required');
        const workspace = (0, companyWorkspace_1.getActiveWorkspaceId)(), db = (0, database_1.getDb)();
        if (typeof input?.enabled !== 'boolean')
            throw new Error('Invalid import setting');
        if (jobs.size)
            throw new Error('Wait for the running import before changing its settings');
        const limits = (0, importFile_1.importLimits)(input.limits || settings().import_limits);
        let backup;
        if (input.enabled) {
            const sqlPath = electron_1.app.isPackaged ? path_1.default.join(process.resourcesPath, 'database/migrations/imports.up.sql') : path_1.default.join(electron_1.app.getAppPath(), 'database/migrations/imports.up.sql');
            backup = await (0, importMigration_1.migrateImports)(db, (0, companyWorkspace_1.getWorkspaceDataPath)('backups'), fs_1.default.readFileSync(sqlPath, 'utf8'));
        }
        if ((0, companyWorkspace_1.getActiveWorkspaceId)() !== workspace || actor().userId !== user.userId || !actor().permissions.all)
            throw new Error('Admin workspace changed; reopen import settings');
        store.set('app_settings', { ...settings(), bulk_import_v2_enabled: input.enabled, import_limits: limits });
        (0, auditLog_1.logAudit)((0, database_1.getDb)(), { userId: user.userId, branchId: user.branchId, action: 'IMPORT_SETTINGS_UPDATED', tableName: 'settings', newValues: { enabled: input.enabled, limits, backup } });
        return { success: true, data: { backup } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:upload', async (_e, type) => {
        const instance = service();
        (0, importRegistry_1.importType)(type);
        const selected = await electron_1.dialog.showOpenDialog({ title: 'Select file for Bulk Import v2', filters: [{ name: 'Excel / delimited text', extensions: ['xlsx', 'xls', 'csv', 'tsv'] }], properties: ['openFile'] });
        if (selected.canceled || !selected.filePaths[0])
            return { success: false, error: 'Cancelled' };
        const file = selected.filePaths[0], stat = fs_1.default.statSync(file);
        if (!stat.isFile() || stat.size > instance.limits.maxBytes)
            throw new Error('Selected file exceeds import size limit');
        return { success: true, data: instance.upload(type, path_1.default.basename(file), fs_1.default.readFileSync(file)) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:describe', (_e, id, input) => ({ success: true, data: service().describe(id, input) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:mapping', (_e, id, input) => ({ success: true, data: service().map(id, input) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:validate', (_e, id) => ({ success: true, data: service().validate(id) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:history', () => ({ success: true, data: service().history() }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:cancel', (_e, id) => { service().cancel(id); return { success: true }; });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:commit', (_e, id, reviewToken, billsToken) => {
        const instance = service(), status = instance.status(id), workspace = (0, companyWorkspace_1.getActiveWorkspaceId)(), key = workspace + ':' + id;
        if (jobs.has(key))
            return { success: true, data: { id, status: 'committing' } };
        const task = instance.commit(id, status.type === 'stock_in' ? purchaseId => (0, purchaseBills_1.persistStagedBills)(instance.db, purchaseId, billsToken, instance.actor.userId) : undefined, reviewToken);
        jobs.set(key, task);
        void task.then(() => { if (status.type === 'stock_in')
            (0, purchaseBills_1.completeStagedBills)(billsToken); }).catch(error => { try {
            instance.db.prepare("UPDATE import_jobs SET last_error=?,status=CASE WHEN status='validated' THEN 'failed' ELSE status END WHERE id=? AND status!='completed'").run(error.message, id);
        }
        catch { /* Bound workspace may already be closed. */ } }).finally(() => { jobs.delete(key); changed(); });
        return { success: true, data: { id, status: 'committing' } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:rollback', (_e, id) => { const result = service().rollback(id); changed(); return { success: true, data: result }; });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:selectBills', async () => {
        const instance = service();
        const definition = importRegistry_1.IMPORT_TYPES.find(row => row.id === 'stock_in');
        if (!instance.actor.permissions.all && !instance.actor.permissions[definition.permission])
            throw new Error('Stock import permission required');
        const selected = await electron_1.dialog.showOpenDialog({ title: 'Upload supplier bill', filters: [{ name: 'PDF / image', extensions: ['pdf', 'jpg', 'jpeg', 'png'] }], properties: ['openFile', 'multiSelections'] });
        if (selected.canceled)
            return { success: false, error: 'Cancelled' };
        return { success: true, data: (0, purchaseBills_1.stagePurchaseBills)(selected.filePaths, (0, companyWorkspace_1.getWorkspaceDataPath)('purchase-invoices'), instance.actor.userId) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:templates', (_e, type) => ({ success: true, data: service().templates(type) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:saveTemplate', (_e, id, name) => ({ success: true, data: service().saveTemplate(id, name) }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:deleteTemplate', (_e, id) => { service().removeTemplate(id); return { success: true }; });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'imports:export', async (_e, input) => {
        const instance = service();
        const content = input.jobId ? instance.errorCsv(input.jobId) : (0, importRegistry_1.importCsv)([(0, importRegistry_1.importType)(input.type).fields.map(field => field.key)]);
        const selected = await electron_1.dialog.showSaveDialog({ title: input.jobId ? 'Save validation error report' : 'Save sample import template', defaultPath: input.jobId ? 'import-errors.csv' : `${input.type}-template.csv`, filters: [{ name: 'UTF-8 CSV', extensions: ['csv'] }] });
        if (selected.canceled || !selected.filePath)
            return { success: false, error: 'Cancelled' };
        fs_1.default.writeFileSync(selected.filePath, content, 'utf8');
        return { success: true };
    });
}
