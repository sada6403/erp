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
exports.registerCustomerHandlers = registerCustomerHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const XLSX = __importStar(require("xlsx"));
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
const PHONE_RE = /^\+?\d{9,12}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NIC_RE = /^(\d{9}[vVxX]|\d{12})$/;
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
// Branch scoping shared by every customer read below — a non-global caller
// (branch_id set, no `all` permission) is restricted to their own branch's
// customers plus any legacy/shared customer with a NULL branch_id. This was
// previously entirely absent on the read side (only `customers:update` had
// it), so any authenticated branch user could read another branch's full
// customer PII (phone, NIC, address, outstanding credit) by ID, search, or
// listing — a real cross-branch data leak, not just a UI gap.
function branchScope(caller, perms) {
    const isGlobal = Boolean(perms.all);
    const branchId = caller.branch_id;
    if (isGlobal || !branchId)
        return { clause: '' };
    return { clause: ' AND (branch_id = ? OR branch_id IS NULL)', param: branchId };
}
function registerCustomerHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const perms = currentPerms(caller);
        const isGlobal = Boolean(perms.all);
        let sql = 'SELECT * FROM customers WHERE 1=1';
        const params = [];
        if (isGlobal) {
            // Only a global caller may request another branch's customers explicitly.
            if (filters.branch_id) {
                sql += ' AND branch_id = ?';
                params.push(filters.branch_id);
            }
        }
        else if (caller.branch_id) {
            sql += ' AND (branch_id = ? OR branch_id IS NULL)';
            params.push(caller.branch_id);
        }
        sql += ' ORDER BY name LIMIT 500';
        return { success: true, data: db.prepare(sql).all(...params) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:search', (_e, query) => {
        const db = (0, database_1.getDb)();
        const { clause, param } = branchScope(authUser(), currentPerms());
        const q = `%${query}%`;
        const params = [q, q, q, q];
        if (param)
            params.push(param);
        const rows = db.prepare(`
      SELECT * FROM customers
      WHERE (name LIKE ? OR phone LIKE ? OR email LIKE ? OR nic LIKE ?)${clause}
      ORDER BY name LIMIT 30
    `).all(...params);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:get', (_e, id) => {
        const db = (0, database_1.getDb)();
        const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
        if (!row)
            return { success: true, data: undefined };
        const caller = authUser();
        const perms = currentPerms(caller);
        if (!perms.all && caller.branch_id && row.branch_id && String(row.branch_id) !== String(caller.branch_id)) {
            return { success: false, error: 'Cannot access a customer from another branch' };
        }
        return { success: true, data: row };
    });
    // Match an existing customer by phone OR NIC — used to avoid creating
    // duplicate customer records (e.g. when enrolling someone into a chit
    // scheme who is already a walk-in customer). Returns up to 5 matches;
    // if phone and NIC each match a different person, both are returned so
    // the caller can disambiguate rather than silently picking one.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:findByPhoneOrNic', (_e, payload) => {
        const db = (0, database_1.getDb)();
        const phone = String(payload?.phone || '').trim();
        const nic = String(payload?.nic || '').trim();
        if (!phone && !nic)
            return { success: true, data: [] };
        const conditions = [];
        const params = [];
        if (phone) {
            conditions.push('phone = ?');
            params.push(phone);
        }
        if (nic) {
            conditions.push('nic = ?');
            params.push(nic);
        }
        const rows = db.prepare(`
      SELECT * FROM customers WHERE ${conditions.join(' OR ')} ORDER BY name LIMIT 5
    `).all(...params);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:create', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const authUser = store.get('auth_user');
        const id = crypto_1.default.randomUUID();
        const safe = {
            id,
            branch_id: payload.branch_id || authUser?.branch_id || null,
            name: payload.name || '',
            phone: payload.phone || null,
            email: payload.email || null,
            address: payload.address || null,
            nic: payload.nic || null,
            notes: payload.notes || null,
        };
        db.prepare(`
        INSERT INTO customers (id, branch_id, name, phone, email, address, nic, notes)
        VALUES (@id, @branch_id, @name, @phone, @email, @address, @nic, @notes)
      `).run(safe);
        await (0, syncQueue_1.enqueuSync)('customers', id, 'INSERT', safe);
        return { success: true, data: { id } };
    });
    // Was a fully open `UPDATE customers SET <any renderer-supplied field> WHERE
    // id=?` — no permission check, no branch check, and no field allowlist
    // (a caller could set outstanding_due/branch_id directly, not just the
    // editable profile fields the Customer form actually exposes).
    const CUSTOMER_UPDATE_ALLOWED_FIELDS = ['name', 'phone', 'email', 'address', 'nic', 'notes', 'credit_limit'];
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:update', async (_e, id, payload) => {
        const perms = currentPerms();
        if (!perms.all && !perms.customers)
            return { success: false, error: 'Customer management access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const existing = db.prepare('SELECT id, branch_id FROM customers WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Customer not found' };
        if (!perms.all && caller.branch_id && String(existing.branch_id || '') !== String(caller.branch_id || '')) {
            return { success: false, error: 'Cannot edit a customer from another branch' };
        }
        const update = {};
        for (const k of CUSTOMER_UPDATE_ALLOWED_FIELDS)
            if (payload[k] !== undefined)
                update[k] = payload[k];
        if (update.credit_limit !== undefined)
            update.credit_limit = Number(update.credit_limit) || 0;
        const fields = Object.keys(update).map(k => `${k} = @${k}`).join(', ');
        if (fields)
            db.prepare(`UPDATE customers SET ${fields}, updated_at = datetime('now') WHERE id = @id`).run({ ...update, id });
        await (0, syncQueue_1.enqueuSync)('customers', id, 'UPDATE', { id, ...update });
        return { success: true };
    });
    // Hard-delete only when nothing references this customer anywhere in the
    // system (matches products:permanentDelete / agents:delete's pattern) —
    // otherwise block with a descriptive error naming what's still tied to
    // them. Unlike agents/schemes, customers have no active/inactive concept
    // today, so there's no soft-delete alternative to offer.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:delete', async (_e, id) => {
        const perms = currentPerms();
        if (!perms.all && !perms.customers)
            return { success: false, error: 'Customer management access required' };
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const existing = db.prepare('SELECT id, branch_id, name FROM customers WHERE id = ?').get(id);
        if (!existing)
            return { success: false, error: 'Customer not found' };
        if (!perms.all && caller.branch_id && existing.branch_id && String(existing.branch_id) !== String(caller.branch_id)) {
            return { success: false, error: 'Cannot delete a customer from another branch' };
        }
        const refs = [
            { label: 'invoice(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM invoices WHERE customer_id=?').get(id).c },
            { label: 'Smart Buy membership(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM chit_members WHERE customer_id=?').get(id).c },
            { label: 'credit ledger entry/entries', cnt: db.prepare('SELECT COUNT(*) as c FROM credit_ledger WHERE customer_id=?').get(id).c },
            { label: 'installment(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM installments WHERE customer_id=?').get(id).c },
            { label: 'coupon(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM coupons WHERE customer_id=?').get(id).c },
            { label: 'loyalty transaction(s)', cnt: db.prepare('SELECT COUNT(*) as c FROM loyalty_transactions WHERE customer_id=?').get(id).c },
        ];
        const blocking = refs.find(r => r.cnt > 0);
        if (blocking) {
            return { success: false, error: `Cannot delete — this customer has ${blocking.cnt} ${blocking.label}. Customers with billing/membership history can't be removed.` };
        }
        db.prepare('DELETE FROM customers WHERE id=?').run(id);
        await (0, syncQueue_1.enqueuSync)('customers', id, 'DELETE', { id });
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, branchId: existing.branch_id || null,
            action: 'CUSTOMER_DELETED', tableName: 'customers', recordId: id, oldValues: { name: existing.name },
        });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:downloadTemplate', async () => {
        const saveResult = await electron_1.dialog.showSaveDialog({
            title: 'Save Customer Import Template',
            defaultPath: 'customer-import-template.xlsx',
            filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
        });
        if (saveResult.canceled || !saveResult.filePath)
            return { success: false, cancelled: true };
        const wb = XLSX.utils.book_new();
        const sample = [
            { 'Name': 'Kumaran Silva', 'Phone': '0771234567', 'NIC': '199012345678', 'Email': 'kumaran@example.com', 'Address': '12 Galle Road, Colombo', 'Credit Limit': 0, 'Notes': '' },
            { 'Name': '', 'Phone': '', 'NIC': '', 'Email': '', 'Address': '', 'Credit Limit': '', 'Notes': '' },
        ];
        const ws = XLSX.utils.json_to_sheet(sample);
        ws['!cols'] = [{ wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 26 }, { wch: 30 }, { wch: 12 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, ws, 'Customers');
        const instructions = XLSX.utils.aoa_to_sheet([
            ['Column', 'Required', 'Rules'],
            ['Name', 'Yes', 'Full customer name'],
            ['Phone', 'Yes', '9-12 digits, optionally starting with +'],
            ['NIC', 'No', 'Sri Lankan NIC — 9 digits + V/X, or 12 digits'],
            ['Email', 'No', 'Must be a valid email if provided'],
            ['Address', 'Yes', 'Free text'],
            ['Credit Limit', 'No', 'Number, defaults to 0'],
            ['Notes', 'No', 'Free text'],
            [],
            ['Delete the sample row before uploading, or leave it — the importer skips fully blank rows.'],
            ['Upload this file from Customers → Bulk Import. You can also open it in Google Sheets (File > Import > Upload) and re-export as .xlsx before uploading here.'],
        ]);
        instructions['!cols'] = [{ wch: 16 }, { wch: 10 }, { wch: 60 }];
        XLSX.utils.book_append_sheet(wb, instructions, 'Instructions');
        XLSX.writeFile(wb, saveResult.filePath);
        return { success: true, filePath: saveResult.filePath };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:importExcel', async () => {
        const { filePaths } = await electron_1.dialog.showOpenDialog({
            title: 'Select Customer Import File',
            filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }],
            properties: ['openFile'],
        });
        if (!filePaths || filePaths.length === 0)
            return { success: false, cancelled: true };
        const db = (0, database_1.getDb)();
        const authUserRow = store.get('auth_user');
        const workbook = XLSX.readFile(filePaths[0]);
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
        let imported = 0;
        let skipped = 0;
        const errors = [];
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const rowNum = i + 2; // header is row 1
            const name = importCell(row, 'Name', 'Full Name');
            const phone = importCell(row, 'Phone', 'Mobile', 'Mobile Number').replace(/[\s-]/g, '');
            const nic = importCell(row, 'NIC');
            const email = importCell(row, 'Email');
            const address = importCell(row, 'Address');
            const creditLimitRaw = importCell(row, 'Credit Limit');
            const notes = importCell(row, 'Notes');
            if (!name && !phone && !address)
                continue; // fully blank row
            if (!name) {
                errors.push(`Row ${rowNum}: name is required`);
                skipped++;
                continue;
            }
            if (!phone) {
                errors.push(`Row ${rowNum}: phone is required`);
                skipped++;
                continue;
            }
            if (!PHONE_RE.test(phone)) {
                errors.push(`Row ${rowNum}: invalid phone "${phone}"`);
                skipped++;
                continue;
            }
            if (!address) {
                errors.push(`Row ${rowNum}: address is required`);
                skipped++;
                continue;
            }
            if (email && !EMAIL_RE.test(email)) {
                errors.push(`Row ${rowNum}: invalid email "${email}"`);
                skipped++;
                continue;
            }
            if (nic && !NIC_RE.test(nic)) {
                errors.push(`Row ${rowNum}: invalid NIC "${nic}"`);
                skipped++;
                continue;
            }
            const id = crypto_1.default.randomUUID();
            const safe = {
                id,
                branch_id: authUserRow?.branch_id || null,
                name,
                phone,
                email: email || null,
                address,
                nic: nic || null,
                notes: notes || null,
            };
            try {
                db.prepare(`
            INSERT INTO customers (id, branch_id, name, phone, email, address, nic, notes)
            VALUES (@id, @branch_id, @name, @phone, @email, @address, @nic, @notes)
          `).run(safe);
                if (creditLimitRaw) {
                    const creditLimit = Number(creditLimitRaw) || 0;
                    if (creditLimit)
                        db.prepare('UPDATE customers SET credit_limit = ? WHERE id = ?').run(creditLimit, id);
                }
                await (0, syncQueue_1.enqueuSync)('customers', id, 'INSERT', safe);
                imported++;
            }
            catch (err) {
                errors.push(`Row ${rowNum}: ${err.message}`);
                skipped++;
            }
        }
        return { success: true, imported, skipped, errors: errors.slice(0, 50) };
    });
    // Shared guard for the three by-customer-id detail reads below: resolve
    // the customer's branch and reject cross-branch access the same way
    // `customers:get` does, before running the detail query.
    function assertCustomerAccess(db, id) {
        const row = db.prepare('SELECT branch_id FROM customers WHERE id = ?').get(id);
        if (!row)
            return {};
        const caller = authUser();
        const perms = currentPerms(caller);
        if (!perms.all && caller.branch_id && row.branch_id && String(row.branch_id) !== String(caller.branch_id)) {
            return { error: 'Cannot access a customer from another branch' };
        }
        return {};
    }
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:history', (_e, id) => {
        const db = (0, database_1.getDb)();
        const access = assertCustomerAccess(db, id);
        if (access.error)
            return { success: false, error: access.error };
        const invoices = db.prepare(`
      SELECT i.*, COUNT(ii.id) as item_count
      FROM invoices i
      LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
      WHERE i.customer_id = ? AND i.status = 'completed'
      GROUP BY i.id ORDER BY i.created_at DESC LIMIT 50
    `).all(id);
        return { success: true, data: invoices };
    });
    // Every Chit Fund scheme this customer belongs to, with enough context
    // (product, branch, agent) to answer "what is this person buying, where,
    // and through which agent" without leaving the customer's own record.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:chitMemberships', (_e, id) => {
        const db = (0, database_1.getDb)();
        const access = assertCustomerAccess(db, id);
        if (access.error)
            return { success: false, error: access.error };
        const rows = db.prepare(`
      SELECT m.id, m.scheme_id, m.join_order, m.status, m.contributions_paid,
        m.is_early_redemption, m.won_cycle_no, m.voucher_id,
        cs.scheme_number, cs.name as scheme_name, cs.chit_value, cs.contribution_amount,
        b.name as branch_name,
        p.name as product_name,
        COALESCE(ma.name, sa.name) as agent_name, COALESCE(ma.code, sa.code) as agent_code,
        vc.code as voucher_code, vc.balance as voucher_balance, vc.status as voucher_status,
        vc.initial_value as voucher_value
      FROM chit_members m
      JOIN chit_schemes cs ON cs.id = m.scheme_id
      LEFT JOIN branches b ON b.id = cs.branch_id
      LEFT JOIN products p ON p.id = cs.product_id
      LEFT JOIN agents sa ON sa.id = cs.agent_id
      LEFT JOIN agents ma ON ma.id = m.agent_id
      LEFT JOIN coupons vc ON vc.id = m.voucher_id
      WHERE m.customer_id = ?
      ORDER BY m.created_at DESC
    `).all(id);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'customers:installments', (_e, id) => {
        const db = (0, database_1.getDb)();
        const access = assertCustomerAccess(db, id);
        if (access.error)
            return { success: false, error: access.error };
        const rows = db.prepare(`
      SELECT inst.*, i.invoice_number
      FROM installments inst
      LEFT JOIN invoices i ON i.id = inst.invoice_id
      WHERE inst.customer_id = ?
      ORDER BY inst.created_at DESC
    `).all(id);
        return { success: true, data: rows };
    });
}
