"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.stagePurchaseBills = stagePurchaseBills;
exports.persistStagedBills = persistStagedBills;
exports.completeStagedBills = completeStagedBills;
exports.discardStagedBills = discardStagedBills;
exports.requireSavedPurchaseBill = requireSavedPurchaseBill;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const pending = new Map();
function stagePurchaseBills(paths, directory, owner) {
    if (!paths.length)
        throw new Error('Upload at least one supplier bill (PDF or image)');
    fs_1.default.mkdirSync(directory, { recursive: true });
    const files = [];
    try {
        for (const source of paths) {
            const ext = path_1.default.extname(source).toLowerCase();
            const mime = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
            const stat = fs_1.default.statSync(source);
            if (!mime[ext] || !stat.isFile() || stat.size <= 0 || stat.size > 15 * 1024 * 1024)
                throw new Error('Choose a PDF/JPG/PNG bill no larger than 15 MB');
            const stored = (0, crypto_1.randomUUID)() + ext;
            fs_1.default.copyFileSync(source, path_1.default.join(directory, stored));
            files.push({ id: (0, crypto_1.randomUUID)(), original_name: path_1.default.basename(source), stored_name: stored, relative_path: `purchase-invoices/${stored}`, mime_type: mime[ext], file_size: stat.size, uploaded_by: owner });
        }
        const token = (0, crypto_1.randomUUID)();
        pending.set(token, { owner, directory, files, created: Date.now() });
        return { token, files: files.map(file => ({ id: file.id, original_name: file.original_name })) };
    }
    catch (e) {
        for (const file of files)
            fs_1.default.rmSync(path_1.default.join(directory, String(file.stored_name)), { force: true });
        throw e;
    }
}
function persistStagedBills(db, purchaseId, token, owner) {
    if (!token)
        return;
    const entry = pending.get(token);
    if (!entry || entry.owner !== owner || Date.now() - entry.created > 3600000)
        throw new Error('Selected bills expired; select them again');
    for (const file of entry.files)
        if (!fs_1.default.existsSync(path_1.default.join(entry.directory, String(file.stored_name))))
            throw new Error('Selected bill file is missing; upload it again');
    for (const file of entry.files)
        db.prepare(`INSERT INTO purchase_attachments (id,purchase_id,original_name,stored_name,relative_path,mime_type,file_size,uploaded_by)
    VALUES (@id,@purchase_id,@original_name,@stored_name,@relative_path,@mime_type,@file_size,@uploaded_by)`).run({ ...file, purchase_id: purchaseId });
}
function completeStagedBills(token) { if (token)
    pending.delete(token); }
function discardStagedBills(token, directory, owner) {
    const entry = pending.get(token);
    if (!entry || entry.owner !== owner)
        return;
    for (const file of entry.files)
        fs_1.default.rmSync(path_1.default.join(directory, String(file.stored_name)), { force: true });
    pending.delete(token);
}
/** Used inside the purchase transaction, so a missing bill rolls stock back. */
function requireSavedPurchaseBill(db, purchaseId) {
    if (!db.prepare('SELECT 1 FROM purchase_attachments WHERE purchase_id=? AND is_active=1 LIMIT 1').get(purchaseId))
        throw new Error('Supplier bill upload is required. Upload a PDF or image before saving this purchase.');
}
