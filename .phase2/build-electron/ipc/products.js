"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerProductHandlers = registerProductHandlers;
const productOutbox_1 = require("../services/productOutbox");
const catalogueLayers_1 = require("../services/catalogueLayers");
const productSku_1 = require("../services/productSku");
const supermarketModule_1 = require("../services/supermarketModule");
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const syncQueue_1 = require("../services/syncQueue");
const stockSync_1 = require("../services/stockSync");
const stockMovement_1 = require("../services/stockMovement");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const cloudApi_1 = require("../services/cloudApi");
const s3Service_1 = require("../services/s3Service");
const settings_1 = require("./settings");
const catalog_1 = require("../lib/catalog");
const ipcHandler_1 = require("./ipcHandler");
const branchAccess_1 = require("../services/branchAccess");
const pendingBranchStocks_1 = require("../services/pendingBranchStocks");
const productSpreadsheet_1 = require("../services/productSpreadsheet");
const furnitureImportPreview_1 = require("../services/furnitureImportPreview");
const batchInventory_1 = require("../services/batchInventory");
const openingBatch_1 = require("../services/openingBatch");
const productBarcodes_1 = require("../services/productBarcodes");
const keywordSearch_1 = require("../lib/keywordSearch");
const keywords_1 = require("../services/keywords");
const keywords_2 = require("./keywords");
const store = (0, companyWorkspace_1.createCompanyStore)();
const keywordIndexes = new WeakMap();
function withSellingLayers(row, branchId) {
    if (!row || !(0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
        return row;
    const product = row;
    const branch = branchId || String(getAuthUser()?.branch_id || '');
    return { ...product, selling_layers: (0, batchInventory_1.getSellingLayers)((0, database_1.getDb)(), String(product.id), branch) };
}
function getAuthUser() {
    return store.get('auth_user');
}
function isSuperAdmin(user) {
    if (!user)
        return false;
    const perms = user.role?.permissions
        || user.permissions
        || {};
    return Boolean(perms.all);
}
function csvCell(value) {
    const text = String(value ?? '');
    if (/[",\r\n]/.test(text))
        return `"${text.replace(/"/g, '""')}"`;
    return text;
}
function normHeader(v) {
    return String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}
function cleanText(v) {
    return String(v ?? '').replace(/\s+/g, ' ').trim();
}
function parseNumber(v) {
    const n = parseFloat(String(v ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
}
function parseInteger(v) {
    const n = parseInt(String(v ?? '').replace(/,/g, '').trim(), 10);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
}
function getColumn(row, ...aliases) {
    const keys = Object.keys(row);
    for (const alias of aliases) {
        const found = keys.find(k => normHeader(k) === normHeader(alias));
        if (found)
            return cleanText(row[found]);
    }
    return '';
}
function hasColumn(db, table, column) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    return cols.some(c => c.name === column);
}
function isWooCommerceExport(rows) {
    if (!rows.length)
        return false;
    const headers = Object.keys(rows[0]).map(normHeader);
    return (headers.includes('type') &&
        headers.includes('regularprice') &&
        headers.includes('categories') &&
        headers.includes('instock?'));
}
// The daily supplier stock sheet this company actually uses: exactly two
// columns, no header row at all — column A is their own item code, column B
// the item name (e.g. "DWJ01" / "Water Jug -01"). `sheet_to_json`'s default
// first-row-as-header behaviour treats the first real product as the
// "header" and produces column keys that don't match any known field name —
// that mismatch (2 columns, neither recognizable as name/sku/price/etc.) is
// exactly the signal used here to detect this format and re-read the sheet
// with header:1 so the first row isn't silently dropped as data.
const KNOWN_COLUMN_ALIASES = new Set([
    'name', 'productname', 'itemname', 'sku', 'code', 'itemcode', 'productcode',
    'category', 'categoryname', 'supplier', 'suppliername', 'vendor',
    'price', 'sellingprice', 'saleprice', 'mrp', 'cost', 'costprice', 'purchaseprice',
    'barcode', 'ean', 'upc', 'unit', 'uom', 'measure',
    'stock', 'quantity', 'qty', 'openingstock', 'tax', 'taxrate', 'vat',
    'minstock', 'reorder', 'reorderlevel', 'description', 'desc', 'notes',
    'discount', 'discountpct', 'discountpercentage', 'discountpercent', 'discount_pct', 'discount_percentage',
]);
function isHeaderlessCodeNameFile(rows) {
    if (!rows.length)
        return false;
    const headers = Object.keys(rows[0]);
    if (headers.length !== 2)
        return false;
    return !headers.some(h => KNOWN_COLUMN_ALIASES.has(normHeader(h)));
}
function splitCategoryPaths(value) {
    return value
        .split(',')
        .map(path => path.split('>').map(cleanText).filter(Boolean))
        .filter(path => path.length > 0);
}
async function ensureCategoryPath(db, pathParts, syncOps) {
    let parentId = null;
    let categoryId = null;
    for (const part of pathParts) {
        const existing = db.prepare(`
      SELECT id FROM categories
      WHERE lower(name) = lower(?) AND COALESCE(parent_id, '') = COALESCE(?, '')
      LIMIT 1
    `).get(part, parentId);
        if (existing) {
            categoryId = existing.id;
        }
        else {
            categoryId = crypto_1.default.randomUUID();
            const normalized = (0, catalog_1.titleCase)(part);
            db.prepare(`
        INSERT INTO categories (id, parent_id, name, short_code, sort_order, is_active)
        VALUES (?, ?, ?, ?, 0, 1)
      `).run(categoryId, parentId, normalized, (0, catalog_1.categoryCodeFromName)(normalized));
            syncOps.push({
                table: 'categories',
                id: categoryId,
                operation: 'INSERT',
                data: { id: categoryId, parent_id: parentId, name: normalized, short_code: (0, catalog_1.categoryCodeFromName)(normalized), sort_order: 0, is_active: 1 },
            });
        }
        parentId = categoryId;
    }
    return categoryId;
}
function firstImage(value) {
    return cleanText(value.split(',')[0]) || null;
}
function hasExtraBarcodes(db) {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_barcodes'").get());
}
function registerProductHandlers(ipcMain) {
    const importSessions = new Map();
    const requireFurnitureImport = () => {
        if ((store.get('app_settings') || {}).business_type !== 'furniture')
            throw new Error('Import preview is available only for furniture companies');
        const user = getAuthUser();
        if (!user?.id || !(0, branchAccess_1.canManageAllBranchStock)((0, database_1.getDb)(), user))
            throw new Error('Main-branch inventory manager or Company Admin access required');
        if (!(0, database_1.getDb)().prepare('SELECT id FROM users WHERE id=? AND is_active=1').get(String(user.id)))
            throw new Error('Please sign in again before importing');
        return String(user.id);
    };
    const getImportSession = (id) => {
        const owner = requireFurnitureImport();
        const session = importSessions.get(id);
        if (!session || session.owner !== owner || session.workspace !== (0, companyWorkspace_1.getActiveWorkspaceDir)() || session.expires < Date.now()) {
            if (session?.owner === owner)
                importSessions.delete(id);
            throw new Error('Import preview expired or the company changed. Select the file again.');
        }
        return session;
    };
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:importPreview:open', async () => {
        const owner = requireFurnitureImport();
        const selected = await electron_1.dialog.showOpenDialog({ title: 'Select Furniture Excel for Preview', filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }], properties: ['openFile'] });
        if (selected.canceled || !selected.filePaths?.[0])
            return { success: false, error: 'Cancelled' };
        const XLSX = require('xlsx');
        const book = XLSX.readFile(selected.filePaths[0]);
        const sheets = Object.fromEntries(book.SheetNames.map((name) => [name, XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: '', raw: true })]));
        const available = Object.entries(sheets).filter(([, grid]) => grid.length).map(([name, grid]) => ({ name, rowCount: grid.length - 1, headerRow: (0, furnitureImportPreview_1.recommendFurnitureHeader)(grid) }));
        if (!available.length)
            return { success: false, error: 'No data found in file' };
        const preferred = available.find(sheet => /consolidated.*stock/i.test(sheet.name)) || available.find(sheet => /^(products|furniture stock)$/i.test(sheet.name)) || available.find(sheet => !/summary|instructions|read.?me|coverage|reconciliation/i.test(sheet.name)) || available[0];
        for (const [id, session] of importSessions)
            if (session.owner === owner || session.expires < Date.now())
                importSessions.delete(id);
        const sessionId = crypto_1.default.randomUUID();
        importSessions.set(sessionId, { owner, workspace: (0, companyWorkspace_1.getActiveWorkspaceDir)(), expires: Date.now() + 30 * 60000, fileName: path_1.default.basename(selected.filePaths[0]), sheets });
        const branches = (0, database_1.getDb)().prepare('SELECT id, name, code FROM branches WHERE is_active=1 ORDER BY name').all();
        return { success: true, data: { sessionId, fileName: path_1.default.basename(selected.filePaths[0]), sheets: available, selectedSheet: preferred.name, headerRow: preferred.headerRow, branches, ...(0, furnitureImportPreview_1.describeFurnitureSheet)(sheets[preferred.name], preferred.headerRow, branches) } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:importPreview:describe', (_e, request) => {
        const session = getImportSession(request.sessionId);
        const grid = session.sheets[request.sheetName];
        if (!grid)
            throw new Error('Sheet not found in selected workbook');
        session.review = undefined;
        const branches = (0, database_1.getDb)().prepare('SELECT name, code FROM branches').all();
        return { success: true, data: (0, furnitureImportPreview_1.describeFurnitureSheet)(grid, request.headerRow, branches) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:importPreview:review', (_e, request) => {
        const session = getImportSession(request.sessionId);
        session.review = undefined;
        const grid = session.sheets[request.sheetName];
        if (!grid)
            throw new Error('Sheet not found in selected workbook');
        if (!['fill_empty', 'override', 'skip'].includes(request.duplicateStrategy))
            throw new Error('Choose a valid existing-product strategy');
        const { rows, review } = (0, furnitureImportPreview_1.buildFurnitureImportReview)((0, database_1.getDb)(), grid, request.headerRow, request.mapping, request.duplicateStrategy, request.defaultBranchId);
        if (!review.errors.length) {
            const reviewId = crypto_1.default.randomUUID();
            session.review = { id: reviewId, rows, fingerprint: (0, furnitureImportPreview_1.furnitureImportFingerprint)((0, database_1.getDb)()), strategy: request.duplicateStrategy };
            review.reviewId = reviewId;
        }
        return { success: true, data: review };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:importPreview:cancel', (_e, id) => {
        const session = importSessions.get(id);
        if (session && session.owner === String(getAuthUser()?.id))
            importSessions.delete(id);
        return { success: true };
    });
    // One product's own configured pack/box unit (product_uom, is_base=0) per
    // row — a small, cheap dataset (one row per product that has a pack unit
    // configured, most don't). Lets POS/reports show "N box + M pcs" without
    // adding a per-product join to the much hotter products:list query below.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:uom:listAll', (_e, productIds) => {
        if (productIds !== undefined && (!Array.isArray(productIds) || productIds.length > 100 || productIds.some(id => typeof id !== 'string' || !id || id.length > 191)))
            throw new Error('Invalid product unit page');
        if (productIds?.length === 0)
            return { success: true, data: [] };
        const rows = (0, database_1.getDb)().prepare(`
      SELECT pu.product_id, pu.uom_name, pu.conversion_factor
      FROM product_uom pu
      WHERE ${productIds ? `pu.product_id IN (${productIds.map(() => '?').join(',')}) AND` : ''} pu.id = (
        SELECT id FROM product_uom
        WHERE product_id = pu.product_id AND is_base = 0 AND conversion_factor > 1
        ORDER BY sort_order LIMIT 1
      )
    `).all(...(productIds || []));
        return { success: true, data: rows };
    });
    // ─── PRODUCT ATTRIBUTES (BUSINESS-TYPE SPECIFIC) ──────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:attributes:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        let sql = 'SELECT * FROM product_attributes WHERE is_active = 1';
        const params = [];
        if (filters.business_type && filters.business_type !== 'all') {
            sql += " AND (business_type = ? OR business_type = 'all')";
            params.push(filters.business_type);
        }
        if (filters.category_id) {
            sql += ' AND (category_id = ? OR category_id IS NULL)';
            params.push(filters.category_id);
        }
        sql += ' ORDER BY sort_order ASC, name ASC';
        let attributes = db.prepare(sql).all(...params);
        if (attributes.length === 0) {
            try {
                const totalCount = db.prepare('SELECT COUNT(*) as c FROM product_attributes').get()?.c || 0;
                if (totalCount === 0) {
                    (0, database_1.seedProductAttributes)(db);
                    attributes = db.prepare(sql).all(...params);
                }
            }
            catch (err) {
                console.warn('[Attributes] Auto-seed check failed:', err);
            }
        }
        const valuesStmt = db.prepare('SELECT * FROM product_attribute_values WHERE attribute_id = ? ORDER BY sort_order ASC, value ASC');
        const result = attributes.map(attr => ({
            ...attr,
            values: valuesStmt.all(attr.id)
        }));
        return { success: true, data: result };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:attributes:create', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        if (!payload.name?.trim())
            return { success: false, error: 'Attribute name is required' };
        const id = crypto_1.default.randomUUID();
        const slug = (payload.slug || payload.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/(^_|_$)/g, '');
        const businessType = payload.business_type || 'all';
        const categoryId = payload.category_id || null;
        db.transaction(() => {
            db.prepare(`
        INSERT INTO product_attributes (id, business_type, category_id, name, slug, description, is_active, is_system, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0)
      `).run(id, businessType, categoryId, payload.name.trim(), slug, payload.description || '');
            if (Array.isArray(payload.values)) {
                const valStmt = db.prepare('INSERT INTO product_attribute_values (id, attribute_id, value, sort_order) VALUES (?, ?, ?, ?)');
                payload.values.forEach((val, idx) => {
                    if (String(val).trim()) {
                        valStmt.run(crypto_1.default.randomUUID(), id, String(val).trim(), idx + 1);
                    }
                });
            }
        })();
        await (0, syncQueue_1.enqueuSync)('product_attributes', id, 'INSERT', { id, business_type: businessType, category_id: categoryId, name: payload.name.trim(), slug });
        return { success: true, data: { id, name: payload.name, slug } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:attributes:update', async (_e, id, payload) => {
        const db = (0, database_1.getDb)();
        const attr = db.prepare('SELECT * FROM product_attributes WHERE id = ?').get(id);
        if (!attr)
            return { success: false, error: 'Attribute not found' };
        db.transaction(() => {
            const name = payload.name !== undefined ? payload.name.trim() : attr.name;
            const slug = payload.slug !== undefined ? payload.slug : attr.slug;
            const businessType = payload.business_type !== undefined ? payload.business_type : attr.business_type;
            const categoryId = payload.category_id !== undefined ? payload.category_id : attr.category_id;
            const isActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : attr.is_active;
            db.prepare(`
        UPDATE product_attributes
        SET name = ?, slug = ?, business_type = ?, category_id = ?, is_active = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(name, slug, businessType, categoryId, isActive, id);
            if (Array.isArray(payload.values)) {
                db.prepare('DELETE FROM product_attribute_values WHERE attribute_id = ?').run(id);
                const insertVal = db.prepare('INSERT INTO product_attribute_values (id, attribute_id, value, color_code, sort_order) VALUES (?, ?, ?, ?, ?)');
                payload.values.forEach((v, idx) => {
                    const valText = typeof v === 'string' ? v : v.value;
                    const colorCode = typeof v === 'object' ? v.color_code : null;
                    if (String(valText).trim()) {
                        insertVal.run(crypto_1.default.randomUUID(), id, String(valText).trim(), colorCode || null, idx + 1);
                    }
                });
            }
        })();
        await (0, syncQueue_1.enqueuSync)('product_attributes', id, 'UPDATE', { id, ...payload });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:attributes:delete', async (_e, id) => {
        const db = (0, database_1.getDb)();
        db.prepare("UPDATE product_attributes SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(id);
        await (0, syncQueue_1.enqueuSync)('product_attributes', id, 'UPDATE', { id, is_active: 0 });
        return { success: true };
    });
    // ─── PRODUCT VARIANTS ──────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:variants:list', (_e, productId, branchId) => {
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        const targetBranch = branchId || authUser?.branch_id || null;
        const stockJoin = targetBranch
            ? 'LEFT JOIN product_variant_stocks pvs ON pvs.variant_id = pv.id AND pvs.branch_id = ?'
            : `LEFT JOIN (
           SELECT variant_id, SUM(quantity) as quantity
           FROM product_variant_stocks GROUP BY variant_id
         ) pvs ON pvs.variant_id = pv.id`;
        const sql = `
      SELECT pv.*,
             COALESCE(pvs.quantity, 0) as stock
      FROM product_variants pv
      ${stockJoin}
      WHERE pv.product_id = ? AND pv.is_active = 1
      ORDER BY pv.sort_order ASC, pv.variant_name ASC
    `;
        const params = targetBranch ? [targetBranch, productId] : [productId];
        const rows = db.prepare(sql).all(...params);
        const parsed = rows.map(r => ({
            ...r,
            attributes: typeof r.attributes_json === 'string' ? JSON.parse(String(r.attributes_json || '{}')) : (r.attributes_json || {})
        }));
        return { success: true, data: parsed };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:variants:getByBarcode', (_e, barcode, branchId) => {
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        const targetBranch = branchId || authUser?.branch_id || null;
        const stockJoin = targetBranch
            ? 'LEFT JOIN product_variant_stocks pvs ON pvs.variant_id = pv.id AND pvs.branch_id = ?'
            : `LEFT JOIN (
           SELECT variant_id, SUM(quantity) as quantity
           FROM product_variant_stocks GROUP BY variant_id
         ) pvs ON pvs.variant_id = pv.id`;
        const sql = `
      SELECT pv.*,
             p.name as parent_product_name,
             p.tax_rate,
             p.category_id,
             p.product_type,
             COALESCE(pvs.quantity, 0) as stock
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      ${stockJoin}
      WHERE (pv.barcode = ? OR pv.sku = ?) AND pv.is_active = 1
      LIMIT 1
    `;
        const params = targetBranch ? [targetBranch, barcode, barcode] : [barcode, barcode];
        const row = db.prepare(sql).get(...params);
        if (!row)
            return { success: true, data: null };
        return {
            success: true,
            data: {
                ...row,
                attributes: typeof row.attributes_json === 'string' ? JSON.parse(String(row.attributes_json || '{}')) : row.attributes_json
            }
        };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        const canManageAllBranches = (0, branchAccess_1.canManageAllBranchStock)(db, authUser);
        const userBranchId = authUser?.branch_id;
        if (filters.branch_id && !canManageAllBranches && (!userBranchId || filters.branch_id !== userBranchId)) {
            return { success: false, error: 'Cannot view product stock for another branch' };
        }
        // If an explicit branch_id is requested via filters (or user is branch-scoped without filter),
        // join stock for that exact branch. Otherwise sum across all branches.
        const targetBranchId = filters.branch_id || (!canManageAllBranches ? userBranchId : undefined);
        const stockJoin = targetBranchId
            ? `LEFT JOIN stocks s ON s.product_id = p.id AND s.branch_id = ?`
            : `LEFT JOIN (
             SELECT product_id, SUM(quantity) AS quantity, SUM(damaged_qty) AS damaged_qty
             FROM stocks GROUP BY product_id
           ) s ON s.product_id = p.id`;
        let sql = `
        SELECT p.*,
               COALESCE(
                 NULLIF((SELECT pu.uom_name FROM product_uom pu WHERE pu.product_id = p.id AND pu.is_base = 1 AND pu.uom_name != '' LIMIT 1), ''),
                 NULLIF(p.unit, ''),
                 'pcs'
               ) as unit,
               c.name as category_name,
               MAX(COALESCE(s.quantity, 0) - COALESCE(s.damaged_qty, 0), 0) as stock,
               b.name as branch_name,
               (SELECT COUNT(*) FROM product_variants pv WHERE pv.product_id = p.id AND pv.is_active = 1) as variant_count${hasExtraBarcodes(db) ? `,
               (SELECT GROUP_CONCAT(pb.barcode, '|') FROM product_barcodes pb WHERE pb.product_id = p.id AND pb.is_active = 1) as extra_barcodes` : ''}
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN branches b ON b.id = p.branch_id
        ${stockJoin}
        WHERE 1=1
      `;
        const params = [];
        if (targetBranchId)
            params.push(targetBranchId);
        // Only restrict branch visibility if branch-scoped user and no explicit branch filter
        if (!canManageAllBranches && userBranchId && !filters.branch_id) {
            sql += ' AND (p.branch_id = ? OR p.branch_id IS NULL)';
            params.push(userBranchId);
        }
        if (filters.category_id) {
            sql += ' AND p.category_id = ?';
            params.push(filters.category_id);
        }
        if (filters.is_active !== undefined) {
            sql += ' AND p.is_active = ?';
            params.push(filters.is_active ? 1 : 0);
        }
        if (filters.search?.trim()) {
            sql += ' AND (LOWER(p.name) LIKE ? OR LOWER(p.sku) LIKE ? OR LOWER(p.barcode) LIKE ?)';
            const query = '%' + filters.search.trim().toLowerCase() + '%';
            params.push(query, query, query);
        }
        const brands = filters.limit === undefined || filters.metadata === false ? undefined : db.prepare('SELECT DISTINCT brand FROM (' + sql + ') WHERE brand IS NOT NULL AND brand<>\'\' ORDER BY brand').all(...params).map(row => row.brand);
        if (filters.brand) {
            sql += ' AND p.brand=?';
            params.push(filters.brand);
        }
        const total = filters.limit === undefined || filters.metadata === false ? undefined : db.prepare('SELECT COUNT(*) total FROM (' + sql + ')').get(...params).total;
        sql += ' ORDER BY p.name,p.id';
        if (filters.limit !== undefined) {
            if (!Number.isInteger(filters.limit) || filters.limit < 1 || filters.limit > 500 || !Number.isInteger(filters.offset ?? 0) || Number(filters.offset || 0) < 0)
                throw new Error('Invalid product page');
            sql += ' LIMIT ? OFFSET ?';
            params.push(filters.limit, filters.offset || 0);
        }
        const rows = db.prepare(sql).all(...params);
        if (!(0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
            return { success: true, data: rows, total, brands };
        const layers = (0, catalogueLayers_1.catalogueSellingLayers)(db, rows, String(filters.branch_id || getAuthUser()?.branch_id || ''));
        return { success: true, data: rows.map(row => ({ ...row, selling_layers: layers.get(String(row.id)) || [] })), total, brands };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:search', (_e, query, options) => {
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        if (options?.branch_id && !(0, branchAccess_1.canManageAllBranchStock)(db, authUser) && options.branch_id !== authUser?.branch_id)
            throw new Error('Cannot view product stock for another branch');
        const branchId = options?.branch_id || authUser?.branch_id;
        const superAdmin = !options?.branch_id && isSuperAdmin(authUser);
        const q = `%${query}%`;
        const stockJoin = (superAdmin || !branchId)
            ? `LEFT JOIN (SELECT product_id, SUM(quantity) AS quantity, SUM(COALESCE(damaged_qty,0)) AS damaged_qty FROM stocks GROUP BY product_id) s ON s.product_id = p.id`
            : `LEFT JOIN stocks s ON s.product_id = p.id AND s.branch_id = ?`;
        let sql = `
        SELECT p.*,
               COALESCE(
                 NULLIF((SELECT pu.uom_name FROM product_uom pu WHERE pu.product_id = p.id AND pu.is_base = 1 AND pu.uom_name != '' LIMIT 1), ''),
                 NULLIF(p.unit, ''),
                 'pcs'
               ) as unit,
               MAX(COALESCE(s.quantity, 0) - COALESCE(s.damaged_qty, 0), 0) as stock
        FROM products p
        ${stockJoin}
        WHERE p.is_active = 1
          AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)
      `;
        const params = (!superAdmin && branchId) ? [branchId, q, q, q] : [q, q, q];
        if (store.get('app_settings')?.keywords_enabled === true) {
            const actor = (0, keywords_2.keywordActor)();
            const allSql = sql.replace('AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)', '') + ' ORDER BY p.name';
            const fallback = db.prepare(sql + ' ORDER BY p.name LIMIT 50').all(...params);
            const revision = db.prepare('SELECT total_changes() AS n').get().n;
            const cacheKey = JSON.stringify([revision, actor.userId, actor.branchId, actor.terminalId, actor.permissions]);
            let index = keywordIndexes.get(db)?.key === cacheKey ? keywordIndexes.get(db).index : undefined;
            if (!index) {
                const all = db.prepare(allSql).all(...(!superAdmin && branchId ? [branchId] : []));
                const keywords = new keywords_1.KeywordService(db, actor).snapshot();
                index = new keywordSearch_1.KeywordSearchIndex(all, keywords, actor);
                keywordIndexes.set(db, { key: cacheKey, index });
            }
            const matches = index.search(query, 50, fallback);
            const ids = matches.map(match => match.productId);
            if (!ids.length)
                return { success: true, data: [], keyword_matches: [], keywords_enabled: true, catalog_user_id: actor.userId };
            // Fetch only matched products on a warm index, with current prices/stock.
            const matchedSql = sql.replace('AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)', `AND p.id IN (${ids.map(() => '?').join(',')})`);
            const matched = db.prepare(matchedSql).all(...(!superAdmin && branchId ? [branchId] : []), ...ids);
            const byId = new Map(matched.map(row => [row.id, row]));
            return { success: true, data: ids.map(id => withSellingLayers(byId.get(id), branchId)), keyword_matches: matches, keywords_enabled: true, catalog_user_id: actor.userId };
        }
        sql += ' ORDER BY p.name LIMIT 50';
        return { success: true, data: db.prepare(sql).all(...params).map(row => withSellingLayers(row, branchId)) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:searchSku', (_e, sku, options) => {
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        if (options?.branch_id && !(0, branchAccess_1.canManageAllBranchStock)(db, authUser) && options.branch_id !== authUser?.branch_id)
            throw new Error('Cannot view product stock for another branch');
        const branchId = options?.branch_id || authUser?.branch_id;
        const superAdmin = !options?.branch_id && isSuperAdmin(authUser);
        const stockJoin = (superAdmin || !branchId)
            ? `LEFT JOIN (SELECT product_id, SUM(quantity) AS quantity, SUM(COALESCE(damaged_qty,0)) AS damaged_qty FROM stocks GROUP BY product_id) s ON s.product_id = p.id`
            : `LEFT JOIN stocks s ON s.product_id = p.id AND s.branch_id = ?`;
        // 1. Check if SKU or Barcode matches a product variant
        const variantStockJoin = (superAdmin || !branchId)
            ? `LEFT JOIN (SELECT variant_id, SUM(quantity) AS quantity, SUM(COALESCE(damaged_qty,0)) AS damaged_qty FROM product_variant_stocks GROUP BY variant_id) pvs ON pvs.variant_id = pv.id`
            : `LEFT JOIN product_variant_stocks pvs ON pvs.variant_id = pv.id AND pvs.branch_id = ?`;
        const varSql = `
        SELECT p.*,
               pv.id as variant_id,
               pv.variant_name,
               pv.sku as variant_sku,
               pv.barcode as variant_barcode,
               pv.selling_price as variant_price,
               pv.attributes_json,
               MAX(COALESCE(pvs.quantity, 0) - COALESCE(pvs.damaged_qty, 0), 0) as variant_stock,
               COALESCE(
                 NULLIF((SELECT pu.uom_name FROM product_uom pu WHERE pu.product_id = p.id AND pu.is_base = 1 AND pu.uom_name != '' LIMIT 1), ''),
                 NULLIF(p.unit, ''),
                 'pcs'
               ) as unit,
               MAX(COALESCE(s.quantity, 0) - COALESCE(s.damaged_qty, 0), 0) as stock
        FROM product_variants pv
        JOIN products p ON p.id = pv.product_id
        ${stockJoin}
        ${variantStockJoin}
        WHERE pv.is_active = 1 AND p.is_active = 1
          AND (pv.sku = ? OR pv.barcode = ?)
        LIMIT 1
      `;
        const varParams = (!superAdmin && branchId) ? [branchId, branchId, sku, sku] : [sku, sku];
        const variantMatch = db.prepare(varSql).get(...varParams);
        if (variantMatch) {
            return {
                success: true,
                keywords_enabled: store.get('app_settings')?.keywords_enabled === true,
                catalog_user_id: authUser?.id,
                data: {
                    ...variantMatch,
                    selling_price: (variantMatch.variant_price !== undefined && variantMatch.variant_price !== null && Number(variantMatch.variant_price) > 0)
                        ? variantMatch.variant_price
                        : variantMatch.selling_price,
                    stock: variantMatch.variant_stock !== undefined ? variantMatch.variant_stock : variantMatch.stock,
                    variant_id: variantMatch.variant_id,
                    variant_name: variantMatch.variant_name,
                    attributes: typeof variantMatch.attributes_json === 'string' ? JSON.parse(String(variantMatch.attributes_json || '{}')) : variantMatch.attributes_json
                }
            };
        }
        // 2. Standard product match
        const sql = `
        SELECT p.*,
               COALESCE(
                 NULLIF((SELECT pu.uom_name FROM product_uom pu WHERE pu.product_id = p.id AND pu.is_base = 1 AND pu.uom_name != '' LIMIT 1), ''),
                 NULLIF(p.unit, ''),
                 'pcs'
               ) as unit,
               MAX(COALESCE(s.quantity, 0) - COALESCE(s.damaged_qty, 0), 0) as stock
        FROM products p
        ${stockJoin}
        WHERE p.is_active = 1 AND (p.sku = ? OR p.barcode = ?${hasExtraBarcodes(db) ? ' OR p.id = (SELECT pb.product_id FROM product_barcodes pb WHERE pb.barcode = ? AND pb.is_active = 1 LIMIT 1)' : ''})
        LIMIT 1
      `;
        const params = (!superAdmin && branchId) ? [branchId, sku, sku] : [sku, sku];
        if (hasExtraBarcodes(db))
            params.push(sku);
        const matched = db.prepare(sql).get(...params);
        const matchedBarcode = matched && (String(matched.barcode || '').toLowerCase() === sku.toLowerCase() || String(matched.sku || '').toLowerCase() !== sku.toLowerCase()) ? sku : undefined;
        return { success: true, data: withSellingLayers(matched ? { ...matched, matched_barcode: matchedBarcode } : null, branchId),
            keywords_enabled: store.get('app_settings')?.keywords_enabled === true,
            catalog_user_id: authUser?.id };
    });
    const canEditBarcodes = () => {
        const perms = getAuthUser()?.role?.permissions || {};
        return Boolean(perms.all || perms.inventory);
    };
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:barcodeOwner', (_e, barcode) => ({ success: true, data: (0, productBarcodes_1.barcodeOwner)((0, database_1.getDb)(), String(barcode || '')) || null }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:generateBarcode', () => {
        if (!canEditBarcodes())
            throw new Error('Inventory permission required');
        return { success: true, data: (0, productBarcodes_1.generateInternalBarcode)((0, database_1.getDb)()) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:addBarcode', (_e, payload) => {
        if (!canEditBarcodes())
            throw new Error('Inventory permission required');
        const db = (0, database_1.getDb)();
        const result = (0, productBarcodes_1.addProductBarcode)(db, { productId: String(payload?.product_id || ''), barcode: String(payload?.barcode || ''), userId: getAuthUser()?.id || null });
        (0, auditLog_1.logAudit)(db, { userId: getAuthUser()?.id, action: 'ADD_PRODUCT_BARCODE', tableName: 'products', recordId: result.product_id, newValues: result });
        return { success: true, data: result };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:get', (_e, id) => {
        const db = (0, database_1.getDb)();
        const row = db.prepare(`
        SELECT p.*,
               COALESCE(
                 NULLIF((SELECT pu.uom_name FROM product_uom pu WHERE pu.product_id = p.id AND pu.is_base = 1 AND pu.uom_name != '' LIMIT 1), ''),
                 NULLIF(p.unit, ''),
                 'pcs'
               ) as unit
        FROM products p WHERE p.id = ?
      `).get(id);
        if (!row)
            return { success: true, data: null };
        const variants = db.prepare(`
        SELECT pv.*,
               COALESCE(pvs.quantity, 0) as stock
        FROM product_variants pv
        LEFT JOIN (
          SELECT variant_id, SUM(quantity) as quantity
          FROM product_variant_stocks GROUP BY variant_id
        ) pvs ON pvs.variant_id = pv.id
        WHERE pv.product_id = ? AND pv.is_active = 1
        ORDER BY pv.sort_order ASC, pv.created_at ASC
      `).all(id);
        const parsedVariants = variants.map(v => ({
            ...v,
            attributes: typeof v.attributes_json === 'string' ? JSON.parse(String(v.attributes_json || '{}')) : (v.attributes_json || {})
        }));
        return { success: true, data: { ...row, variants: parsedVariants } };
    });
    // Branch Managers must submit a "new product" edit request (target_record_id
    // 'new', scoped per-user) and have it approved before they can create a
    // product; the approval is re-validated and consumed inside the same
    // transaction as the insert. Admins create directly, as before.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:create', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const id = crypto_1.default.randomUUID();
        const authUser = getAuthUser();
        const isAdmin = isSuperAdmin(authUser);
        const { edit_request_id, variants, opening_batch, ...rest } = (payload || {});
        if (!isAdmin && !edit_request_id) {
            return { success: false, error: 'No approved edit request found — please request approval first' };
        }
        // Super admin creates global products (branch_id = NULL); branch users tag to their branch
        const branch_id = isAdmin ? null : (authUser?.branch_id || null);
        const targetBranch = branch_id || authUser?.branch_id || 'b1111111-1111-4111-8111-111111111111';
        const rawSku = String(rest?.sku || '').trim();
        const rawBarcode = String(rest?.barcode || '').trim();
        let sku = '';
        const productType = rest.product_type || (Array.isArray(variants) && variants.length > 0 ? 'variable' : 'simple');
        db.transaction(() => {
            if (!isAdmin) {
                const request = db.prepare(`
            SELECT id FROM edit_requests
            WHERE id=? AND status='approved' AND approved_expires_at > datetime('now')
              AND requested_by=? AND target_table='products' AND target_record_id='new'
          `).get(edit_request_id, authUser?.id);
                if (!request)
                    throw new Error('Edit request no longer valid — please request approval again');
                db.prepare(`UPDATE edit_requests SET status='consumed', consumed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
                    .run(request.id);
            }
            (0, productBarcodes_1.assertBarcodeAvailable)(db, rawBarcode, id);
            sku = (0, productSku_1.resolveProductSku)(db, id, rawSku, rawBarcode);
            const productRow = {
                ...rest,
                id,
                branch_id: branch_id ?? null,
                category_id: rest.category_id || null,
                supplier_id: rest.supplier_id || null,
                sku,
                barcode: rawBarcode || null,
                name: rest.name || 'Unnamed Product',
                description: rest.description || '',
                image_url: rest.image_url || null,
                unit: rest.unit || 'pcs',
                cost_price: Number(rest.cost_price) || 0,
                selling_price: Number(rest.selling_price) || 0,
                tax_rate: Number(rest.tax_rate) || 0,
                discount_pct: Number(rest.discount_pct) || 0,
                min_stock_level: Number(rest.min_stock_level) || 0,
                product_type: productType,
                track_expiry: rest.track_expiry === true || rest.track_expiry === 1 ? 1 : 0,
                track_batches: rest.track_batches === true || rest.track_batches === 1 || rest.track_expiry === true || rest.track_expiry === 1 ? 1 : 0,
            };
            db.prepare(`
          INSERT INTO products (id, branch_id, category_id, supplier_id, sku, barcode, name, description,
              image_url, unit, cost_price, selling_price, tax_rate, discount_pct, min_stock_level, product_type,track_expiry,track_batches)
          VALUES (@id, @branch_id, @category_id, @supplier_id, @sku, @barcode, @name, @description,
              @image_url, @unit, @cost_price, @selling_price, @tax_rate, @discount_pct, @min_stock_level, @product_type,@track_expiry,@track_batches)
        `).run(productRow);
            if (opening_batch) {
                if (productType !== 'simple')
                    throw new Error('Use individual stock entries for variant batches');
                db.prepare('INSERT INTO sync_queue(id,table_name,record_id,operation,payload) VALUES(?,?,?,?,?)').run(crypto_1.default.randomUUID(), 'products', id, 'INSERT', JSON.stringify(productRow));
                (0, openingBatch_1.createOpeningBatch)(db, { ...opening_batch, product_id: id, branch_id: String(opening_batch.branch_id || targetBranch), created_by: String(authUser?.id || ''), quantity: Number(opening_batch.quantity || 0), cost_price: Number(opening_batch.cost_price || 0) });
            }
            // Save variants if variable product
            if (Array.isArray(variants) && variants.length > 0) {
                const insertVar = db.prepare(`
            INSERT INTO product_variants (id, product_id, variant_name, sku, barcode, cost_price, selling_price, attributes_json, image_url, is_active, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `);
                const insertVarStock = db.prepare(`
            INSERT INTO product_variant_stocks (id, variant_id, product_id, branch_id, quantity, damaged_qty, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, datetime('now'))
          `);
                let totalVarStock = 0;
                variants.forEach((v, idx) => {
                    const varId = v.id || crypto_1.default.randomUUID();
                    const varSku = String(v.sku || '').trim() || `${sku}-${idx + 1}`;
                    const varBarcode = String(v.barcode || '').trim() || null;
                    (0, productBarcodes_1.assertBarcodeAvailable)(db, varBarcode, id, varId);
                    const varCost = Number(v.cost_price) || Number(rest.cost_price) || 0;
                    const varPrice = Number(v.selling_price) || Number(rest.selling_price) || 0;
                    const attrJson = JSON.stringify(v.attributes || {});
                    const varImg = v.image_url || null;
                    const varStock = Number(v.initial_stock || v.stock || 0);
                    totalVarStock += varStock;
                    insertVar.run(varId, id, String(v.variant_name || `Variant ${idx + 1}`), varSku, varBarcode, varCost, varPrice, attrJson, varImg, idx + 1);
                    if (varStock > 0) {
                        insertVarStock.run(crypto_1.default.randomUUID(), varId, id, targetBranch, varStock);
                    }
                });
                if (totalVarStock > 0) {
                    const existingStock = db.prepare('SELECT id FROM stocks WHERE product_id = ? AND branch_id = ? LIMIT 1').get(id, targetBranch);
                    if (existingStock) {
                        db.prepare(`UPDATE stocks SET quantity = ?, updated_at = datetime('now') WHERE id = ?`).run(totalVarStock, existingStock.id);
                    }
                    else {
                        db.prepare(`
                INSERT INTO stocks (id, product_id, branch_id, quantity, damaged_qty, updated_at)
                VALUES (?, ?, ?, ?, 0, datetime('now'))
              `).run(crypto_1.default.randomUUID(), id, targetBranch, totalVarStock);
                    }
                }
            }
            (0, productOutbox_1.queueProductChanges)(db, id, targetBranch, 'INSERT', Array.isArray(variants) && variants.length > 0, !isAdmin ? edit_request_id : undefined);
        })();
        await (0, syncQueue_1.enqueuSync)('products', id, 'INSERT', db.prepare('SELECT * FROM products WHERE id=?').get(id));
        if (Array.isArray(variants) && variants.length > 0)
            await (0, syncQueue_1.enqueueProductVariantRows)(id);
        // the aggregate stock row of a variant product is written locally above; without this push other devices and the cloud never get it
        if (Array.isArray(variants) && variants.length > 0)
            await (0, stockSync_1.syncStockRow)(db, id, targetBranch);
        if (!isAdmin && edit_request_id) {
            await (0, syncQueue_1.enqueuSync)('edit_requests', edit_request_id, 'UPDATE', { id: edit_request_id, status: 'consumed' });
        }
        return { success: true, data: { id, sku } };
    });
    // Branch Managers must submit an edit request and have it approved by a
    // Company Admin before they can update a product; the approval is
    // re-validated and consumed inside the same transaction as the update so
    // there's no check-then-use race. Admins update directly, as before.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:update', async (_e, id, payload) => {
        const db = (0, database_1.getDb)();
        const { edit_request_id, variants, ...rest } = (payload || {});
        const nextPayload = { ...rest };
        const caller = getAuthUser();
        const isAdmin = isSuperAdmin(caller);
        if (!isAdmin && !edit_request_id) {
            return { success: false, error: 'No approved edit request found — please request approval first' };
        }
        const existingProduct = db.prepare('SELECT sku,barcode FROM products WHERE id=?').get(id);
        if (!existingProduct)
            throw new Error('Product not found');
        // A price/status-only update must not silently replace its existing SKU.
        const targetBranch = caller?.branch_id || 'b1111111-1111-4111-8111-111111111111';
        const validCols = new Set(db.prepare("PRAGMA table_info(products)").all().map(c => c.name));
        const filteredPayload = {};
        for (const [k, v] of Object.entries(nextPayload)) {
            if (validCols.has(k) && k !== 'id') {
                filteredPayload[k] = v;
            }
        }
        const fields = Object.keys(filteredPayload).map(k => `${k} = @${k}`).join(', ');
        db.transaction(() => {
            if (!isAdmin) {
                const request = db.prepare(`
            SELECT id FROM edit_requests
            WHERE id=? AND status='approved' AND approved_expires_at > datetime('now')
              AND requested_by=? AND target_table='products' AND target_record_id=?
          `).get(edit_request_id, caller?.id, id);
                if (!request)
                    throw new Error('Edit request no longer valid — please request approval again');
                db.prepare(`UPDATE edit_requests SET status='consumed', consumed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
                    .run(request.id);
            }
            if (Object.prototype.hasOwnProperty.call(rest, 'barcode'))
                (0, productBarcodes_1.assertBarcodeAvailable)(db, rest.barcode, id);
            if (Object.prototype.hasOwnProperty.call(rest, 'sku')) {
                const sku = (0, productSku_1.resolveProductSku)(db, id, rest.sku, rest.barcode === undefined ? existingProduct.barcode : rest.barcode);
                nextPayload.sku = sku;
                filteredPayload.sku = sku;
            }
            if (fields) {
                db.prepare(`UPDATE products SET ${fields}, updated_at = datetime('now') WHERE id = @id`)
                    .run({ ...filteredPayload, id });
            }
            // Handle variants updates if supplied
            if (Array.isArray(variants)) {
                const incomingIds = new Set(variants.map(v => v.id).filter(Boolean));
                if (incomingIds.size > 0) {
                    const placeholders = Array.from(incomingIds).map(() => '?').join(',');
                    db.prepare(`UPDATE product_variants SET is_active = 0, updated_at = datetime('now') WHERE product_id = ? AND id NOT IN (${placeholders})`)
                        .run(id, ...Array.from(incomingIds));
                }
                else {
                    db.prepare(`UPDATE product_variants SET is_active = 0, updated_at = datetime('now') WHERE product_id = ?`)
                        .run(id);
                }
                let totalVarStock = 0;
                for (let idx = 0; idx < variants.length; idx++) {
                    const v = variants[idx];
                    const varId = v.id || crypto_1.default.randomUUID();
                    const varSku = String(v.sku || '').trim() || `${nextPayload.sku || existingProduct.sku || 'SKU'}-${idx + 1}`;
                    const varBarcode = String(v.barcode || '').trim() || null;
                    (0, productBarcodes_1.assertBarcodeAvailable)(db, varBarcode, id, varId);
                    const varCost = Number(v.cost_price) || Number(nextPayload.cost_price) || 0;
                    const varPrice = Number(v.selling_price) || Number(nextPayload.selling_price) || 0;
                    const attrJson = JSON.stringify(v.attributes || {});
                    const varImg = v.image_url || null;
                    const varStock = Number(v.stock !== undefined ? v.stock : (v.initial_stock || 0));
                    totalVarStock += varStock;
                    const existingVar = db.prepare('SELECT id FROM product_variants WHERE id = ? AND product_id = ?').get(varId, id);
                    if (existingVar) {
                        db.prepare(`
                UPDATE product_variants SET
                  variant_name = ?,
                  sku = ?,
                  barcode = ?,
                  cost_price = ?,
                  selling_price = ?,
                  attributes_json = ?,
                  image_url = ?,
                  is_active = 1,
                  sort_order = ?,
                  updated_at = datetime('now')
                WHERE id = ?
              `).run(String(v.variant_name || `Variant ${idx + 1}`), varSku, varBarcode, varCost, varPrice, attrJson, varImg, idx + 1, varId);
                    }
                    else {
                        db.prepare(`
                INSERT INTO product_variants (id, product_id, variant_name, sku, barcode, cost_price, selling_price, attributes_json, image_url, is_active, sort_order, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))
              `).run(varId, id, String(v.variant_name || `Variant ${idx + 1}`), varSku, varBarcode, varCost, varPrice, attrJson, varImg, idx + 1);
                    }
                    if (!existingVar && (v.stock !== undefined || v.initial_stock !== undefined)) {
                        const existingVarStock = db.prepare('SELECT id FROM product_variant_stocks WHERE variant_id = ? AND branch_id = ? LIMIT 1')
                            .get(varId, targetBranch);
                        if (existingVarStock) {
                            db.prepare(`UPDATE product_variant_stocks SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
                                .run(varStock, existingVarStock.id);
                        }
                        else {
                            db.prepare(`
                  INSERT INTO product_variant_stocks (id, variant_id, product_id, branch_id, quantity, damaged_qty, updated_at)
                  VALUES (?, ?, ?, ?, ?, 0, datetime('now'))
                `).run(crypto_1.default.randomUUID(), varId, id, targetBranch, varStock);
                        }
                    }
                }
                if (variants.length > 0) {
                    const sumRow = db.prepare('SELECT SUM(quantity) as total FROM product_variant_stocks WHERE product_id = ? AND branch_id = ?')
                        .get(id, targetBranch);
                    const aggQty = sumRow?.total !== undefined && sumRow.total !== null ? sumRow.total : totalVarStock;
                    const existingStock = db.prepare('SELECT id FROM stocks WHERE product_id = ? AND branch_id = ? LIMIT 1')
                        .get(id, targetBranch);
                    if (existingStock) {
                        db.prepare(`UPDATE stocks SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
                            .run(aggQty, existingStock.id);
                    }
                    else {
                        db.prepare(`
                INSERT INTO stocks (id, product_id, branch_id, quantity, damaged_qty, updated_at)
                VALUES (?, ?, ?, ?, 0, datetime('now'))
              `).run(crypto_1.default.randomUUID(), id, targetBranch, aggQty);
                    }
                }
            }
            (0, productOutbox_1.queueProductChanges)(db, id, targetBranch, 'UPDATE', Array.isArray(variants) && variants.length > 0, !isAdmin ? edit_request_id : undefined);
        })();
        await (0, syncQueue_1.enqueuSync)('products', id, 'UPDATE', { ...nextPayload, id });
        if (Array.isArray(variants))
            await (0, syncQueue_1.enqueueProductVariantRows)(id);
        if (Array.isArray(variants) && variants.length > 0)
            await (0, stockSync_1.syncStockRow)(db, id, targetBranch);
        if (!isAdmin && edit_request_id) {
            await (0, syncQueue_1.enqueuSync)('edit_requests', edit_request_id, 'UPDATE', { id: edit_request_id, status: 'consumed' });
        }
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:delete', async (_e, id) => {
        const caller = getAuthUser();
        const perms = caller?.role?.permissions
            || caller?.permissions || {};
        if (!perms.all && !perms.inventory)
            return { success: false, error: 'Inventory management access required' };
        const db = (0, database_1.getDb)();
        const product = db.prepare('SELECT id, branch_id FROM products WHERE id = ?').get(id);
        if (!product)
            return { success: false, error: 'Product not found' };
        // A branch-tagged product may only be deactivated by an admin or a
        // caller from that same branch — global (NULL branch_id) products
        // remain admin-only in practice since perms.inventory without perms.all
        // still belongs to a specific branch.
        if (!perms.all) {
            const callerBranch = caller?.branch_id || null;
            if (product.branch_id ? product.branch_id !== callerBranch : true) {
                return { success: false, error: 'Cannot deactivate a product from another branch' };
            }
        }
        db.prepare("UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(id);
        await (0, syncQueue_1.enqueuSync)('products', id, 'UPDATE', { id, is_active: 0 });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:permanentDelete', async (_e, id, reason) => {
        const db = (0, database_1.getDb)();
        const caller = getAuthUser();
        // Permissions may be at caller.permissions OR caller.role.permissions
        const rolePerms = caller?.role?.permissions || {};
        const directPerms = caller?.permissions || {};
        const perms = Object.keys(rolePerms).length ? rolePerms : directPerms;
        if (!perms.all)
            return { success: false, error: 'Only Company Admin can permanently delete products' };
        const product = db.prepare(`SELECT id, name, sku, barcode FROM products WHERE id = ?`).get(id);
        if (!product)
            return { success: false, error: 'Product not found' };
        // Check if product has invoice_items — protect financial history
        const hasInvoiceItems = db.prepare(`SELECT COUNT(*) as cnt FROM invoice_items WHERE product_id = ?`).get(id);
        if (hasInvoiceItems.cnt > 0) {
            return { success: false, error: `Cannot permanently delete — this product appears in ${hasInvoiceItems.cnt} invoice(s). Use deactivate instead to preserve financial history.` };
        }
        // Check commercial transaction movements (sales, transfers, receipts, or linked to orders/transfers).
        // Opening stock adjustments on test/new products with no sales/purchases can be cleanly deleted with the product.
        try {
            const commercialMovements = db.prepare(`
          SELECT COUNT(*) as cnt FROM stock_movements 
          WHERE product_id = ? 
            AND (movement_type IN ('SALE', 'TRANSFER', 'RECEIVE') 
                 OR reference_order_id IS NOT NULL 
                 OR reference_transfer_id IS NOT NULL 
                 OR reference_branch_transfer_id IS NOT NULL)
        `).get(id);
            if (commercialMovements && commercialMovements.cnt > 0) {
                return { success: false, error: `Cannot permanently delete — this product has ${commercialMovements.cnt} sales/transfer movement record(s). Use deactivate instead to preserve history.` };
            }
        }
        catch {
            // Table or columns may not exist in this environment, ignore
        }
        // Check other historical and audit records to provide clear, actionable feedback
        const historyChecks = [
            { table: 'purchase_items', label: 'purchase order item(s)' },
            { table: 'damaged_items', label: 'damaged stock record(s)' },
            { table: 'order_items', label: 'held/active order(s)' },
            { table: 'customer_order_items', label: 'customer order item(s)' },
            { table: 'return_items', label: 'sales return(s)' },
            { table: 'stock_transfer_history', label: 'stock transfer(s)' },
            { table: 'stock_transfers', label: 'pending/active stock transfer(s)' },
            { table: 'branch_transfer_items', label: 'branch transfer item(s)' },
            { table: 'grn_items', label: 'goods received note (GRN) item(s)' },
            { table: 'quotation_items', label: 'quotation(s)' },
            { table: 'wastage_items', label: 'wastage record(s)' },
            { table: 'stock_count_items', label: 'stock audit session(s)' },
        ];
        for (const check of historyChecks) {
            try {
                const row = db.prepare(`SELECT COUNT(*) as cnt FROM ${check.table} WHERE product_id = ?`).get(id);
                if (row && row.cnt > 0) {
                    return { success: false, error: `Cannot permanently delete — this product has ${row.cnt} ${check.label}. Use deactivate instead to preserve history.` };
                }
            }
            catch {
                // Table may not exist in this environment, ignore
            }
        }
        // Smart Buy — a product referenced here is live scheme/commission
        // config or a member's redemption record, not disposable. FK
        // enforcement (foreign_keys=ON) would otherwise surface this as a raw
        // constraint-failure error only after `stocks` was already deleted.
        const { cnt: schemeCnt } = db.prepare(`SELECT COUNT(*) as cnt FROM chit_schemes WHERE product_id = ?`).get(id);
        if (schemeCnt > 0) {
            return { success: false, error: `Cannot permanently delete — this product is used by ${schemeCnt} Smart Buy scheme(s). Use deactivate instead.` };
        }
        const { cnt: redeemedCnt } = db.prepare(`SELECT COUNT(*) as cnt FROM chit_members WHERE redeemed_product_id = ?`).get(id);
        if (redeemedCnt > 0) {
            return { success: false, error: `Cannot permanently delete — ${redeemedCnt} Smart Buy member(s) redeemed this product. Use deactivate instead.` };
        }
        const { cnt: ruleCnt } = db.prepare(`SELECT COUNT(*) as cnt FROM commission_rules WHERE product_id = ?`).get(id);
        if (ruleCnt > 0) {
            return { success: false, error: `Cannot permanently delete — ${ruleCnt} commission rule(s) reference this product. Remove or repoint them first.` };
        }
        // Pending imports belong to the explicitly deleted product. Keep their
        // cleanup and the audit in the same transaction as the product removal.
        db.transaction(() => {
            (0, auditLog_1.logAudit)(db, {
                userId: caller?.id || null,
                branchId: (caller?.branch_id || caller?.branch?.id) || null,
                action: 'PRODUCT_PERMANENT_DELETE',
                tableName: 'products',
                recordId: id,
                oldValues: { name: product.name, sku: product.sku, barcode: product.barcode, reason },
            });
            db.prepare('DELETE FROM pending_branch_stocks WHERE product_id = ?').run(id);
            try {
                db.prepare(`DELETE FROM discounts WHERE product_id = ?`).run(id);
            }
            catch { /* ignore if not present */ }
            try {
                db.prepare(`DELETE FROM product_batches WHERE product_id = ?`).run(id);
            }
            catch { /* ignore if not present */ }
            try {
                db.prepare(`DELETE FROM product_uom WHERE product_id = ?`).run(id);
            }
            catch { /* ignore if not present */ }
            try {
                db.prepare(`DELETE FROM stock_movements WHERE product_id = ?`).run(id);
            }
            catch { /* ignore if not present */ }
            db.prepare(`DELETE FROM stocks WHERE product_id = ?`).run(id);
            db.prepare(`DELETE FROM products WHERE id = ?`).run(id);
        })();
        // Was missing entirely — a permanent delete never reached the cloud or
        // any other branch, leaving them with a product that no longer exists
        // here (same class of bug as admin:users:hardDelete before its fix).
        await (0, syncQueue_1.enqueuSync)('products', id, 'DELETE', { id });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:selectAndUploadImage', async (_e) => {
        const result = await electron_1.dialog.showOpenDialog({
            properties: ['openFile'],
            filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }]
        });
        if (result.canceled || result.filePaths.length === 0) {
            return { success: false, error: 'Cancelled' };
        }
        const filePath = result.filePaths[0];
        const ext = path_1.default.extname(filePath);
        const fileName = `${crypto_1.default.randomUUID()}${ext}`;
        // Create uploads directory if not exists
        const userDataPath = (0, companyWorkspace_1.getActiveWorkspaceDir)();
        const uploadsDir = path_1.default.join(userDataPath, 'uploads');
        if (!fs_1.default.existsSync(uploadsDir)) {
            fs_1.default.mkdirSync(uploadsDir, { recursive: true });
        }
        const destPath = path_1.default.join(uploadsDir, fileName);
        fs_1.default.copyFileSync(filePath, destPath);
        const localUrl = `app-img://${fileName}`;
        const contentTypes = {
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
            '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
        };
        const contentType = contentTypes[ext.toLowerCase()] ?? 'image/octet-stream';
        const settings = store.get('app_settings');
        // 1. Try S3 upload first (if configured)
        const s3Enabled = store.get('s3_enabled');
        if (s3Enabled) {
            try {
                const s3Config = {
                    bucket: String(store.get('s3_bucket') || ''),
                    region: String(store.get('s3_region') || 'us-east-1'),
                    accessKey: String(store.get('s3_access_key') || ''),
                    secretKey: String(store.get('s3_secret_key') || ''),
                    endpoint: store.get('s3_endpoint') ? String(store.get('s3_endpoint')) : undefined,
                    cdnUrl: store.get('s3_cdn_url') ? String(store.get('s3_cdn_url')) : undefined,
                };
                if (s3Config.bucket && s3Config.accessKey && s3Config.secretKey) {
                    const s3Key = `images/${fileName}`;
                    const s3Result = await (0, s3Service_1.uploadFile)(destPath, s3Key, s3Config, contentType);
                    if (s3Result.success && s3Result.url) {
                        return { success: true, data: s3Result.url };
                    }
                    console.error('[ImageUpload] S3 upload failed:', s3Result.error);
                }
            }
            catch (err) {
                console.error('[ImageUpload] S3 upload error:', err);
            }
        }
        // 2. Try Cloud API (self-hosted Next.js) upload
        const cloudUrl = String(settings?.cloud_api_url || '').trim();
        const cloudKey = (0, settings_1.decryptSecret)(settings?.cloud_api_key).trim();
        if (cloudUrl && cloudKey) {
            try {
                const publicUrl = await new cloudApi_1.CloudApi({ baseUrl: cloudUrl, apiKey: cloudKey, deviceId: store.get('device_id') ?? null })
                    .uploadImage(destPath, fileName, contentType);
                return { success: true, data: publicUrl };
            }
            catch (err) {
                console.error('[ImageUpload] Cloud API upload failed, using local fallback:', err);
            }
        }
        // 3. Fall back to local app-img:// URL — genuinely saved (the file is
        // safely in this device's userData/uploads folder and will preview
        // fine here), but NOT yet reachable from any other PC: `local_only`
        // tells the caller so it can be honest about that instead of implying
        // full "upload successful" (§C2 — this reference still gets synced to
        // other devices as row data via the normal `products` sync, but the
        // file itself only exists on this machine until cloud storage is
        // configured and syncService's retry succeeds).
        return { success: true, data: localUrl, local_only: true };
    });
    function resolveUniqueSku(db, baseSku, name, currentProductId) {
        const candidate = baseSku.trim();
        const conflict = db.prepare('SELECT id, name FROM products WHERE sku = ?').get(candidate);
        if (!conflict || conflict.id === currentProductId) {
            return candidate;
        }
        const cleanConflictName = String(conflict.name || '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
        const cleanName = String(name || '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
        if (cleanConflictName === cleanName) {
            return candidate;
        }
        const paren = name.match(/\(([^)]+)\)/);
        if (paren && paren[1].trim()) {
            const variantTag = paren[1].trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (variantTag) {
                const candidateWithVariant = `${candidate}-${variantTag}`;
                const conflict2 = db.prepare('SELECT id, name FROM products WHERE sku = ?').get(candidateWithVariant);
                if (!conflict2 || conflict2.id === currentProductId) {
                    return candidateWithVariant;
                }
            }
        }
        let counter = 2;
        while (true) {
            const candidateNumbered = `${candidate}-${counter}`;
            const conflictN = db.prepare('SELECT id, name FROM products WHERE sku = ?').get(candidateNumbered);
            if (!conflictN || conflictN.id === currentProductId) {
                return candidateNumbered;
            }
            counter++;
        }
    }
    function findExistingProduct(db, sku, barcode, name, isSupermarket = false) {
        // If not supermarket, check exact product name first so variant items (e.g. CHAIR (RW)) don't get hijacked by CHAIR (JW)
        if (!isSupermarket && name && name.trim()) {
            const byName = db.prepare('SELECT * FROM products WHERE lower(trim(name)) = lower(trim(?)) AND is_active = 1 ORDER BY updated_at DESC LIMIT 1').get(name.trim());
            if (byName)
                return byName;
        }
        if (sku && sku.trim()) {
            const found = db.prepare('SELECT * FROM products WHERE sku = ? AND is_active = 1 LIMIT 1').get(sku.trim());
            if (found) {
                if (!isSupermarket && name && name.trim()) {
                    const cFound = String(found.name || '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
                    const cName = String(name).trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
                    if (cFound !== cName) {
                        // Different furniture item sharing base model code
                    }
                    else {
                        return found;
                    }
                }
                else {
                    return found;
                }
            }
            const anyStatus = db.prepare('SELECT * FROM products WHERE sku = ? LIMIT 1').get(sku.trim());
            if (anyStatus) {
                if (!isSupermarket && name && name.trim()) {
                    const cStatus = String(anyStatus.name || '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
                    const cName = String(name).trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
                    if (cStatus !== cName) {
                        // Different furniture item sharing base model code
                    }
                    else {
                        return anyStatus;
                    }
                }
                else {
                    return anyStatus;
                }
            }
        }
        if (barcode && barcode.trim()) {
            const found = db.prepare('SELECT * FROM products WHERE barcode = ? AND is_active = 1 LIMIT 1').get(barcode.trim());
            if (found)
                return found;
        }
        if (name && name.trim()) {
            const found = db.prepare('SELECT * FROM products WHERE lower(trim(name)) = lower(trim(?)) AND is_active = 1 ORDER BY updated_at DESC LIMIT 1').get(name.trim());
            if (found)
                return found;
        }
        return undefined;
    }
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:importExcel', async (_event, options) => {
        let reviewedRows;
        let duplicateStrategy = options?.duplicateStrategy || 'fill_empty';
        if (options?.reviewId) {
            const entry = [...importSessions.entries()].find(([, session]) => session.review?.id === options.reviewId);
            if (!entry)
                throw new Error('Preview not found or already imported. Review the file again.');
            const session = getImportSession(entry[0]);
            const review = session.review;
            if (review.fingerprint !== (0, furnitureImportPreview_1.furnitureImportFingerprint)((0, database_1.getDb)()))
                throw new Error('Products or branch stock changed after this preview. Review the file again before importing.');
            reviewedRows = review.rows;
            duplicateStrategy = review.strategy;
            importSessions.delete(entry[0]);
        }
        const { filePaths } = reviewedRows ? { filePaths: [] } : await electron_1.dialog.showOpenDialog({
            title: 'Select Excel File',
            filters: [{ name: 'Excel', extensions: ['xlsx', 'xls', 'csv'] }],
            properties: ['openFile']
        });
        if (!reviewedRows && (!filePaths || filePaths.length === 0))
            return { success: false, error: 'Cancelled' };
        const XLSX = require('xlsx');
        const db = (0, database_1.getDb)();
        const workbook = reviewedRows
            ? { SheetNames: ['Reviewed Products'], Sheets: { 'Reviewed Products': XLSX.utils.json_to_sheet(reviewedRows) } }
            : XLSX.readFile(filePaths[0]);
        // Smart Sheet & Header Selection (Supports Food City, Grocery Store Inventory Tracker, WooCommerce, Standard ERP)
        let selectedSheetName = workbook.SheetNames[0];
        let headerRowIndex = 0;
        let bestScore = -1;
        let rawSheetRows = [];
        for (const sheetName of workbook.SheetNames) {
            const s = workbook.Sheets[sheetName];
            if (!s)
                continue;
            const raw = XLSX.utils.sheet_to_json(s, { header: 1, defval: '' });
            if (!raw || raw.length === 0)
                continue;
            let foundHeaderIdx = -1;
            let nameColIdx = -1;
            for (let r = 0; r < Math.min(15, raw.length); r++) {
                const rowStrings = (raw[r] || []).map(c => String(c).trim().toLowerCase());
                let nIdx = rowStrings.findIndex(c => (c.includes('name') || c.includes('பெயர்')) &&
                    !c.includes('code') && !c.includes('குறியீடு') && !c.includes('category'));
                if (nIdx < 0) {
                    nIdx = rowStrings.findIndex(c => c.includes('item name') || c.includes('product name') || c.includes('பொருளின் பெயர்') ||
                        c === 'description' || c.includes('description') || c === 'desc' ||
                        c === 'product' || c === 'name' || c === 'item');
                }
                if (nIdx >= 0) {
                    foundHeaderIdx = r;
                    nameColIdx = nIdx;
                    break;
                }
            }
            if (foundHeaderIdx >= 0 && nameColIdx >= 0) {
                const headers = (raw[foundHeaderIdx] || []).map(c => String(c).trim().toLowerCase());
                let validRowCount = 0;
                for (let r = foundHeaderIdx + 1; r < raw.length; r++) {
                    const row = raw[r] || [];
                    const val = String(row[nameColIdx] || '').trim();
                    if (val && !/^(total|balance|average|subtotal)$/i.test(val)) {
                        validRowCount++;
                    }
                }
                let score = validRowCount;
                if (headers.some(h => h.includes('selling price') || h.includes('new price') || h.includes('sale price') || h.includes('saleprice') || h.includes('cost price') || h.includes('balance stock') || h.includes('qty') || h.includes('விற்பனை விலை'))) {
                    score += 200;
                }
                if (headers.some(h => h.includes('branch')) && headers.some(h => h.includes('item code') || h.includes('code') || h.includes('sku'))) {
                    score += 150;
                }
                if (sheetName.toLowerCase().includes('stock and sales') || sheetName.toLowerCase().includes('inventory') || sheetName.toLowerCase().includes('catalog')) {
                    score += 100;
                }
                if (/^\.?\d{1,2}[.-]\d{1,2}[.-]\d{2,4}$/.test(sheetName) || /^\.?\d{1,2}$/.test(sheetName)) {
                    score -= 50;
                }
                if (score > bestScore) {
                    bestScore = score;
                    selectedSheetName = sheetName;
                    headerRowIndex = foundHeaderIdx;
                    rawSheetRows = raw;
                }
            }
        }
        let rows = [];
        if (rawSheetRows.length > headerRowIndex) {
            const headers = (rawSheetRows[headerRowIndex] || []).map(c => String(c ?? '').trim());
            for (let r = headerRowIndex + 1; r < rawSheetRows.length; r++) {
                const rowData = rawSheetRows[r] || [];
                if (!rowData || rowData.every(c => c === '' || c === null || c === undefined))
                    continue;
                const rowObj = {};
                for (let c = 0; c < headers.length; c++) {
                    const h = headers[c] || `__EMPTY_${c}`;
                    rowObj[h] = rowData[c] ?? '';
                }
                rows.push(rowObj);
            }
        }
        const sheet = workbook.Sheets[selectedSheetName];
        if (rows.length === 0) {
            rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
        }
        // Preview rows are already validated and converted to the canonical POS
        // field names. Do not pass them through workbook/header auto-detection a
        // second time: that can reinterpret a custom source sheet and silently
        // lose Product Name, causing every reviewed row to be skipped.
        if (reviewedRows)
            rows = reviewedRows;
        if (rows.length === 0)
            return { success: false, error: 'No data found in file' };
        if (!reviewedRows && isWooCommerceExport(rows)) {
            const importUser = store.get('auth_user');
            const importBranchId = isSuperAdmin(importUser) ? null : (importUser?.branch_id || null);
            const stockBranchId = importUser?.branch_id || 'b1111111-1111-4111-8111-111111111111';
            const canImportStock = (0, branchAccess_1.canManageAllBranchStock)(db, importUser);
            const productHasBrand = hasColumn(db, 'products', 'brand');
            const productHasWeight = hasColumn(db, 'products', 'weight');
            const productHasProductType = hasColumn(db, 'products', 'product_type');
            const productHasNotForSale = hasColumn(db, 'products', 'not_for_sale');
            const syncOps = [];
            const sups = db.prepare('SELECT id, name FROM suppliers').all();
            const supMap = new Map(sups.map(s => [s.name.toLowerCase(), s.id]));
            const wooById = new Map();
            const wooBySku = new Map();
            for (const row of rows) {
                const id = getColumn(row, 'ID');
                const sku = getColumn(row, 'SKU');
                if (id)
                    wooById.set(id, row);
                if (sku)
                    wooBySku.set(sku, row);
            }
            const resolveWooParent = (row) => {
                const parent = getColumn(row, 'Parent');
                if (!parent)
                    return undefined;
                const idMatch = parent.match(/^id:(\d+)$/);
                if (idMatch)
                    return wooById.get(idMatch[1]);
                return wooBySku.get(parent);
            };
            let imported = 0;
            let created = 0;
            let updated = 0;
            let skipped = 0;
            let deactivatedDuplicates = 0;
            const errors = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                try {
                    const parent = resolveWooParent(row);
                    const inherited = parent || row;
                    const sku = getColumn(row, 'SKU');
                    const name = getColumn(row, 'Name') || sku;
                    if (!name) {
                        skipped++;
                        continue;
                    }
                    const wooType = getColumn(row, 'Type').toLowerCase();
                    const categoryValue = (0, catalog_1.normalizeCategoryPath)(getColumn(row, 'Categories') || getColumn(inherited, 'Categories'));
                    const categoryPaths = splitCategoryPaths(categoryValue);
                    const categoryId = categoryPaths.length ? await ensureCategoryPath(db, categoryPaths[0], syncOps) : null;
                    const supplierName = getColumn(row, 'Supplier', 'Vendor');
                    const supplierId = supplierName ? (supMap.get(supplierName.toLowerCase()) || null) : null;
                    const brand = getColumn(inherited, 'Brands', 'Brand') || null;
                    const description = getColumn(row, 'Description') || getColumn(row, 'Short description') || null;
                    const imageUrl = firstImage(getColumn(row, 'Images') || getColumn(inherited, 'Images'));
                    const sellingPrice = parseNumber(getColumn(row, 'Regular price', 'Sale price'));
                    const stockQty = parseInteger(getColumn(row, 'Stock'));
                    const barcode = getColumn(row, 'GTIN, UPC, EAN, or ISBN') || null;
                    const weight = parseNumber(getColumn(row, 'Weight (kg)', 'Weight'));
                    const minStock = parseInteger(getColumn(row, 'Low stock amount')) || 5;
                    const finalSku = (0, catalog_1.buildSku)(db, brand, categoryPaths[0]?.join(' > ') || name, sku);
                    const target = findExistingProduct(db, finalSku, barcode, name);
                    if (target && duplicateStrategy === 'skip') {
                        skipped++;
                        continue;
                    }
                    const productId = target ? String(target.id) : crypto_1.default.randomUUID();
                    let payload;
                    if (target && duplicateStrategy === 'fill_empty') {
                        payload = {
                            id: productId,
                            branch_id: target.branch_id ?? importBranchId,
                            name: target.name || name,
                            sku: target.sku || finalSku,
                            barcode: target.barcode || barcode || null,
                            category_id: target.category_id || categoryId || null,
                            supplier_id: target.supplier_id || supplierId || null,
                            unit: target.unit || 'pcs',
                            cost_price: Number(target.cost_price || 0),
                            selling_price: Number(target.selling_price || 0) > 0 ? Number(target.selling_price) : sellingPrice,
                            tax_rate: Number(target.tax_rate || 0),
                            min_stock_level: (Number(target.min_stock_level || 5) !== 5) ? Number(target.min_stock_level) : (minStock || 5),
                            description: target.description || description || null,
                            image_url: target.image_url || imageUrl || null,
                            brand: productHasBrand ? (target.brand || brand || null) : undefined,
                            weight: productHasWeight ? (Number(target.weight || 0) > 0 ? Number(target.weight) : (weight || null)) : undefined,
                            product_type: target.product_type || (wooType === 'variation' ? 'variation' : 'single'),
                            not_for_sale: Number(target.not_for_sale ?? (wooType === 'variable' ? 1 : 0)),
                        };
                    }
                    else {
                        payload = {
                            id: productId,
                            branch_id: importBranchId,
                            name: target ? (name || target.name) : name,
                            sku: target ? (finalSku || target.sku) : finalSku,
                            barcode: barcode || target?.barcode || null,
                            category_id: categoryId || target?.category_id || null,
                            supplier_id: supplierId || target?.supplier_id || null,
                            unit: 'pcs',
                            cost_price: 0,
                            selling_price: sellingPrice || Number(target?.selling_price || 0),
                            tax_rate: 0,
                            min_stock_level: minStock,
                            description: description || target?.description || null,
                            image_url: imageUrl || target?.image_url || null,
                            brand,
                            weight,
                            product_type: wooType === 'variation' ? 'variation' : 'single',
                            not_for_sale: wooType === 'variable' ? 1 : 0,
                        };
                    }
                    if (target) {
                        const updateFields = [
                            'name=@name',
                            'sku=@sku',
                            'barcode=@barcode',
                            'category_id=@category_id',
                            'supplier_id=@supplier_id',
                            'unit=@unit',
                            'cost_price=@cost_price',
                            'selling_price=@selling_price',
                            'tax_rate=@tax_rate',
                            'min_stock_level=@min_stock_level',
                            'description=@description',
                            'image_url=@image_url',
                            'is_active=1',
                        ];
                        if (productHasBrand)
                            updateFields.push('brand=@brand');
                        if (productHasWeight)
                            updateFields.push('weight=@weight');
                        if (productHasProductType)
                            updateFields.push('product_type=@product_type');
                        if (productHasNotForSale)
                            updateFields.push('not_for_sale=@not_for_sale');
                        db.prepare(`UPDATE products SET ${updateFields.join(', ')}, updated_at=datetime('now') WHERE id=@id`).run({ ...payload, sku: payload.sku || finalSku });
                        syncOps.push({ table: 'products', id: productId, operation: 'UPDATE', data: payload });
                        updated++;
                    }
                    else {
                        db.prepare(`INSERT INTO products (id, branch_id, category_id, supplier_id, sku, barcode, name, description,
                image_url, unit, cost_price, selling_price, tax_rate, min_stock_level)
                VALUES (@id, @branch_id, @category_id, @supplier_id, @sku, @barcode, @name, @description,
                @image_url, @unit, @cost_price, @selling_price, @tax_rate, @min_stock_level)`).run({ ...payload, sku: finalSku });
                        if (productHasBrand && brand)
                            db.prepare('UPDATE products SET brand=? WHERE id=?').run(brand, productId);
                        if (productHasWeight)
                            db.prepare('UPDATE products SET weight=? WHERE id=?').run(weight, productId);
                        if (productHasProductType)
                            db.prepare('UPDATE products SET product_type=? WHERE id=?').run(payload.product_type, productId);
                        if (productHasNotForSale)
                            db.prepare('UPDATE products SET not_for_sale=? WHERE id=?').run(payload.not_for_sale, productId);
                        syncOps.push({ table: 'products', id: productId, operation: 'INSERT', data: { ...payload, sku: finalSku, is_active: true } });
                        created++;
                    }
                    const duplicates = db.prepare(`
              SELECT id FROM products
              WHERE id <> ? AND lower(name) = lower(?) AND is_active = 1
            `).all(productId, name);
                    for (const dup of duplicates) {
                        db.prepare("UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(dup.id);
                        syncOps.push({ table: 'products', id: dup.id, operation: 'UPDATE', data: { id: dup.id, is_active: 0 } });
                        deactivatedDuplicates++;
                    }
                    const existingStock = db.prepare(`
              SELECT id, quantity, damaged_qty FROM stocks
              WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL
            `).get(productId, stockBranchId);
                    if (!canImportStock && stockQty !== Number(existingStock?.quantity || 0)) {
                        throw new Error('Only main-branch inventory managers can import stock quantities');
                    }
                    if (existingStock && stockQty < Number(existingStock.damaged_qty || 0)) {
                        throw new Error('Imported stock cannot be lower than the recorded damaged quantity');
                    }
                    let stockMovement = null;
                    db.transaction(() => {
                        if (existingStock) {
                            db.prepare('UPDATE stocks SET quantity=?, updated_at=datetime(\x27now\x27) WHERE id=?').run(stockQty, existingStock.id);
                        }
                        else {
                            db.prepare('INSERT INTO stocks (id, product_id, branch_id, warehouse_id, quantity) VALUES (?,?,?,?,?)')
                                .run(crypto_1.default.randomUUID(), productId, stockBranchId, null, stockQty);
                        }
                        const delta = stockQty - Number(existingStock?.quantity || 0);
                        if (delta !== 0) {
                            stockMovement = (0, stockMovement_1.insertStockMovement)(db, {
                                product_id: productId,
                                from_branch_id: delta < 0 ? stockBranchId : null,
                                to_branch_id: delta > 0 ? stockBranchId : null,
                                quantity: Math.abs(delta),
                                movement_type: 'ADJUSTMENT',
                                notes: 'WooCommerce import stock reconciliation',
                                created_by: importUser?.id || null,
                            });
                        }
                    })();
                    await (0, stockSync_1.syncStockRow)(db, productId, stockBranchId);
                    if (stockMovement)
                        await (0, syncQueue_1.enqueuSync)('stock_movements', String(stockMovement.id), 'INSERT', stockMovement);
                    imported++;
                }
                catch (rowErr) {
                    errors.push(`Row ${i + 2}: ${rowErr.message}`);
                    skipped++;
                }
            }
            for (const op of syncOps) {
                await (0, syncQueue_1.enqueuSync)(op.table, op.id, op.operation, op.data);
            }
            return {
                success: true,
                data: { imported, created, updated, skipped, deactivatedDuplicates, errors, mode: 'woocommerce' }
            };
        }
        if (!reviewedRows && isHeaderlessCodeNameFile(rows)) {
            const importUser = getAuthUser();
            const importBranchId = isSuperAdmin(importUser) ? null : (importUser?.branch_id || null);
            const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
            let imported = 0, created = 0, updated = 0, skipped = 0;
            const errors = [];
            const warnings = [];
            for (let i = 0; i < raw.length; i++) {
                try {
                    const code = String(raw[i][0] ?? '').trim();
                    const name = String(raw[i][1] ?? '').trim();
                    if (!name) {
                        skipped++;
                        continue;
                    }
                    if (!code) {
                        warnings.push(`Row ${i + 1}: "${name}" — Code / SKU வழங்கப்படவில்லை (No Code/SKU provided)`);
                    }
                    const sku = code || `NO-SKU-${crypto_1.default.randomUUID().slice(0, 8).toUpperCase()}`;
                    const existing = findExistingProduct(db, code || null, null, name);
                    if (existing) {
                        if (duplicateStrategy === 'skip') {
                            skipped++;
                            continue;
                        }
                        const finalName = duplicateStrategy === 'fill_empty' ? (existing.name || name) : name;
                        const finalSku = duplicateStrategy === 'fill_empty' ? (existing.sku || sku) : (sku || existing.sku);
                        db.prepare(`UPDATE products SET name=?, sku=?, is_active=1, updated_at=datetime('now') WHERE id=?`)
                            .run(finalName, finalSku, existing.id);
                        await (0, syncQueue_1.enqueuSync)('products', String(existing.id), 'UPDATE', { id: existing.id, name: finalName, sku: finalSku, is_active: 1 });
                        updated++;
                    }
                    else {
                        const productId = crypto_1.default.randomUUID();
                        db.prepare(`INSERT INTO products (id, branch_id, name, sku, unit, cost_price, selling_price, tax_rate, min_stock_level)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(productId, importBranchId, name, sku, 'pcs', 0, 0, 0, 5);
                        await (0, syncQueue_1.enqueuSync)('products', productId, 'INSERT', {
                            id: productId, branch_id: importBranchId, name, sku, unit: 'pcs',
                            cost_price: 0, selling_price: 0, tax_rate: 0, min_stock_level: 5, is_active: true,
                        });
                        created++;
                    }
                    imported++;
                }
                catch (rowErr) {
                    errors.push(`Row ${i + 1}: ${rowErr.message}`);
                    skipped++;
                }
            }
            return { success: true, data: { imported, created, updated, skipped, errors, warnings, mode: 'code_name_list' } };
        }
        // Flexible column mapping (case-insensitive, trim, punctuation-agnostic)
        const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/.]+/g, '');
        const colMap = (row, ...aliases) => {
            const keys = Object.keys(row);
            // Prefer every exact alias before fuzzy matches: "Stock Date" must
            // never win over the actual "Qty" column in furniture stock sheets.
            for (const alias of aliases) {
                const found = keys.find(k => norm(k) === norm(alias));
                if (found && row[found] !== undefined && row[found] !== null && String(row[found]).trim() !== '') {
                    return String(row[found]).trim();
                }
            }
            // A reviewed mapping is explicit: never fall back to a similarly named
            // column (e.g. purchase/wholesale price becoming the selling price).
            if (reviewedRows)
                return '';
            for (const alias of aliases) {
                const aNorm = norm(alias);
                const found = keys.find(k => {
                    const kNorm = norm(k);
                    if (aNorm === 'stock' && ['stockdate', 'stockvalue', 'stockvaluelkr'].includes(kNorm))
                        return false;
                    return kNorm === aNorm || (aNorm.length >= 4 && (kNorm.startsWith(aNorm) || kNorm.includes(aNorm)));
                });
                if (found && row[found] !== undefined && row[found] !== null && String(row[found]).trim() !== '') {
                    return String(row[found]).trim();
                }
            }
            return '';
        };
        // Pre-load categories and suppliers by name for lookup
        const cats = db.prepare('SELECT id, name FROM categories').all();
        const sups = db.prepare('SELECT id, name FROM suppliers').all();
        const catMap = new Map(cats.map(c => [c.name.toLowerCase(), c.id]));
        const supMap = new Map(sups.map(s => [s.name.toLowerCase(), s.id]));
        // Pre-load all branches for branch-wise stock mapping
        const allBranches = db.prepare('SELECT id, name, code, is_active FROM branches').all();
        const importUser = store.get('auth_user');
        const defaultBranchId = importUser?.branch_id || (allBranches.find(b => b.is_active)?.id) || 'b1111111-1111-4111-8111-111111111111';
        const appSettings = store.get('app_settings') || {};
        const isFurniture = appSettings.business_type === 'furniture';
        const isSupermarket = appSettings.business_type === 'supermarket' || importUser?.business_type === 'supermarket';
        const furnitureSheet = rows.some(row => colMap(row, 'branch') && colMap(row, 'item code') && colMap(row, 'stock date'));
        if (furnitureSheet && !isFurniture)
            return { success: false, error: 'This branch stock sheet is available only for furniture companies' };
        // Standard product columns to protect from false-positive branch matching
        const standardCols = new Set([
            'name', 'productname', 'sku', 'productcode', 'code', 'category', 'categoryname',
            'price', 'sellingprice', 'cost', 'costprice', 'barcode', 'supplier', 'suppliername',
            'unit', 'tax', 'taxrate', 'vat', 'discount', 'discountpct', 'discountpercentage',
            'discountpercent', 'minstock', 'minstocklevel', 'reorder', 'reorderlevel',
            'description', 'desc', 'notes', 'isactive', 'status', 'brand', 'branch', 'stockdate',
            'shortname', 'isbn', 'rackno', 'imageurl', 'saleby', 'commissiontype',
            'customfield1', 'customfield2', 'customfield3', 'wholesaleprice', 'weight',
            'employeecommission', 'notforsale', 'enableemi', 'managestock', 'fastproduct', 'saleaslatestprice'
        ]);
        const normClean = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s_\-\(\)\[\]:#/]+/g, '');
        // Helper to extract stock counts for all branches from row columns
        const extractRowBranchStocks = (row) => {
            const result = new Map();
            let missingBranchStock;
            const rowKeys = Object.keys(row);
            for (const branch of allBranches) {
                const bClean = normClean(branch.name);
                const bCodeClean = branch.code ? normClean(branch.code) : '';
                for (const key of rowKeys) {
                    const kNorm = norm(key);
                    if (standardCols.has(kNorm))
                        continue;
                    const kClean = normClean(key);
                    const isMatch = kClean === `stock${bClean}` ||
                        kClean === `${bClean}stock` ||
                        kClean === `qty${bClean}` ||
                        kClean === `${bClean}qty` ||
                        kClean === `quantity${bClean}` ||
                        kClean === `${bClean}quantity` ||
                        (bCodeClean && (kClean === `stock${bCodeClean}` ||
                            kClean === `${bCodeClean}stock` ||
                            kClean === `qty${bCodeClean}` ||
                            kClean === `${bCodeClean}qty` ||
                            kClean === `quantity${bCodeClean}` ||
                            kClean === `${bCodeClean}quantity` ||
                            kClean === bCodeClean)) ||
                        (kClean === bClean);
                    if (isMatch) {
                        const valStr = String(row[key] ?? '').trim().replace(/,/g, '');
                        if (valStr !== '' && !/^no$/i.test(valStr)) {
                            const parsed = parseInt(valStr, 10);
                            if (!isNaN(parsed) && parsed >= 0) {
                                result.set(branch.id, { qty: parsed, branchName: branch.name });
                            }
                        }
                    }
                }
            }
            // Fallback: If no branch-specific columns matched in this row, check for generic Stock column and optional Branch column
            if (result.size === 0) {
                const branchVal = colMap(row, 'branch', 'branchname', 'branch name', 'branchcode', 'branch code', 'location');
                const stockVal = colMap(row, 'balance stock', 'balancestock', 'balance', 'balalnce', 'opening stock', 'openingstock', 'stock', 'quantity', 'qty', 'quantity of stock', 'quantityofstock', 'current stock', 'currentstock', 'quantity of sales', 'quantityofsales');
                if (stockVal !== '' && !/^no$/i.test(stockVal)) {
                    const parsed = parseInt(String(stockVal).replace(/,/g, '').trim(), 10);
                    if (!isNaN(parsed) && parsed >= 0) {
                        let targetBranch;
                        if (branchVal) {
                            const bValNorm = norm(branchVal);
                            targetBranch = allBranches.find(b => norm(b.name) === bValNorm || (b.code && norm(b.code) === bValNorm));
                        }
                        if (targetBranch) {
                            result.set(targetBranch.id, { qty: parsed, branchName: targetBranch.name });
                        }
                        else if (branchVal && isFurniture) {
                            // Furniture imports stage stock until the named branch is created.
                            missingBranchStock = { branchName: branchVal.trim(), qty: parsed };
                        }
                        else {
                            targetBranch = allBranches.find(b => b.id === defaultBranchId) || allBranches[0];
                            if (targetBranch) {
                                result.set(targetBranch.id, { qty: parsed, branchName: targetBranch.name });
                            }
                        }
                    }
                }
            }
            return { branchStocks: result, missingBranchStock };
        };
        let imported = 0, created = 0, updated = 0, skipped = 0;
        const errors = [];
        const warnings = [];
        const missingBranchesMap = new Map();
        const missingBranchesQtyMap = new Map();
        let totalPendingStocksCount = 0;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            try {
                const name = colMap(row, 'name', 'productname', 'product name', 'item name', 'itemname', 'description', 'desc', 'பொருளின் பெயர்', 'பொருள்');
                const rawSku = colMap(row, 'sku', 'code', 'itemcode', 'item code', 'product code', 'product no', 'productno', 'பொருள் குறியீடு').trim();
                const rawBarcode = colMap(row, 'barcode', 'ean', 'upc', 'gtin', 'isbn').trim();
                const categoryName = colMap(row, 'category', 'categoryname', 'category name', 'வகை', 'பிரிவு');
                const supplierName = colMap(row, 'supplier', 'suppliername', 'supplier name', 'vendor');
                const rawUnit = colMap(row, 'unit', 'uom', 'measure', 'அலகு');
                const costPrice = parseFloat(colMap(row, 'cost', 'costprice', 'cost price', 'purchase price', 'வாங்கிய விலை', 'unit cost').replace(/,/g, '') || '0') || 0;
                const sellingPrice = parseFloat(colMap(row, 'new price', 'newprice', 'price', 'sellingprice', 'selling price', 'sale price', 'saleprice', 'mrp', 'விற்பனை விலை').replace(/,/g, '') || '0') || 0;
                const taxRate = parseFloat(colMap(row, 'tax', 'taxrate', 'tax rate', 'vat').replace(/,/g, '') || '0') || 0;
                const minStockText = colMap(row, 'min stock level', 'minstock', 'min stock', 'reorder', 'reorder level');
                const minStock = minStockText === '' ? 5 : Number(minStockText.replace(/,/g, ''));
                if (!Number.isInteger(minStock) || minStock < 0)
                    throw new Error('Min Stock Level must be a non-negative integer');
                const additionalFields = isFurniture ? (0, productSpreadsheet_1.readAdditionalProductFields)(row) : {};
                const description = colMap(row, 'description', 'desc', 'notes');
                const stockDateVal = colMap(row, 'stock date', 'stockdate', 'date', 'stock_date');
                const discountVal = colMap(row, 'discount', 'discountpct', 'discountpercentage', 'discountpercent', 'discount_pct', 'discount_percentage', 'discount %', 'discount percentage');
                if (!name) {
                    skipped++;
                    continue;
                }
                let unit = 'pcs';
                if (rawUnit) {
                    const uLower = rawUnit.toLowerCase();
                    if (uLower.includes('kg') || uLower.includes('kilo'))
                        unit = 'kg';
                    else if (uLower.includes('ltr') || uLower.includes('liter') || uLower.includes('litre'))
                        unit = 'ltr';
                    else if (uLower.includes('pkt') || uLower.includes('packet'))
                        unit = 'pkt';
                    else if (uLower.includes('box'))
                        unit = 'box';
                    else if (uLower.includes('g') || uLower.includes('gm'))
                        unit = 'g';
                    else if (uLower !== '1' && !/^\d+$/.test(uLower))
                        unit = rawUnit;
                }
                // Reviewed furniture imports require an explicit SKU. Preserve it exactly,
                // including legitimate short codes such as "NO".
                const hasSku = reviewedRows ? rawSku !== '' : rawSku !== '' && !/^no$/i.test(rawSku);
                const hasBarcode = rawBarcode !== '' && !/^no$/i.test(rawBarcode);
                let discountPct = 0;
                if (discountVal !== '') {
                    const parsed = parseFloat(discountVal.replace(/%/g, '').trim());
                    if (isNaN(parsed)) {
                        errors.push(`Row ${i + 2}: Invalid Discount Percentage value "${discountVal}". Must be a number between 0 and 100.`);
                        skipped++;
                        continue;
                    }
                    if (parsed < 0 || parsed > 100) {
                        errors.push(`Row ${i + 2}: Discount Percentage must be between 0 and 100. Received: ${parsed}%`);
                        skipped++;
                        continue;
                    }
                    discountPct = parsed;
                }
                const normalizedCategory = (0, catalog_1.normalizeCategoryPath)(categoryName);
                let categoryId = normalizedCategory ? (catMap.get((0, catalog_1.titleCase)(normalizedCategory).toLowerCase()) || null) : null;
                // Auto-create category in DB if provided in Excel but missing in DB
                if (normalizedCategory && !categoryId) {
                    const newCatId = crypto_1.default.randomUUID();
                    const catTitle = (0, catalog_1.titleCase)(normalizedCategory);
                    try {
                        db.prepare('INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at) VALUES (?, ?, 0, 1, datetime(\x27now\x27), datetime(\x27now\x27))')
                            .run(newCatId, catTitle);
                        catMap.set(catTitle.toLowerCase(), newCatId);
                        categoryId = newCatId;
                        await (0, syncQueue_1.enqueuSync)('categories', newCatId, 'INSERT', { id: newCatId, name: catTitle, is_active: 1 });
                    }
                    catch {
                        // Ignore if already created
                    }
                }
                let supplierId = supplierName ? (supMap.get(supplierName.toLowerCase()) || null) : null;
                if (isFurniture && supplierName && !supplierId) {
                    supplierId = crypto_1.default.randomUUID();
                    db.prepare('INSERT INTO suppliers (id, name) VALUES (?, ?)').run(supplierId, supplierName);
                    supMap.set(supplierName.toLowerCase(), supplierId);
                    await (0, syncQueue_1.enqueuSync)('suppliers', supplierId, 'INSERT', { id: supplierId, name: supplierName, is_active: 1 });
                }
                // Determine branch ownership for imported products
                const importUser = store.get('auth_user');
                const importBranchId = isSuperAdmin(importUser) ? null : (importUser?.branch_id || null);
                // Fallback SKU generation if missing
                const catPrefix = (normalizedCategory || 'PRD').trim().slice(0, 3).toUpperCase().replace(/[^A-Z]/g, '') || 'PRD';
                const fallbackSku = `${catPrefix}-${String(i + 1).padStart(3, '0')}`;
                // Lookup existing product by user-supplied SKU, Barcode, or Name — PREVENTS DUPLICATE ENTRY
                const existing = reviewedRows
                    ? db.prepare('SELECT * FROM products WHERE lower(trim(sku)) = lower(trim(?)) LIMIT 1').get(rawSku)
                    : findExistingProduct(db, hasSku ? rawSku : null, hasBarcode ? rawBarcode : null, name, isSupermarket);
                if (existing && duplicateStrategy === 'skip') {
                    skipped++;
                    continue;
                }
                const productId = existing ? String(existing.id) : crypto_1.default.randomUUID();
                let appliedDiscount = discountPct;
                const importActive = reviewedRows && existing ? Number(additionalFields.is_active ?? existing.is_active ?? 1) : 1;
                const finalBarcode = hasBarcode ? rawBarcode : (existing ? existing.barcode : null);
                const finalSku = hasSku
                    ? (!isSupermarket ? resolveUniqueSku(db, rawSku, name, productId) : rawSku)
                    : (existing
                        ? existing.sku
                        : (hasBarcode ? rawBarcode : fallbackSku));
                if (existing) {
                    let finalName;
                    let finalCategoryId;
                    let finalSupplierId;
                    let updatedBarcode;
                    let updatedSku;
                    let finalUnit;
                    let finalCost;
                    let finalSelling;
                    let finalTax;
                    let finalDiscount;
                    let finalMinStock;
                    let finalDesc;
                    if (duplicateStrategy === 'fill_empty') {
                        // Fill only fields that were empty in previous upload
                        finalName = existing.name || name;
                        updatedSku = hasSku ? (!isSupermarket ? resolveUniqueSku(db, rawSku, name, productId) : (existing.sku || rawSku)) : existing.sku;
                        updatedBarcode = existing.barcode || (hasBarcode ? rawBarcode : null);
                        finalCategoryId = existing.category_id || categoryId || null;
                        finalSupplierId = existing.supplier_id || supplierId || null;
                        finalUnit = (existing.unit && existing.unit !== 'pcs') ? existing.unit : (unit || 'pcs');
                        finalCost = (Number(existing.cost_price || 0) > 0) ? Number(existing.cost_price) : costPrice;
                        finalSelling = (Number(existing.selling_price || 0) > 0) ? Number(existing.selling_price) : sellingPrice;
                        finalTax = (Number(existing.tax_rate || 0) > 0) ? Number(existing.tax_rate) : taxRate;
                        finalDiscount = (Number(existing.discount_pct || 0) > 0) ? Number(existing.discount_pct) : discountPct;
                        finalMinStock = (Number(existing.min_stock_level || 5) !== 5) ? Number(existing.min_stock_level) : (minStock || 5);
                        finalDesc = existing.description || (description || null);
                    }
                    else {
                        // Override with new CSV data
                        finalName = name || existing.name;
                        updatedSku = hasSku ? (!isSupermarket ? resolveUniqueSku(db, rawSku, name, productId) : rawSku) : existing.sku;
                        updatedBarcode = hasBarcode ? rawBarcode : existing.barcode;
                        finalCategoryId = categoryId || existing.category_id;
                        finalSupplierId = supplierId || existing.supplier_id;
                        finalUnit = reviewedRows && String(row.Unit ?? '').trim() === ''
                            ? (existing.unit || 'pcs')
                            : (unit || existing.unit || 'pcs');
                        finalCost = reviewedRows ? (String(row['Cost Price'] ?? '').trim() !== '' ? costPrice : Number(existing.cost_price || 0)) : costPrice > 0 ? costPrice : existing.cost_price || 0;
                        finalSelling = reviewedRows ? (String(row['Selling Price'] ?? '').trim() !== '' ? sellingPrice : Number(existing.selling_price || 0)) : sellingPrice > 0 ? sellingPrice : existing.selling_price || 0;
                        finalTax = reviewedRows ? (String(row['Tax Rate'] ?? '').trim() !== '' ? taxRate : Number(existing.tax_rate || 0)) : taxRate > 0 ? taxRate : existing.tax_rate || 0;
                        finalDiscount = reviewedRows ? (String(row['Discount Percentage'] ?? '').trim() !== '' ? discountPct : Number(existing.discount_pct || 0)) : discountPct > 0 ? discountPct : existing.discount_pct || 0;
                        finalMinStock = reviewedRows ? (minStockText !== '' ? minStock : Number(existing.min_stock_level ?? 5)) : minStock !== 5 ? minStock : existing.min_stock_level || 5;
                        finalDesc = description || existing.description;
                    }
                    appliedDiscount = finalDiscount;
                    db.prepare(`UPDATE products SET name=?, sku=?, category_id=?, supplier_id=?, barcode=?, unit=?,
              cost_price=?, selling_price=?, tax_rate=?, discount_pct=?, min_stock_level=?, description=?, is_active=?, updated_at=datetime('now')
              WHERE id=?`).run(finalName, updatedSku, finalCategoryId, finalSupplierId, updatedBarcode, finalUnit, finalCost, finalSelling, finalTax, finalDiscount, finalMinStock, finalDesc, importActive, productId);
                    await (0, syncQueue_1.enqueuSync)('products', productId, 'UPDATE', {
                        id: productId, name: finalName, sku: updatedSku, barcode: updatedBarcode, category_id: finalCategoryId,
                        supplier_id: finalSupplierId, unit: finalUnit, cost_price: finalCost,
                        selling_price: finalSelling, tax_rate: finalTax, discount_pct: finalDiscount, min_stock_level: finalMinStock,
                        description: finalDesc, is_active: Boolean(importActive)
                    });
                    updated++;
                }
                else {
                    db.prepare(`INSERT INTO products (id, branch_id, name, sku, barcode, category_id, supplier_id, unit,
              cost_price, selling_price, tax_rate, discount_pct, min_stock_level, description)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(productId, importBranchId, name, finalSku, finalBarcode, categoryId, supplierId, unit, costPrice, sellingPrice, taxRate, discountPct, minStock, description || null);
                    await (0, syncQueue_1.enqueuSync)('products', productId, 'INSERT', {
                        id: productId, branch_id: importBranchId, name, sku: finalSku, barcode: finalBarcode,
                        category_id: categoryId, supplier_id: supplierId, unit, cost_price: costPrice,
                        selling_price: sellingPrice, tax_rate: taxRate, discount_pct: discountPct, min_stock_level: minStock,
                        description: description || null, is_active: true
                    });
                    created++;
                }
                // Persist optional full-template fields as well as the original stock-only format.
                if (isFurniture) {
                    const values = { ...additionalFields };
                    if (minStockText !== '')
                        values.alert_qty = minStock;
                    const fields = Object.keys(values).filter(field => hasColumn(db, 'products', field)
                        && (!existing || duplicateStrategy !== 'fill_empty' || existing[field] === null || existing[field] === undefined || existing[field] === ''));
                    if (fields.length) {
                        db.prepare(`UPDATE products SET ${fields.map(field => `${field} = ?`).join(', ')}, updated_at=datetime('now') WHERE id = ?`)
                            .run(...fields.map(field => values[field]), productId);
                        await (0, syncQueue_1.enqueuSync)('products', productId, existing ? 'UPDATE' : 'INSERT', { id: productId, ...Object.fromEntries(fields.map(field => [field, values[field]])) });
                    }
                }
                // Keep the product-scoped discount rule consistent with the value that
                // was actually persisted (including an explicit reviewed value of 0).
                if (appliedDiscount > 0) {
                    const existingDisc = db.prepare("SELECT id FROM discounts WHERE scope = 'product' AND product_id = ? AND branch_id IS NULL").get(productId);
                    if (existingDisc) {
                        db.prepare("UPDATE discounts SET value = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?").run(appliedDiscount, existingDisc.id);
                    }
                    else {
                        db.prepare("INSERT INTO discounts (id, name, type, value, scope, product_id, is_active) VALUES (?, ?, 'percentage', ?, 'product', ?, 1)")
                            .run(crypto_1.default.randomUUID(), `${name} discount`, appliedDiscount, productId);
                    }
                }
                else if (reviewedRows && existing) {
                    db.prepare("UPDATE discounts SET value = 0, is_active = 0, updated_at = datetime('now') WHERE scope = 'product' AND product_id = ? AND branch_id IS NULL")
                        .run(productId);
                }
                // Set opening stock branch-wise for all branches specified in row
                const { branchStocks, missingBranchStock } = extractRowBranchStocks(row);
                if (branchStocks.size > 0) {
                    const user = store.get('auth_user');
                    if (!(0, branchAccess_1.canManageAllBranchStock)(db, user)) {
                        throw new Error('Only main-branch inventory managers can import stock quantities');
                    }
                    for (const [branchId, { qty: branchStockQty, branchName }] of branchStocks.entries()) {
                        const existingStock = db.prepare('SELECT id, quantity, damaged_qty FROM stocks WHERE product_id=? AND branch_id=?').get(productId, branchId);
                        if (duplicateStrategy === 'fill_empty' && existingStock && Number(existingStock.quantity) > 0) {
                            // Keep existing stock untouched
                            continue;
                        }
                        if (existingStock && branchStockQty < Number(existingStock.damaged_qty || 0)) {
                            throw new Error(`Imported stock for branch "${branchName}" cannot be lower than the recorded damaged quantity (${existingStock.damaged_qty})`);
                        }
                        let stockMovement = null;
                        db.transaction(() => {
                            if (existingStock) {
                                db.prepare(`UPDATE stocks SET quantity=?, updated_at=datetime('now') WHERE product_id=? AND branch_id=?`).run(branchStockQty, productId, branchId);
                            }
                            else {
                                db.prepare(`INSERT INTO stocks (id, product_id, branch_id, quantity) VALUES (?,?,?,?)`).run(crypto_1.default.randomUUID(), productId, branchId, branchStockQty);
                            }
                            const delta = branchStockQty - Number(existingStock?.quantity || 0);
                            if (delta !== 0) {
                                stockMovement = (0, stockMovement_1.insertStockMovement)(db, {
                                    product_id: productId,
                                    from_branch_id: delta < 0 ? branchId : null,
                                    to_branch_id: delta > 0 ? branchId : null,
                                    quantity: Math.abs(delta),
                                    movement_type: 'ADJUSTMENT',
                                    notes: `Product import opening stock (${branchName})`,
                                    created_by: user?.id || null,
                                });
                            }
                        })();
                        await (0, stockSync_1.syncStockRow)(db, productId, branchId);
                        if (stockMovement)
                            await (0, syncQueue_1.enqueuSync)('stock_movements', String(stockMovement.id), 'INSERT', stockMovement);
                    }
                }
                if (missingBranchStock && missingBranchStock.qty > 0) {
                    const user = store.get('auth_user');
                    if (!(0, branchAccess_1.canManageAllBranchStock)(db, user)) {
                        throw new Error('Only main-branch inventory managers can import stock quantities');
                    }
                    const bName = missingBranchStock.branchName;
                    (0, pendingBranchStocks_1.recordPendingBranchStock)(db, {
                        branchName: bName,
                        productId,
                        quantity: missingBranchStock.qty,
                        stockDate: (0, pendingBranchStocks_1.parseDateFlex)(stockDateVal),
                        salePrice: sellingPrice > 0 ? sellingPrice : undefined,
                        notes: `Furniture import stock (${description || name})`
                    });
                    missingBranchesMap.set(bName, (missingBranchesMap.get(bName) || 0) + 1);
                    missingBranchesQtyMap.set(bName, (missingBranchesQtyMap.get(bName) || 0) + missingBranchStock.qty);
                    totalPendingStocksCount++;
                }
                imported++;
            }
            catch (rowErr) {
                errors.push(`Row ${i + 2}: ${rowErr.message}`);
                skipped++;
            }
        }
        if (missingBranchesMap.size > 0) {
            for (const [bName, count] of missingBranchesMap.entries()) {
                const totalQty = missingBranchesQtyMap.get(bName) || 0;
                warnings.push(`Branch "${bName}" does not exist in the system. ${count} item(s) (${totalQty} total quantity) held in PENDING stock. Please create branch "${bName}" in Branch Settings to apply this stock automatically.`);
            }
        }
        const missingBranches = Array.from(missingBranchesMap.entries()).map(([name, itemCount]) => ({
            name,
            itemCount,
            totalQty: missingBranchesQtyMap.get(name) || 0
        }));
        return {
            success: true,
            data: {
                imported,
                created,
                updated,
                skipped,
                errors,
                warnings,
                mode: 'standard',
                duplicateStrategy,
                missingBranches,
                pendingBranchStocksCount: totalPendingStocksCount
            }
        };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:normalizeCatalog', async () => {
        const db = (0, database_1.getDb)();
        const syncOps = [];
        let categoriesUpdated = 0;
        let productsUpdated = 0;
        const categories = db.prepare('SELECT * FROM categories ORDER BY parent_id, sort_order, name').all();
        for (const cat of categories) {
            const name = (0, catalog_1.titleCase)(cat.name);
            const shortCode = String(cat.short_code || '').trim() || (0, catalog_1.categoryCodeFromName)(name);
            const patch = {};
            if (name !== cat.name)
                patch.name = name;
            if (shortCode !== cat.short_code)
                patch.short_code = shortCode;
            if (Object.keys(patch).length) {
                db.prepare(`UPDATE categories SET ${Object.keys(patch).map(k => `${k}=@${k}`).join(', ')}, updated_at=datetime('now') WHERE id=@id`)
                    .run({ ...patch, id: cat.id });
                syncOps.push({ table: 'categories', id: String(cat.id), operation: 'UPDATE', data: { id: cat.id, ...patch } });
                categoriesUpdated++;
            }
        }
        const products = db.prepare(`
        SELECT p.*, c.name AS category_name
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.is_active = 1
        ORDER BY p.name
      `).all();
        const seen = new Set();
        for (const product of products) {
            const categoryName = String(product.category_name || '').trim();
            const brand = String(product.brand || '').trim();
            const sku = String(product.sku || '').trim();
            const generated = (0, catalog_1.buildSku)(db, brand, categoryName || String(product.name || ''), sku);
            let nextSku = generated;
            let suffix = 2;
            while (seen.has(nextSku) || db.prepare('SELECT id FROM products WHERE sku=? AND id<>?').get(nextSku, product.id)) {
                nextSku = `${generated}-${suffix++}`;
            }
            seen.add(nextSku);
            if (nextSku !== sku) {
                db.prepare('UPDATE products SET sku=?, updated_at=datetime(\x27now\x27) WHERE id=?').run(nextSku, product.id);
                syncOps.push({ table: 'products', id: String(product.id), operation: 'UPDATE', data: { id: product.id, sku: nextSku } });
                productsUpdated++;
            }
            else {
                seen.add(sku);
            }
        }
        for (const op of syncOps) {
            await (0, syncQueue_1.enqueuSync)(op.table, op.id, op.operation, op.data);
        }
        return { success: true, data: { categoriesUpdated, productsUpdated } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:catalogAudit', async () => {
        const db = (0, database_1.getDb)();
        const missingSku = db.prepare(`
        SELECT COUNT(*) AS count
        FROM products
        WHERE is_active = 1 AND (sku IS NULL OR TRIM(sku) = '' OR sku LIKE 'NO-SKU-%' OR sku LIKE 'PENDING-%')
      `).get();
        const duplicateSkuGroups = db.prepare(`
        SELECT COUNT(*) AS count FROM (
          SELECT sku
          FROM products
          WHERE is_active = 1 AND sku IS NOT NULL AND TRIM(sku) != '' AND sku NOT LIKE 'NO-SKU-%' AND sku NOT LIKE 'PENDING-%'
          GROUP BY sku
          HAVING COUNT(*) > 1
        )
      `).get();
        const duplicateSkuProducts = db.prepare(`
        SELECT COALESCE(SUM(cnt - 1), 0) AS count FROM (
          SELECT COUNT(*) AS cnt
          FROM products
          WHERE is_active = 1 AND sku IS NOT NULL AND TRIM(sku) != ''
          GROUP BY sku
          HAVING COUNT(*) > 1
        )
      `).get();
        const categories = db.prepare('SELECT name, short_code, parent_id FROM categories WHERE is_active = 1').all();
        const titleCase = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
            .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join(' ');
        const nonNormalizedCategories = categories.filter(cat => String(cat.name || '') !== titleCase(cat.name)).length;
        const missingShortCodes = categories.filter(cat => !String(cat.short_code || '').trim()).length;
        const rootCategories = categories.filter(cat => !cat.parent_id).length;
        return {
            success: true,
            data: {
                totalProducts: db.prepare('SELECT COUNT(*) AS count FROM products').get().count,
                missingSku: missingSku.count,
                duplicateSkuGroups: duplicateSkuGroups.count,
                duplicateSkuProducts: duplicateSkuProducts.count,
                totalCategories: categories.length,
                rootCategories,
                missingShortCodes,
                nonNormalizedCategories,
            },
        };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:exportCsv', async () => {
        const result = await electron_1.dialog.showSaveDialog({
            title: 'Export Products CSV',
            defaultPath: `products-${new Date().toISOString().slice(0, 10)}.csv`,
            filters: [{ name: 'CSV', extensions: ['csv'] }]
        });
        if (result.canceled || !result.filePath)
            return { success: false, error: 'Cancelled' };
        const db = (0, database_1.getDb)();
        const authUser = getAuthUser();
        const superAdmin = isSuperAdmin(authUser);
        const branchId = authUser?.branch_id;
        const canManageAll = (0, branchAccess_1.canManageAllBranchStock)(db, authUser);
        const branches = db.prepare('SELECT id, name, code FROM branches WHERE is_active = 1 ORDER BY name ASC').all();
        const allStocks = db.prepare('SELECT product_id, branch_id, quantity FROM stocks').all();
        const stockMap = new Map();
        for (const s of allStocks) {
            stockMap.set(`${s.product_id}:${s.branch_id}`, Number(s.quantity) || 0);
        }
        let sql = `
        SELECT p.id, p.sku, p.barcode, p.name, c.name as category, sp.name as supplier,
               p.unit, p.cost_price, p.selling_price, p.discount_pct as discount_percentage, p.tax_rate, p.min_stock_level,
               p.description, p.is_active
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN suppliers sp ON sp.id = p.supplier_id
        WHERE 1=1
      `;
        const params = [];
        if (!superAdmin && branchId && !canManageAll) {
            sql += ' AND (p.branch_id = ? OR p.branch_id IS NULL)';
            params.push(branchId);
        }
        sql += ' ORDER BY p.name';
        const rows = db.prepare(sql).all(...params);
        const branchHeaders = canManageAll && branches.length > 0
            ? branches.map(b => `Stock (${b.name})`)
            : ['Stock'];
        const headers = [
            'Product Name', 'SKU', 'Category', 'Cost Price', 'Selling Price',
            ...branchHeaders,
            'Discount Percentage', 'Barcode', 'Supplier', 'Unit', 'Tax Rate', 'Min Stock Level', 'Description', 'Is Active'
        ];
        const csvRows = rows.map(row => {
            const prodId = String(row.id || '');
            const branchStockValues = canManageAll && branches.length > 0
                ? branches.map(b => String(stockMap.get(`${prodId}:${b.id}`) ?? 0))
                : [String(stockMap.get(`${prodId}:${branchId || ''}`) ?? 0)];
            const line = [
                csvCell(row.name),
                csvCell(row.sku),
                csvCell(row.category),
                csvCell(row.cost_price),
                csvCell(row.selling_price),
                ...branchStockValues.map(v => csvCell(v)),
                csvCell(row.discount_percentage),
                csvCell(row.barcode),
                csvCell(row.supplier),
                csvCell(row.unit),
                csvCell(row.tax_rate),
                csvCell(row.min_stock_level),
                csvCell(row.description),
                csvCell(row.is_active ? '1' : '0')
            ];
            return line.join(',');
        });
        const csv = [headers.join(','), ...csvRows].join('\r\n');
        try {
            fs_1.default.writeFileSync(result.filePath, csv, 'utf8');
        }
        catch (err) {
            if (err?.code === 'EBUSY' || err?.code === 'EPERM' || String(err?.message || err).includes('EBUSY')) {
                return {
                    success: false,
                    error: `File is locked or open in Excel: "${path_1.default.basename(result.filePath)}". Please close it in Excel and try again, or save with a different filename.`
                };
            }
            throw err;
        }
        return { success: true, data: { path: result.filePath, exported: rows.length } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'products:downloadTemplate', async () => {
        const furniture = (store.get('app_settings') || {}).business_type === 'furniture';
        if (furniture) {
            const XLSX = require('xlsx');
            const result = await electron_1.dialog.showSaveDialog({ title: 'Download Furniture Product Import Template', defaultPath: 'furniture-product-import-template.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
            if (result.canceled || !result.filePath)
                return { success: false, error: 'Cancelled' };
            const branches = (0, database_1.getDb)().prepare('SELECT name FROM branches WHERE is_active = 1 ORDER BY name ASC').all();
            const book = (0, productSpreadsheet_1.createFurnitureProductTemplate)(branches);
            XLSX.writeFile(book, result.filePath);
            return { success: true, data: { path: result.filePath } };
        }
        const result = await electron_1.dialog.showSaveDialog({
            title: 'Download Product Bulk Upload Template',
            defaultPath: 'product-import-template.csv',
            filters: [{ name: 'CSV', extensions: ['csv'] }]
        });
        if (result.canceled || !result.filePath)
            return { success: false, error: 'Cancelled' };
        const db = (0, database_1.getDb)();
        const branches = db.prepare('SELECT id, name, code FROM branches WHERE is_active = 1 ORDER BY name ASC').all();
        const branchStockHeaders = branches.length > 0
            ? branches.map(b => `Stock (${b.name})`)
            : ['Stock (Main Branch)', 'Stock (Branch 2)'];
        const headers = [
            'Product Name', 'SKU', 'Category', 'Cost Price', 'Selling Price',
            ...branchStockHeaders,
            'Discount Percentage', 'Barcode', 'Supplier', 'Unit', 'Tax Rate', 'Min Stock Level', 'Description'
        ];
        const sampleCounts1 = branches.length > 0 ? branches.map((_, i) => String(Math.max(5, 20 - i * 5))) : ['20', '15'];
        const sampleCounts2 = branches.length > 0 ? branches.map((_, i) => String(Math.max(2, 10 - i * 3))) : ['10', '5'];
        const sampleCounts3 = branches.length > 0 ? branches.map((_, i) => String(Math.max(10, 50 - i * 15))) : ['50', '30'];
        const sampleRows = [
            ['Chair', 'C001', 'Furniture', '5000', '7500', ...sampleCounts1, '10', '4791234567801', 'Local Supplier', 'pcs', '0', '5', 'Ergonomic wooden chair'],
            ['Table', 'T001', 'Furniture', '10000', '15000', ...sampleCounts2, '15', '4791234567802', 'Local Supplier', 'pcs', '0', '5', 'Dining wooden table'],
            ['Ponni Rice 5kg', 'NP-RICE-5KG', 'Groceries', '850', '980', ...sampleCounts3, '0', '4791234567890', 'Local Supplier', 'pcs', '0', '10', 'Premium ponni boiled rice 5kg bag'],
        ];
        const csvContent = [
            headers.join(','),
            ...sampleRows.map(row => row.map(cell => csvCell(cell)).join(','))
        ].join('\r\n');
        try {
            fs_1.default.writeFileSync(result.filePath, csvContent, 'utf8');
        }
        catch (err) {
            if (err?.code === 'EBUSY' || err?.code === 'EPERM' || String(err?.message || err).includes('EBUSY')) {
                return {
                    success: false,
                    error: `File is locked or open in Excel: "${path_1.default.basename(result.filePath)}". Please close it in Excel and try again, or save with a different filename.`
                };
            }
            throw err;
        }
        return { success: true, data: { path: result.filePath } };
    });
}
