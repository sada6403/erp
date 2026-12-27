"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerAgentHandlers = registerAgentHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const XLSX = __importStar(require("xlsx"));
const ipcHandler_1 = require("./ipcHandler");
const notifications_1 = require("./notifications");
const pinPolicy_1 = require("../services/pinPolicy");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
function importCell(row, ...names) {
    for (const name of names) {
        for (const key of Object.keys(row)) {
            if (key.trim().toLowerCase() === name.toLowerCase()) {
                const v = row[key];
                if (v !== undefined && v !== null && String(v).trim() !== '')
                    return String(v).trim();
            }
        }
    }
    return '';
}
// Non-null only for a caller logged in as an Agent (session_scope='agent')
// — their own agent id. Mirrors chits.ts's resolveScopedAgentId.
function resolveScopedAgentId(caller) {
    const scope = caller.scope;
    return scope?.level === 'agent' ? (scope.agentId || null) : null;
}
function findByCode(db, code, excludeId) {
    return (excludeId
        ? db.prepare('SELECT id FROM agents WHERE UPPER(TRIM(code)) = UPPER(TRIM(?)) AND id <> ?').get(code, excludeId)
        : db.prepare('SELECT id FROM agents WHERE UPPER(TRIM(code)) = UPPER(TRIM(?))').get(code));
}
function codeTaken(db, code, excludeId) {
    return Boolean(findByCode(db, code, excludeId));
}
// Mirrors codeTaken/findByCode — NIC uniqueness is case/whitespace-
// insensitive like the Agent Code, and blank NIC never collides (many
// agents legitimately have no NIC on file yet).
function findByNic(db, nic, excludeId) {
    const trimmed = nic.trim();
    if (!trimmed)
        return undefined;
    return (excludeId
        ? db.prepare('SELECT id FROM agents WHERE UPPER(TRIM(nic)) = UPPER(TRIM(?)) AND id <> ?').get(trimmed, excludeId)
        : db.prepare('SELECT id FROM agents WHERE UPPER(TRIM(nic)) = UPPER(TRIM(?))').get(trimmed));
}
function nicTaken(db, nic, excludeId) {
    return Boolean(findByNic(db, nic, excludeId));
}
function registerAgentHandlers(ipcMain) {
    // Positions lookup (Issue 19) — backs the Position dropdown on the Agent/
    // staff form, with inline "create new" support (CreatableSearchSelect).
    (0, ipcHandler_1.safeHandle)(ipcMain, 'positions:list', () => {
        return { success: true, data: (0, database_1.getDb)().prepare('SELECT * FROM positions ORDER BY name').all() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'positions:create', async (_e, p) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees)
            return { success: false, error: 'Employee management access required' };
        const name = String(p.name || '').trim();
        if (!name)
            return { success: false, error: 'Position name is required' };
        const db = (0, database_1.getDb)();
        const dup = db.prepare('SELECT id FROM positions WHERE UPPER(TRIM(name)) = UPPER(TRIM(?))').get(name);
        if (dup)
            return { success: false, error: `Position "${name}" already exists`, existingId: dup.id };
        const id = crypto_1.default.randomUUID();
        const caller = authUser();
        const row = { id, name, created_by: caller?.id || null };
        db.prepare('INSERT INTO positions (id, name, created_by) VALUES (@id, @name, @created_by)').run(row);
        await (0, syncQueue_1.enqueuSync)('positions', id, 'INSERT', row);
        return { success: true, data: { id, name } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:list', (_e, filters = {}) => {
        {
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const perms = currentPerms(caller);
            // Only 'all' (Company Admin) is global (cross-branch) access. 'employees'
            // is deliberately excluded from every isGlobal/isGlobalManage check in
            // this file even though the handler-entry gates below accept it as "can
            // touch agents at all" — the seeded Branch Manager role carries
            // employees:true for the ordinary Employee Management module, and
            // treating that as global previously gave every Branch Manager
            // cross-branch visibility/write access over every OTHER branch's
            // agents (list/get/create/update/linkUser/report all affected). Mirrors
            // the same class of bug already fixed for 'customers' in
            // chits.ts's isGlobalChitAccess.
            const isGlobal = Boolean(perms.all);
            const branchId = filters.branch_id
                || (!isGlobal ? caller.branch_id : undefined);
            const scopedAgentId = resolveScopedAgentId(caller);
            const conditions = [];
            const params = [];
            if (branchId) {
                conditions.push('branch_id = ?');
                params.push(branchId);
            }
            if (filters.status) {
                conditions.push('status = ?');
                params.push(filters.status);
            }
            // An Agent session only ever sees their own record in this list.
            if (scopedAgentId) {
                conditions.push('id = ?');
                params.push(scopedAgentId);
            }
            const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
            const rows = db.prepare(`SELECT * FROM agents ${where} ORDER BY name`).all(...params);
            return { success: true, data: rows };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:get', (_e, id) => {
        {
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const perms = currentPerms(caller);
            const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
            if (!agent)
                return { success: false, error: 'Agent not found' };
            const isGlobal = Boolean(perms.all);
            if (!isGlobal && String(agent.branch_id || '') !== String(caller.branch_id || '')) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            const scopedAgentId = resolveScopedAgentId(caller);
            if (scopedAgentId && scopedAgentId !== id) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            return { success: true, data: agent };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:create', async (_e, payload) => {
        {
            const perms = currentPerms();
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            if (resolveScopedAgentId(authUser())) {
                return { success: false, error: 'Agents cannot create other agent profiles' };
            }
            const db = (0, database_1.getDb)();
            const code = String(payload.code || '').trim().toUpperCase();
            const name = String(payload.name || '').trim();
            const nic = String(payload.nic || '').trim();
            if (!code)
                return { success: false, error: 'Agent code is required' };
            if (!name)
                return { success: false, error: 'Agent name is required' };
            const codeMatch = findByCode(db, code);
            if (codeMatch) {
                return { success: false, error: `Agent / Employee ID "${code}" is already in use`, existingId: codeMatch.id };
            }
            if (nic) {
                const nicMatch = findByNic(db, nic);
                if (nicMatch) {
                    return { success: false, error: `NIC "${nic}" is already registered to another agent`, existingId: nicMatch.id };
                }
            }
            if (payload.region_id) {
                const region = db.prepare('SELECT id FROM regions WHERE id = ?').get(payload.region_id);
                if (!region)
                    return { success: false, error: 'Selected region not found' };
            }
            const caller = authUser();
            const id = crypto_1.default.randomUUID();
            const safe = {
                id,
                code,
                name,
                phone: payload.phone || null,
                email: payload.email || null,
                nic: nic || null,
                // A caller without 'all' is branch-scoped (this includes an
                // 'employees'-only Branch Manager, see the isGlobal comment above) —
                // never let them plant an agent in a different branch via payload.
                branch_id: perms.all ? (payload.branch_id || caller.branch_id || null) : (caller.branch_id || null),
                default_commission_pct: Number(payload.default_commission_pct) || 0,
                monthly_target: Number(payload.monthly_target) || 0,
                status: payload.status || 'active',
                notes: payload.notes || null,
                created_by: caller.id || null,
                etf_number: payload.etf_number || null,
                epf_number: payload.epf_number || null,
                date_of_birth: payload.date_of_birth || null,
                position: payload.position || null,
                region_id: payload.region_id || null,
                appointment_date: payload.appointment_date || null,
                missing_documents: payload.missing_documents || null,
            };
            db.prepare(`
        INSERT INTO agents (
          id, code, name, phone, email, nic, branch_id, default_commission_pct, monthly_target, status, notes, created_by,
          etf_number, epf_number, date_of_birth, position, region_id, appointment_date, missing_documents
        )
        VALUES (
          @id, @code, @name, @phone, @email, @nic, @branch_id, @default_commission_pct, @monthly_target, @status, @notes, @created_by,
          @etf_number, @epf_number, @date_of_birth, @position, @region_id, @appointment_date, @missing_documents
        )
      `).run(safe);
            await (0, syncQueue_1.enqueuSync)('agents', id, 'INSERT', safe);
            (0, auditLog_1.logAudit)(db, {
                userId: caller.id || null, branchId: safe.branch_id || null,
                action: 'AGENT_CREATED', tableName: 'agents', recordId: id, newValues: { code, name },
            });
            if (safe.branch_id) {
                (0, notifications_1.createNotification)('agent_registered', 'New Agent Registered', `${name} (${code}) was added to your branch.`, { agentId: id, branchId: safe.branch_id }, { roleScope: 'smartBuy', branchId: safe.branch_id });
            }
            return { success: true, data: { id } };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:update', async (_e, id, payload) => {
        {
            const perms = currentPerms();
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            const db = (0, database_1.getDb)();
            const caller = authUser();
            // Spec: agents "cannot modify commission rules" or their own profile —
            // an Agent session has no write access to any agent record, including
            // their own, via this handler.
            if (resolveScopedAgentId(caller)) {
                return { success: false, error: 'Agents cannot edit agent profiles' };
            }
            const existing = db.prepare('SELECT id, branch_id, user_id FROM agents WHERE id = ?').get(id);
            if (!existing)
                return { success: false, error: 'Agent not found' };
            const isGlobalManage = Boolean(perms.all);
            if (!isGlobalManage && String(existing.branch_id || '') !== String(caller.branch_id || '')) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            const update = { ...payload };
            // A branch-scoped caller (Smart Buy Manager) can't move an agent to a different branch.
            if (!isGlobalManage)
                delete update.branch_id;
            if (update.code !== undefined) {
                const code = String(update.code || '').trim().toUpperCase();
                if (!code)
                    return { success: false, error: 'Agent code is required' };
                const codeMatch = findByCode(db, code, id);
                if (codeMatch)
                    return { success: false, error: `Agent / Employee ID "${code}" is already in use`, existingId: codeMatch.id };
                update.code = code;
            }
            if (update.nic !== undefined) {
                const nic = String(update.nic || '').trim();
                if (nic) {
                    const nicMatch = findByNic(db, nic, id);
                    if (nicMatch)
                        return { success: false, error: `NIC "${nic}" is already registered to another agent`, existingId: nicMatch.id };
                }
                update.nic = nic || null;
            }
            if (update.region_id !== undefined && update.region_id) {
                const region = db.prepare('SELECT id FROM regions WHERE id = ?').get(update.region_id);
                if (!region)
                    return { success: false, error: 'Selected region not found' };
            }
            if (update.name !== undefined)
                update.name = String(update.name || '').trim();
            if (update.default_commission_pct !== undefined)
                update.default_commission_pct = Number(update.default_commission_pct) || 0;
            if (update.monthly_target !== undefined)
                update.monthly_target = Number(update.monthly_target) || 0;
            const fields = Object.keys(update).map(k => `${k} = @${k}`).join(', ');
            if (fields)
                db.prepare(`UPDATE agents SET ${fields}, updated_at = datetime('now') WHERE id = @id`).run({ ...update, id });
            await (0, syncQueue_1.enqueuSync)('agents', id, 'UPDATE', { id, ...update });
            // Branch sync (spec §18/§19): branch is the one Agent field the rest
            // of the app's branch-scoping security actually reads from
            // users.branch_id (every `caller.branch_id` check across the IPC
            // layer), not from agents — so a linked login's own branch_id is kept
            // in lockstep here rather than requiring the admin to edit the User
            // separately, which would otherwise let Agent Management and the
            // User's actual access scope silently disagree.
            if (isGlobalManage && update.branch_id !== undefined && existing.user_id) {
                db.prepare(`UPDATE users SET branch_id = ?, updated_at = datetime('now') WHERE id = ?`).run(update.branch_id, existing.user_id);
                await (0, syncQueue_1.enqueueUserRow)(existing.user_id);
            }
            if (fields) {
                (0, auditLog_1.logAudit)(db, {
                    userId: caller.id || null, branchId: existing.branch_id || null,
                    action: 'AGENT_UPDATED', tableName: 'agents', recordId: id, newValues: update,
                });
            }
            return { success: true };
        }
    });
    // Creates a login for an EXISTING Agent record — the only way a login can
    // be created for an Agent-scoped account (spec: "Agent Management creates
    // and owns the staff identity; User List only creates the login identity
    // for an existing Agent"). Every staff field (name/branch/position/etc.)
    // is read fresh from the Agent row inside this handler — the caller only
    // ever supplies agentId + the handful of login-specific fields (role,
    // PIN, active status), never trusted for identity data (spec §21).
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:createUserForAgent', async (_e, agentId, payload) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees)
            return { success: false, error: 'Employee management access required' };
        const caller = authUser();
        if (resolveScopedAgentId(caller)) {
            return { success: false, error: 'Agents cannot create user accounts' };
        }
        const db = (0, database_1.getDb)();
        const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
        if (!agent)
            return { success: false, error: 'Agent not found' };
        const isGlobalManage = Boolean(perms.all);
        if (!isGlobalManage && String(agent.branch_id || '') !== String(caller.branch_id || '')) {
            return { success: false, error: 'You do not have access to this agent' };
        }
        if (agent.status !== 'active')
            return { success: false, error: 'Agent must be Active before a login can be created' };
        if (agent.user_id) {
            const existingUser = db.prepare('SELECT id, name, created_at FROM users WHERE id = ?').get(agent.user_id);
            return {
                success: false,
                error: existingUser
                    ? `This agent already has a user account — ${existingUser.name}, created ${String(existingUser.created_at).slice(0, 10)}`
                    : 'This agent already has a linked user account',
                existingUserId: agent.user_id,
            };
        }
        if (!agent.branch_id)
            return { success: false, error: 'Agent must be assigned to a branch before a login can be created' };
        const roleId = String(payload.role_id || '').trim();
        if (!roleId)
            return { success: false, error: 'Role is required' };
        const role = db.prepare('SELECT id, permissions FROM roles WHERE id = ?').get(roleId);
        if (!role)
            return { success: false, error: 'Selected role not found' };
        const rolePerms = JSON.parse(role.permissions || '{}');
        if (!isGlobalManage && rolePerms.all)
            return { success: false, error: 'Cannot assign Company Admin role' };
        // Agent accounts are PIN-only (see passwordHash below) — an admin-type
        // role would be unable to ever sign in if assigned here.
        if ((0, pinPolicy_1.isAdminTypeRole)(rolePerms)) {
            return { success: false, error: 'This role signs in with email and password — PIN login is not available for admin-type roles. Create this person as a regular user instead.' };
        }
        const pin = String(payload.pin || '').trim();
        const pinCheck = await (0, pinPolicy_1.validatePin)(db, pin, String(agent.branch_id || '') || null);
        if (!pinCheck.ok)
            return { success: false, error: pinCheck.error };
        const { getMaxUsers } = await Promise.resolve().then(() => __importStar(require('../services/licenseService')));
        const maxUsers = getMaxUsers();
        const { cnt } = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
        if (cnt >= maxUsers) {
            return { success: false, error: `User limit reached (${cnt}/${maxUsers}). Please upgrade your plan.` };
        }
        const userId = crypto_1.default.randomUUID();
        const agentCode = String(agent.code || '');
        const placeholderEmail = `${agentCode.toLowerCase().replace(/[^a-z0-9]+/g, '.')}.${Date.now()}@agent.local`;
        const email = String(agent.email || '').trim() || placeholderEmail;
        const passwordHash = await bcryptjs_1.default.hash(crypto_1.default.randomUUID(), 10); // unused for login — Agent accounts are PIN-only
        const pinHash = await bcryptjs_1.default.hash(pin, 10);
        const isActive = payload.is_active === undefined ? 1 : (payload.is_active ? 1 : 0);
        db.transaction(() => {
            db.prepare(`
        INSERT INTO users (id, branch_id, role_id, name, email, password_hash, pin_hash, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(userId, agent.branch_id, roleId, agent.name, email, passwordHash, pinHash, isActive);
            db.prepare(`UPDATE agents SET user_id = ?, updated_at = datetime('now') WHERE id = ?`).run(userId, agentId);
        })();
        await (0, syncQueue_1.enqueueUserRow)(userId, 'INSERT');
        await (0, syncQueue_1.enqueuSync)('agents', agentId, 'UPDATE', { id: agentId, user_id: userId });
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, branchId: agent.branch_id || null,
            action: 'AGENT_USER_CREATED', tableName: 'agents', recordId: agentId, newValues: { userId, agentCode },
        });
        return { success: true, data: { userId } };
    });
    // Read-only migration audit (spec §23): surfaces pre-existing `users` rows
    // that were created the old, disconnected way (typed directly into User
    // List, never linked to an Agent record) alongside any Agent that looks
    // like it MIGHT be the same person by name/phone/email. Informational
    // only — nothing here writes to the database or auto-links anything;
    // an admin reviews the suggestions and links via the existing
    // agents:linkUser / Create Login flow if they agree it's a match.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:auditUnlinkedUsers', () => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees)
            return { success: false, error: 'Employee management access required' };
        const caller = authUser();
        if (resolveScopedAgentId(caller))
            return { success: false, error: 'Agents cannot run this report' };
        const db = (0, database_1.getDb)();
        const isGlobalManage = Boolean(perms.all);
        const branchFilter = isGlobalManage ? '' : 'WHERE u.branch_id = ?';
        const branchParams = isGlobalManage ? [] : [caller.branch_id];
        const unlinkedUsers = db.prepare(`
      SELECT u.id, u.name, u.email, u.branch_id, b.name as branch_name, r.name as role_name, u.created_at
      FROM users u
      LEFT JOIN branches b ON b.id = u.branch_id
      LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id NOT IN (SELECT user_id FROM agents WHERE user_id IS NOT NULL)
        ${branchFilter ? 'AND u.branch_id = ?' : ''}
      ORDER BY u.name
    `).all(...(branchFilter ? branchParams : []));
        const unlinkedAgents = db.prepare(`
      SELECT id, code, name, phone, email, branch_id, status FROM agents
      WHERE user_id IS NULL ${isGlobalManage ? '' : 'AND branch_id = ?'}
    `).all(...(isGlobalManage ? [] : [caller.branch_id]));
        const norm = (v) => String(v || '').trim().toLowerCase();
        const results = unlinkedUsers.map(u => {
            const suggestions = unlinkedAgents.filter(a => {
                if (String(a.branch_id || '') !== String(u.branch_id || ''))
                    return false;
                const nameMatch = norm(a.name) && norm(a.name) === norm(u.name);
                const emailMatch = norm(a.email) && norm(a.email) === norm(u.email);
                return nameMatch || emailMatch;
            }).map(a => ({ id: a.id, code: a.code, name: a.name, phone: a.phone, email: a.email, status: a.status }));
            return { ...u, possibleAgentMatches: suggestions };
        });
        return {
            success: true,
            data: {
                unlinkedUserCount: results.length,
                unlinkedAgentCount: unlinkedAgents.length,
                users: results,
            },
        };
    });
    // Flips a 'pending' agent to 'active'. Ordinary agent creation still
    // defaults straight to 'active' (unchanged) — this only matters for an
    // agent explicitly left pending (e.g. a manager choosing "Save as
    // Pending" instead of activating immediately), giving Managers a real,
    // separate "Approve" action distinct from Create/Activate/Deactivate.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:approve', async (_e, id) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees && !perms.chits)
            return { success: false, error: 'Employee management access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        if (resolveScopedAgentId(caller)) {
            return { success: false, error: 'Agents cannot approve agent profiles' };
        }
        const existing = db.prepare('SELECT id, name, branch_id, status, user_id FROM agents WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Agent not found' };
        const isGlobalManage = Boolean(perms.all);
        if (!isGlobalManage && String(existing.branch_id || '') !== String(caller.branch_id || '')) {
            return { success: false, error: 'You do not have access to this agent' };
        }
        if (existing.status !== 'pending')
            return { success: false, error: `This agent is already ${existing.status} — nothing to approve` };
        db.prepare(`UPDATE agents SET status='active', updated_at=datetime('now') WHERE id=?`).run(id);
        await (0, syncQueue_1.enqueuSync)('agents', id, 'UPDATE', { id, status: 'active' });
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, branchId: existing.branch_id || null,
            action: 'AGENT_APPROVED', tableName: 'agents', recordId: id,
        });
        if (existing.user_id) {
            (0, notifications_1.createNotification)('agent_approved', 'Agent Approval Completed', `${existing.name}, your agent profile has been approved and is now active.`, { agentId: id }, { userId: existing.user_id });
        }
        return { success: true };
    });
    // Hard-delete only when nothing references this agent anywhere in the
    // system (matches products:permanentDelete's pattern) — otherwise block
    // and point the caller at the Active/Inactive toggle instead, since an
    // agent tied to real invoices/schemes/commission history must stay for
    // audit purposes.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:delete', async (_e, id) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees && !perms.chits)
            return { success: false, error: 'Employee management access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const existing = db.prepare('SELECT id, branch_id, name FROM agents WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Agent not found' };
        const isGlobalManage = Boolean(perms.all);
        if (!isGlobalManage && String(existing.branch_id || '') !== String(caller.branch_id || '')) {
            return { success: false, error: 'You do not have access to this agent' };
        }
        const refs = [
            { label: 'invoice(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM invoices WHERE agent_id=?').get(id).c },
            { label: 'Smart Buy scheme(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM chit_schemes WHERE agent_id=?').get(id).c },
            { label: 'Smart Buy member(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM chit_members WHERE agent_id=?').get(id).c },
            { label: 'contribution(s) collected', cnt: db.prepare('SELECT COUNT(*) as c FROM chit_contributions WHERE collected_by_agent_id=?').get(id).c },
            { label: 'commission ledger entry/entries', cnt: db.prepare('SELECT COUNT(*) as c FROM commission_ledger WHERE registration_agent_id=? OR sales_agent_id=?').get(id, id).c },
            { label: 'remittance(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM agent_remittances WHERE agent_id=?').get(id).c },
        ];
        const blocking = refs.find(r => r.cnt > 0);
        if (blocking) {
            return { success: false, error: `Cannot delete — referenced by ${blocking.cnt} ${blocking.label}. Mark the agent Inactive instead.` };
        }
        db.prepare('DELETE FROM agents WHERE id=?').run(id);
        await (0, syncQueue_1.enqueuSync)('agents', id, 'DELETE', { id });
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, branchId: existing.branch_id || null,
            action: 'AGENT_DELETED', tableName: 'agents', recordId: id, oldValues: { name: existing.name },
        });
        return { success: true };
    });
    // Links (or unlinks, when userId is null) an agent record to a users row
    // so the agent can sign in and see only their own Smart Buy data. Kept as
    // a dedicated handler rather than folded into agents:update, which has no
    // field allow-list — user_id is deliberately not reachable through it.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:linkUser', async (_e, agentId, userId) => {
        {
            const perms = currentPerms();
            if (!perms.all && !perms.employees)
                return { success: false, error: 'Employee management access required' };
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const agent = db.prepare('SELECT id, branch_id FROM agents WHERE id = ?').get(agentId);
            if (!agent)
                return { success: false, error: 'Agent not found' };
            const isGlobalManage = Boolean(perms.all);
            if (!isGlobalManage && String(agent.branch_id || '') !== String(caller.branch_id || '')) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            if (userId) {
                const user = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
                if (!user)
                    return { success: false, error: 'User not found' };
                const alreadyLinked = db.prepare('SELECT id FROM agents WHERE user_id = ? AND id <> ?').get(userId, agentId);
                if (alreadyLinked)
                    return { success: false, error: 'This user account is already linked to another agent' };
            }
            db.prepare(`UPDATE agents SET user_id = ?, updated_at = datetime('now') WHERE id = ?`).run(userId || null, agentId);
            await (0, syncQueue_1.enqueuSync)('agents', agentId, 'UPDATE', { id: agentId, user_id: userId || null });
            (0, auditLog_1.logAudit)(db, {
                userId: caller.id || null, branchId: agent.branch_id || null,
                action: userId ? 'AGENT_LOGIN_LINKED' : 'AGENT_LOGIN_UNLINKED', tableName: 'agents', recordId: agentId,
                newValues: { linkedUserId: userId || null },
            });
            return { success: true };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:downloadTemplate', async () => {
        {
            const perms = currentPerms();
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            const saveResult = await electron_1.dialog.showSaveDialog({
                title: 'Save Agent Import Template',
                defaultPath: 'agent-import-template.xlsx',
                filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
            });
            if (saveResult.canceled || !saveResult.filePath)
                return { success: false, cancelled: true };
            const wb = XLSX.utils.book_new();
            const sample = [
                { 'Code': 'AG-100', 'Name': 'Ravi Kumar', 'Phone': '0771234567', 'Email': '', 'NIC': '', 'Default Commission %': 5, 'Monthly Target': 50000, 'Notes': '' },
                { 'Code': '', 'Name': '', 'Phone': '', 'Email': '', 'NIC': '', 'Default Commission %': '', 'Monthly Target': '', 'Notes': '' },
            ];
            const ws = XLSX.utils.json_to_sheet(sample);
            ws['!cols'] = [{ wch: 12 }, { wch: 22 }, { wch: 16 }, { wch: 26 }, { wch: 16 }, { wch: 18 }, { wch: 14 }, { wch: 24 }];
            XLSX.utils.book_append_sheet(wb, ws, 'Agents');
            const instructions = XLSX.utils.aoa_to_sheet([
                ['Column', 'Required', 'Rules'],
                ['Code', 'Yes', 'Short unique code, e.g. AG-101. Must not already exist.'],
                ['Name', 'Yes', 'Agent full name'],
                ['Phone', 'No', 'Free text'],
                ['Email', 'No', 'Free text'],
                ['NIC', 'No', 'Free text'],
                ['Default Commission %', 'No', 'Number 0-100, defaults to 0. Auto-fills at POS checkout but stays editable.'],
                ['Monthly Target', 'No', 'Number (Rs.), defaults to 0. Resets every calendar month.'],
                ['Notes', 'No', 'Free text'],
                [],
                ['Upload this file from Agent Management → Bulk Import. You can also open it in Google Sheets (File > Import > Upload) and re-export as .xlsx before uploading here.'],
            ]);
            instructions['!cols'] = [{ wch: 22 }, { wch: 10 }, { wch: 70 }];
            XLSX.utils.book_append_sheet(wb, instructions, 'Instructions');
            XLSX.writeFile(wb, saveResult.filePath);
            return { success: true, filePath: saveResult.filePath };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:importExcel', async () => {
        {
            const perms = currentPerms();
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            const { filePaths } = await electron_1.dialog.showOpenDialog({
                title: 'Select Agent Import File',
                filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }],
                properties: ['openFile'],
            });
            if (!filePaths || filePaths.length === 0)
                return { success: false, cancelled: true };
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const workbook = XLSX.readFile(filePaths[0]);
            const sheetName = workbook.SheetNames.find(n => n.toLowerCase() === 'agents') || workbook.SheetNames[0];
            const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
            let imported = 0;
            let skipped = 0;
            const errors = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const rowNum = i + 2;
                const code = importCell(row, 'Code').toUpperCase();
                const name = importCell(row, 'Name');
                const phone = importCell(row, 'Phone');
                const email = importCell(row, 'Email');
                const nic = importCell(row, 'NIC');
                const pctRaw = importCell(row, 'Default Commission %', 'Commission %');
                const targetRaw = importCell(row, 'Monthly Target', 'Target');
                const notes = importCell(row, 'Notes');
                if (!code && !name)
                    continue; // fully blank row
                if (!code) {
                    errors.push(`Row ${rowNum}: code is required`);
                    skipped++;
                    continue;
                }
                if (!name) {
                    errors.push(`Row ${rowNum}: name is required`);
                    skipped++;
                    continue;
                }
                if (codeTaken(db, code)) {
                    errors.push(`Row ${rowNum}: code "${code}" already in use`);
                    skipped++;
                    continue;
                }
                try {
                    const id = crypto_1.default.randomUUID();
                    const safe = {
                        id, code, name,
                        phone: phone || null,
                        email: email || null,
                        nic: nic || null,
                        branch_id: caller.branch_id || null,
                        default_commission_pct: Number(pctRaw) || 0,
                        monthly_target: Number(targetRaw) || 0,
                        status: 'active',
                        notes: notes || null,
                        created_by: caller.id || null,
                    };
                    db.prepare(`
            INSERT INTO agents (id, code, name, phone, email, nic, branch_id, default_commission_pct, monthly_target, status, notes, created_by)
            VALUES (@id, @code, @name, @phone, @email, @nic, @branch_id, @default_commission_pct, @monthly_target, @status, @notes, @created_by)
          `).run(safe);
                    await (0, syncQueue_1.enqueuSync)('agents', id, 'INSERT', safe);
                    imported++;
                }
                catch (err) {
                    errors.push(`Row ${rowNum}: ${err.message}`);
                    skipped++;
                }
            }
            if (imported > 0) {
                (0, auditLog_1.logAudit)(db, {
                    userId: caller.id || null, branchId: caller.branch_id || null,
                    action: 'AGENTS_BULK_IMPORTED', tableName: 'agents', recordId: null,
                    newValues: { imported, skipped },
                });
            }
            return { success: true, imported, skipped, errors: errors.slice(0, 50) };
        }
    });
    // Per-agent sales/commission report: header stats, current-month target
    // progress, per-product breakdown (commission allocated proportionally by
    // line value — there is no true per-line commission column today), and a
    // flat invoice list for the downloadable detail section. Matches agents to
    // invoices by agent_code text (case/whitespace-insensitive), never by the
    // agent_id FK alone, so historical invoices predating the agents table
    // still surface correctly.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:report', (_e, filters) => {
        {
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const perms = currentPerms(caller);
            // Same access gate as every other agent-management handler in this
            // file (create/update/list) — this was missing entirely, which let
            // ANY authenticated session (including an unrelated Agent-portal
            // login) read any agent's commission/invoice report.
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            const isGlobal = Boolean(perms.all);
            const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(filters.agentId);
            if (!agent)
                return { success: false, error: 'Agent not found' };
            if (!isGlobal && String(agent.branch_id || '') !== String(caller.branch_id || '')) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            // An Agent-portal session may only ever pull their own report —
            // mirrors agents:get's identical guard.
            const scopedAgentId = resolveScopedAgentId(caller);
            if (scopedAgentId && scopedAgentId !== filters.agentId) {
                return { success: false, error: 'You do not have access to this agent' };
            }
            // Non-global callers can't widen the branch filter past their own
            // branch via a client-supplied override (mirrors chits.ts's
            // resolveScopedBranchId pattern).
            const branchId = isGlobal ? filters.branchId : caller.branch_id;
            const conditions = [`UPPER(TRIM(i.agent_code)) = UPPER(TRIM(?))`, `i.status = 'completed'`];
            const params = [agent.code];
            if (branchId) {
                conditions.push('i.branch_id = ?');
                params.push(branchId);
            }
            if (filters.dateFrom) {
                conditions.push("date(i.created_at,'+330 minutes') >= date(?)");
                params.push(filters.dateFrom);
            }
            if (filters.dateTo) {
                conditions.push("date(i.created_at,'+330 minutes') <= date(?)");
                params.push(filters.dateTo);
            }
            const where = `WHERE ${conditions.join(' AND ')}`;
            const stats = db.prepare(`
        SELECT COUNT(*) as invoice_count,
          COALESCE(SUM(i.total_amount), 0) as sales_total,
          COALESCE(SUM(i.agent_commission_amount), 0) as commission_total
        FROM invoices i
        ${where}
      `).get(...params);
            const monthConditions = [`UPPER(TRIM(i.agent_code)) = UPPER(TRIM(?))`, `i.status = 'completed'`, `strftime('%Y-%m', i.created_at, '+330 minutes') = strftime('%Y-%m', 'now', '+330 minutes')`];
            const monthParams = [agent.code];
            if (branchId) {
                monthConditions.push('i.branch_id = ?');
                monthParams.push(branchId);
            }
            const monthSales = db.prepare(`
        SELECT COALESCE(SUM(i.total_amount), 0) as sales_total
        FROM invoices i
        WHERE ${monthConditions.join(' AND ')}
      `).get(...monthParams);
            const target = Number(agent.monthly_target) || 0;
            const achieved = Number(monthSales.sales_total) || 0;
            const targetProgress = {
                target,
                achieved,
                pct: target > 0 ? Math.min(999, Math.round((achieved / target) * 1000) / 10) : 0,
            };
            const products = db.prepare(`
        SELECT p.id as product_id, p.name as product_name, p.sku,
          COALESCE(SUM(ii.quantity), 0) as qty_sold,
          COALESCE(SUM(ii.line_total), 0) as line_sales_total,
          COALESCE(SUM(CASE WHEN i.total_amount > 0
            THEN ii.line_total / i.total_amount * i.agent_commission_amount
            ELSE 0 END), 0) as commission_allocated
        FROM invoices i
        JOIN invoice_items ii ON ii.invoice_id = i.id
        LEFT JOIN products p ON p.id = ii.product_id
        ${where}
        GROUP BY ii.product_id
        ORDER BY commission_allocated DESC
      `).all(...params);
            const invoices = db.prepare(`
        SELECT i.invoice_number, i.created_at, b.name as branch_name,
          c.name as customer_name, i.total_amount, i.agent_commission_pct, i.agent_commission_amount
        FROM invoices i
        LEFT JOIN branches b ON b.id = i.branch_id
        LEFT JOIN customers c ON c.id = i.customer_id
        ${where}
        ORDER BY i.created_at DESC
        LIMIT 1000
      `).all(...params);
            return { success: true, data: { agent, stats, targetProgress, products, invoices } };
        }
    });
    // One row per agent for the list page — LEFT JOINed from agents so agents
    // with zero sales in the range still appear.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'agents:reportAllSummary', (_e, filters = {}) => {
        {
            const db = (0, database_1.getDb)();
            const caller = authUser();
            const perms = currentPerms(caller);
            // Same missing gate as agents:report — this lists EVERY agent's
            // commission/sales totals, so it needed a permission check even more.
            if (!perms.all && !perms.employees && !perms.chits)
                return { success: false, error: 'Employee management access required' };
            const isGlobal = Boolean(perms.all);
            const branchId = isGlobal ? filters.branchId : caller.branch_id;
            const invoiceConditions = [`UPPER(TRIM(i.agent_code)) = UPPER(TRIM(a.code))`, `i.status = 'completed'`];
            const params = [];
            if (filters.dateFrom) {
                invoiceConditions.push("date(i.created_at,'+330 minutes') >= date(?)");
                params.push(filters.dateFrom);
            }
            if (filters.dateTo) {
                invoiceConditions.push("date(i.created_at,'+330 minutes') <= date(?)");
                params.push(filters.dateTo);
            }
            const agentConditions = [];
            const agentParams = [];
            if (branchId) {
                agentConditions.push('a.branch_id = ?');
                agentParams.push(branchId);
            }
            // An Agent-portal session only ever sees their own row in this list.
            const scopedAgentId = resolveScopedAgentId(caller);
            if (scopedAgentId) {
                agentConditions.push('a.id = ?');
                agentParams.push(scopedAgentId);
            }
            const agentWhere = agentConditions.length ? `WHERE ${agentConditions.join(' AND ')}` : '';
            const rows = db.prepare(`
        SELECT a.id, a.code, a.name, a.branch_id, a.monthly_target, a.status,
          a.phone, a.email, a.nic, a.etf_number, a.epf_number, a.date_of_birth,
          a.position, a.region_id, a.appointment_date, a.missing_documents, a.notes,
          a.user_id, b.name as branch_name, rg.name as region_name, z.name as zone_name,
          COALESCE(SUM(i.total_amount), 0) as sales_total,
          COALESCE(SUM(i.agent_commission_amount), 0) as commission_total,
          COUNT(i.id) as invoice_count
        FROM agents a
        LEFT JOIN invoices i ON ${invoiceConditions.join(' AND ')}
        LEFT JOIN branches b ON b.id = a.branch_id
        LEFT JOIN regions rg ON rg.id = a.region_id
        LEFT JOIN zones z ON z.id = rg.zone_id
        ${agentWhere}
        GROUP BY a.id
        ORDER BY sales_total DESC
      `).all(...params, ...agentParams);
            return { success: true, data: rows };
        }
    });
}
