"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LEGACY_WORKSPACE_ID = void 0;
exports.getActiveWorkspaceId = getActiveWorkspaceId;
exports.getWorkspaceDir = getWorkspaceDir;
exports.getActiveWorkspaceDir = getActiveWorkspaceDir;
exports.getWorkspaceDataPath = getWorkspaceDataPath;
exports.createCompanyStore = createCompanyStore;
exports.createWorkspaceStore = createWorkspaceStore;
exports.planCompanyWorkspace = planCompanyWorkspace;
exports.activateCompanyWorkspace = activateCompanyWorkspace;
const electron_1 = require("electron");
const electron_store_1 = __importDefault(require("electron-store"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const crypto_1 = require("crypto");
exports.LEGACY_WORKSPACE_ID = 'legacy';
const registry = new electron_store_1.default({ name: 'company-workspaces' });
function hash(value) {
    return (0, crypto_1.createHash)('sha256').update(value.trim()).digest('hex');
}
function records() {
    const value = registry.get('workspaces');
    return Array.isArray(value) ? value : [];
}
function saveRecords(value) {
    registry.set('workspaces', value);
}
function getActiveWorkspaceId() {
    return String(registry.get('active_workspace_id') || exports.LEGACY_WORKSPACE_ID);
}
function getWorkspaceDir(workspaceId) {
    const root = electron_1.app.getPath('userData');
    if (!workspaceId || workspaceId === exports.LEGACY_WORKSPACE_ID)
        return root;
    return path_1.default.join(root, 'company-workspaces', workspaceId);
}
function getActiveWorkspaceDir() {
    return getWorkspaceDir(getActiveWorkspaceId());
}
function getWorkspaceDataPath(...segments) {
    return path_1.default.join(getActiveWorkspaceDir(), ...segments);
}
function createCompanyStore() {
    const dir = getActiveWorkspaceDir();
    fs_1.default.mkdirSync(dir, { recursive: true });
    return new electron_store_1.default({ cwd: dir });
}
function createWorkspaceStore(workspaceId) {
    const dir = getWorkspaceDir(workspaceId);
    fs_1.default.mkdirSync(dir, { recursive: true });
    return new electron_store_1.default({ cwd: dir });
}
/**
 * Resolves an activation to an existing company workspace or allocates a new
 * one. Existing v2 installations remain in the legacy root directory, so the
 * first update never moves or overwrites their database.
 */
function planCompanyWorkspace(input) {
    const activeId = getActiveWorkspaceId();
    const activeStore = createWorkspaceStore(activeId);
    const companyId = input.companyId ? String(input.companyId) : null;
    const companyKeyHash = hash(input.companyKey);
    const companyName = String(input.companyName || '');
    const all = records();
    const existing = all.find(item => (companyId && item.companyId === companyId) ||
        item.companyKeyHash === companyKeyHash);
    if (existing) {
        return { workspaceId: existing.id, workspaceChanged: existing.id !== activeId, workspaceExists: true, companyId, companyKeyHash, companyName };
    }
    const activeCompanyId = String(activeStore.get('activation_company_id') || '') || null;
    const activeKey = String(activeStore.get('device_company_key') || '');
    const activeMatches = (companyId && activeCompanyId === companyId) ||
        (activeKey && hash(activeKey) === companyKeyHash);
    const activeIsUnused = !Boolean(activeStore.get('device_activated')) && activeId === exports.LEGACY_WORKSPACE_ID;
    if (activeMatches || activeIsUnused) {
        return { workspaceId: activeId, workspaceChanged: false, workspaceExists: Boolean(activeStore.get('device_activated')), companyId, companyKeyHash, companyName };
    }
    // Preserve a pre-workspace installation before allocating another tenant.
    if (!all.some(item => item.id === activeId)) {
        const oldKey = String(activeStore.get('device_company_key') || '');
        all.push({
            id: activeId,
            companyId: activeCompanyId,
            companyKeyHash: oldKey ? hash(oldKey) : null,
            companyName: String(activeStore.get('activation_company_name') || 'Existing company'),
            createdAt: new Date().toISOString(),
            lastUsedAt: new Date().toISOString(),
        });
        saveRecords(all);
    }
    const base = `company-${hash(companyId || companyKeyHash).slice(0, 16)}`;
    let workspaceId = base;
    let suffix = 2;
    while (all.some(item => item.id === workspaceId))
        workspaceId = `${base}-${suffix++}`;
    return { workspaceId, workspaceChanged: workspaceId !== activeId, workspaceExists: false, companyId, companyKeyHash, companyName };
}
/** Commit only after the activation server accepts the device. */
function activateCompanyWorkspace(plan) {
    const now = new Date().toISOString();
    const all = records();
    const index = all.findIndex(item => item.id === plan.workspaceId);
    const next = {
        id: plan.workspaceId,
        companyId: plan.companyId,
        companyKeyHash: plan.companyKeyHash,
        companyName: plan.companyName,
        createdAt: index >= 0 ? all[index].createdAt : now,
        lastUsedAt: now,
    };
    if (index >= 0)
        all[index] = next;
    else
        all.push(next);
    saveRecords(all);
    registry.set('active_workspace_id', plan.workspaceId);
}
