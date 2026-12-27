"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.readTestControl = readTestControl;
exports.testingLaunchDirectory = testingLaunchDirectory;
exports.prepareTestSession = prepareTestSession;
exports.resetTestSession = resetTestSession;
exports.disableTestSession = disableTestSession;
exports.clearExistingTestSales = clearExistingTestSales;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const clearTestSales_1 = require("./clearTestSales");
const validId = (id) => /^[a-f0-9-]{36}$/.test(id);
function readTestControl(root) {
    const file = path_1.default.join(root, 'pos-testing-control.json');
    if (!fs_1.default.existsSync(file))
        return undefined;
    const value = JSON.parse(fs_1.default.readFileSync(file, 'utf8'));
    if (typeof value.enabled !== 'boolean' || !validId(value.baseline) || !validId(value.session))
        throw new Error('Invalid POS testing configuration');
    return value;
}
function saveControl(root, value) {
    const target = path_1.default.join(root, 'pos-testing-control.json'), pending = target + '.pending';
    fs_1.default.writeFileSync(pending, JSON.stringify(value), { mode: 0o600 });
    fs_1.default.renameSync(pending, target);
}
function testingLaunchDirectory(root) {
    const control = readTestControl(root);
    if (!control?.enabled)
        return undefined;
    const folder = path_1.default.join(root, 'pos-testing', 'sessions', control.session);
    if (fs_1.default.readFileSync(path_1.default.join(folder, '.pos-test-session'), 'utf8') !== control.session)
        throw new Error('POS test session is missing; refusing to open live data as test data');
    return folder;
}
function sanitizedConfig(config) {
    const next = { ...config };
    for (const key of Object.keys(next))
        if (/^auth_|^sync_|^last_successful_sync|^jwt_temp/i.test(key))
            delete next[key];
    const settings = { ...(config.app_settings || {}) };
    settings.cloud_api_url = '';
    settings.cloud_api_key = '';
    settings.counter_prefix = 'TEST';
    for (const key of Object.keys(settings))
        if (/(email|sms|whatsapp).*enabled|enabled.*(email|sms|whatsapp)/i.test(key))
            settings[key] = false;
    next.app_settings = settings;
    return next;
}
async function prepareTestSession(root, db, workspaceId, config) {
    const id = (0, crypto_1.randomUUID)(), baseline = path_1.default.join(root, 'pos-testing', 'baselines', id);
    fs_1.default.mkdirSync(baseline, { recursive: true, mode: 0o700 });
    await db.backup(path_1.default.join(baseline, 'pos-erp.db'));
    const workspace = workspaceId === 'legacy' ? '' : path_1.default.join('company-workspaces', workspaceId);
    if (workspaceId !== 'legacy' && !/^[A-Za-z0-9_-]+$/.test(workspaceId))
        throw new Error('Invalid company workspace');
    fs_1.default.writeFileSync(path_1.default.join(baseline, 'snapshot.json'), JSON.stringify({ workspace, workspaceId, config: sanitizedConfig(config) }), { mode: 0o600 });
    return resetTestSession(root, { enabled: true, baseline: id, session: (0, crypto_1.randomUUID)() });
}
function resetTestSession(root, control = readTestControl(root)) {
    if (!control?.enabled)
        throw new Error('Clear Test Transactions is available only in Testing Mode');
    const baseline = path_1.default.join(root, 'pos-testing', 'baselines', control.baseline);
    const snapshot = JSON.parse(fs_1.default.readFileSync(path_1.default.join(baseline, 'snapshot.json'), 'utf8'));
    const id = (0, crypto_1.randomUUID)(), folder = path_1.default.join(root, 'pos-testing', 'sessions', id), workspace = path_1.default.resolve(folder, snapshot.workspace);
    if (workspace !== folder && !workspace.startsWith(folder + path_1.default.sep))
        throw new Error('Invalid testing workspace path');
    fs_1.default.mkdirSync(workspace, { recursive: true, mode: 0o700 });
    fs_1.default.copyFileSync(path_1.default.join(baseline, 'pos-erp.db'), path_1.default.join(workspace, 'pos-erp.db'), fs_1.default.constants.COPYFILE_EXCL);
    fs_1.default.writeFileSync(path_1.default.join(workspace, 'config.json'), JSON.stringify(snapshot.config), { mode: 0o600 });
    fs_1.default.writeFileSync(path_1.default.join(folder, 'company-workspaces.json'), JSON.stringify({ active_workspace_id: snapshot.workspaceId }), { mode: 0o600 });
    fs_1.default.writeFileSync(path_1.default.join(folder, '.pos-test-session'), id);
    saveControl(root, { enabled: true, baseline: control.baseline, session: id });
    return { restart_required: true };
}
function disableTestSession(root) {
    const control = readTestControl(root);
    if (control)
        saveControl(root, { ...control, enabled: false });
    return { restart_required: true };
}
function clearExistingTestSales(root) {
    const control = readTestControl(root);
    if (!control?.enabled)
        throw new Error('Enable Testing Mode first');
    const previous = path_1.default.join(root, 'pos-testing', 'baselines', control.baseline), id = (0, crypto_1.randomUUID)(), folder = path_1.default.join(root, 'pos-testing', 'baselines', id);
    fs_1.default.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const filename = path_1.default.join(folder, 'pos-erp.db');
    fs_1.default.copyFileSync(path_1.default.join(previous, 'pos-erp.db'), filename, fs_1.default.constants.COPYFILE_EXCL);
    fs_1.default.copyFileSync(path_1.default.join(previous, 'snapshot.json'), path_1.default.join(folder, 'snapshot.json'), fs_1.default.constants.COPYFILE_EXCL);
    const copy = new better_sqlite3_1.default(filename);
    try {
        (0, clearTestSales_1.clearCopiedTestSales)(copy);
    }
    finally {
        copy.close();
    }
    return resetTestSession(root, { ...control, baseline: id });
}
