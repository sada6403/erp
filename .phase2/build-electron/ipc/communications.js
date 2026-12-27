"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerCommunicationHandlers = registerCommunicationHandlers;
exports.startReminderScheduler = startReminderScheduler;
const electron_1 = require("electron");
const emailService_1 = require("../services/emailService");
const smsService_1 = require("../services/smsService");
const whatsappService_1 = require("../services/whatsappService");
const database_1 = require("../database");
const notifications_1 = require("./notifications");
const chitNotifications_1 = require("../services/chitNotifications");
const companyWorkspace_1 = require("../services/companyWorkspace");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
// Settings are persisted as one nested blob under 'app_settings' (see
// electron/ipc/settings.ts's settings:update) — a flat store.get('email_enabled')
// reads a key that's never written and always falls back to its default.
function appSettings() {
    return store.get('app_settings') || {};
}
function registerCommunicationHandlers() {
    // ── Email ──────────────────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:email:test', async (_e, testTo, overrideConfig) => (0, emailService_1.testEmail)(testTo, overrideConfig));
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:email:sendInvoice', async (_e, payload) => {
        const companyName = String(appSettings().company_name ?? 'POS System');
        return (0, emailService_1.sendEmail)({
            to: payload.to,
            subject: `Invoice #${payload.invoiceNumber} from ${companyName}`,
            html: (0, emailService_1.invoiceEmailHtml)({ ...payload, companyName }),
        });
    });
    // ── SMS ────────────────────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:sms:test', async (_e, testTo) => (0, smsService_1.testSms)(testTo));
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:sms:send', async (_e, payload) => {
        return (0, smsService_1.sendSms)(payload);
    });
    // ── WhatsApp ───────────────────────────────────────────────────────────────
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:whatsapp:test', async (_e, testTo) => (0, whatsappService_1.testWhatsApp)(testTo));
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:whatsapp:send', async (_e, payload) => {
        return (0, whatsappService_1.sendWhatsApp)(payload);
    });
    // ── Manual Reminder for a specific installment ─────────────────────────────
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:sendInstallmentReminder', async (_e, installmentId) => {
        const db = (0, database_1.getDb)();
        const inst = db.prepare(`
      SELECT i.*, c.name as customer_name, c.phone as customer_phone, c.email as customer_email
      FROM installments i
      JOIN customers c ON c.id = i.customer_id
      WHERE i.id = ?
    `).get(installmentId);
        if (!inst)
            return { success: false, error: 'Installment not found' };
        const settings = appSettings();
        const cfg = {
            companyName: String(settings.company_name ?? 'POS System'),
            currency: String(settings.currency_symbol ?? 'Rs.'),
        };
        const isOverdue = new Date(String(inst.next_due_date)) < new Date();
        const dueDate = String(inst.next_due_date);
        const amount = Number(Number(inst.due_amount) - Number(inst.paid_amount)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const results = {};
        // Email
        if (inst.customer_email) {
            results.email = await (0, emailService_1.sendEmail)({
                to: String(inst.customer_email),
                subject: isOverdue
                    ? `⚠ Overdue Payment — ${cfg.companyName}`
                    : `Installment Reminder — ${cfg.companyName}`,
                html: (0, emailService_1.installmentReminderHtml)({
                    companyName: cfg.companyName,
                    customerName: String(inst.customer_name),
                    dueDate,
                    dueAmount: amount,
                    currency: cfg.currency,
                    overdue: isOverdue,
                }),
            });
        }
        // SMS
        if (inst.customer_phone) {
            const msg = isOverdue
                ? (0, smsService_1.installmentOverdueMessage)(String(inst.customer_name), amount, cfg.currency, dueDate, cfg.companyName)
                : (0, smsService_1.installmentDueMessage)(String(inst.customer_name), amount, cfg.currency, dueDate, cfg.companyName);
            results.sms = await (0, smsService_1.sendSms)({ to: String(inst.customer_phone), message: msg, event: isOverdue ? 'installment_overdue' : 'installment_due' });
        }
        return { success: true, results };
    });
    // ── Send Low Stock alert (manual trigger) ──────────────────────────────────
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'comm:sendLowStockAlert', async (_e, adminEmail) => {
        const db = (0, database_1.getDb)();
        const items = db.prepare(`
      SELECT p.name, p.sku, pi.quantity as current, p.min_stock_level as min
      FROM product_inventory pi
      JOIN products p ON p.id = pi.product_id
      WHERE pi.quantity <= p.min_stock_level AND pi.quantity >= 0
      ORDER BY pi.quantity ASC
      LIMIT 30
    `).all();
        if (!items.length)
            return { success: true, message: 'No low stock items' };
        const settings = appSettings();
        const companyName = String(settings.company_name ?? 'POS System');
        const toEmail = adminEmail || String(settings.company_email ?? '');
        const adminPhone = String(settings.company_phone ?? '');
        const results = {};
        if (toEmail) {
            results.email = await (0, emailService_1.sendEmail)({
                to: toEmail,
                subject: `⚠ Low Stock Alert — ${items.length} items need restocking`,
                html: (0, emailService_1.lowStockAlertHtml)({ companyName, items }),
            });
        }
        if (adminPhone) {
            results.sms = await (0, smsService_1.sendSms)({ to: adminPhone, message: (0, smsService_1.lowStockMessage)(items.length, companyName), event: 'low_stock' });
        }
        return { success: true, results, count: items.length };
    });
}
// ── Daily Reminder Scheduler ─────────────────────────────────────────────────
// Called once on startup; schedules itself to run every 24 hours at 9 AM
function startReminderScheduler() {
    const runReminders = async () => {
        try {
            const db = (0, database_1.getDb)();
            const settings = appSettings();
            const companyName = String(settings.company_name ?? 'POS System');
            const currency = String(settings.currency_symbol ?? 'Rs.');
            // Automatic (scheduler-driven) sends — gated per-event by the
            // Notification Triggers settings (Issue 24a). Manual sends
            // (comm:sendInstallmentReminder / comm:sendLowStockAlert, an admin
            // explicitly clicking "send now") are intentionally NOT gated by these
            // toggles, same as the "Send Test Email" button.
            const installmentEmailAllowed = (0, chitNotifications_1.notificationAllowed)(settings, 'installment', 'email');
            const installmentSmsAllowed = (0, chitNotifications_1.notificationAllowed)(settings, 'installment', 'sms');
            const lowStockEmailAllowed = (0, chitNotifications_1.notificationAllowed)(settings, 'low_stock', 'email');
            const lowStockSmsAllowed = (0, chitNotifications_1.notificationAllowed)(settings, 'low_stock', 'sms');
            const pick = (cond) => db.prepare(`
        SELECT i.id, i.branch_id, i.next_due_date, i.due_amount, i.paid_amount,
               c.name as customer_name, c.phone, c.email
        FROM installments i
        JOIN customers c ON c.id = i.customer_id
        WHERE i.status = 'active' AND i.due_amount > i.paid_amount AND ${cond}
      `).all();
            const overdue = pick(`i.next_due_date < date('now','+330 minutes')`);
            const dueToday = pick(`i.next_due_date = date('now','+330 minutes')`);
            const due1Day = pick(`i.next_due_date = date('now', '+330 minutes', '+1 day')`); // 1-day reminder
            const dueSoon = pick(`i.next_due_date = date('now', '+330 minutes', '+3 days')`); // 3-day reminder
            // In-app notification for admins & managers — always, even without email/SMS.
            // Deduped to at most once per calendar day.
            const today = new Date().toISOString().slice(0, 10);
            const notedToday = (type, branchId) => Boolean(db.prepare(`SELECT 1 FROM notifications WHERE type=? AND target_branch_id IS ? AND date(created_at,'+330 minutes')=? LIMIT 1`).get(type, branchId, today));
            const targetFor = (branchId, permission) => branchId
                ? { branchId, requiredPermission: permission }
                : { roleScope: 'owner', requiredPermission: permission };
            const branchGroups = (rows) => {
                const grouped = new Map();
                for (const row of rows) {
                    const branchId = row.branch_id ? String(row.branch_id) : null;
                    grouped.set(branchId, [...(grouped.get(branchId) || []), row]);
                }
                return grouped;
            };
            for (const [branchId, rows] of branchGroups(overdue)) {
                if (notedToday('installment_overdue', branchId))
                    continue;
                (0, notifications_1.createNotification)('installment_overdue', 'Overdue Installments', `${rows.length} installment${rows.length > 1 ? 's are' : ' is'} overdue and need follow-up.`, { count: rows.length, branchId }, targetFor(branchId, 'customers'));
            }
            const upcomingByBranch = branchGroups([...dueToday, ...due1Day, ...dueSoon]);
            for (const [branchId, rows] of upcomingByBranch) {
                if (notedToday('installment_due', branchId))
                    continue;
                const sameBranch = (items) => items.filter(item => (item.branch_id ? String(item.branch_id) : null) === branchId).length;
                const todayCount = sameBranch(dueToday);
                const tomorrowCount = sameBranch(due1Day);
                const soonCount = sameBranch(dueSoon);
                (0, notifications_1.createNotification)('installment_due', 'Installment Payments Due', `${todayCount} due today, ${tomorrowCount} due tomorrow, ${soonCount} due in 3 days.`, { count: rows.length, today: todayCount, in1: tomorrowCount, in3: soonCount, branchId }, targetFor(branchId, 'customers'));
            }
            // Smart Buy: pre-redemption contribution due reminders + final-cycle
            // "scheme closing" heads-up — sends to customers via whichever of
            // email/SMS/WhatsApp is configured, and always logs an admin-facing
            // in-app summary (own channels checked internally, so this must run
            // even when only WhatsApp — not email/SMS — is enabled).
            try {
                const { branches } = await (0, chitNotifications_1.runChitPaymentDueSweep)(db);
                for (const branch of branches) {
                    if (!branch.dueCount || notedToday('chit_payment_due', branch.branchId))
                        continue;
                    (0, notifications_1.createNotification)('chit_payment_due', 'Smart Buy Payments Due', `${branch.dueCount} member(s) across ${branch.schemeCount} scheme(s) haven't paid this month's Smart Buy installment yet.`, { dueCount: branch.dueCount, schemeCount: branch.schemeCount, branchId: branch.branchId }, targetFor(branch.branchId, 'chits'));
                }
                const closingSchemes = await (0, chitNotifications_1.runChitSchemeClosingSweep)(db);
                const closingByBranch = new Map();
                for (const scheme of closingSchemes) {
                    closingByBranch.set(scheme.branchId, [...(closingByBranch.get(scheme.branchId) || []), scheme]);
                }
                for (const [branchId, schemes] of closingByBranch) {
                    if (notedToday('chit_scheme_closing', branchId))
                        continue;
                    const names = schemes.map(s => s.schemeName).join(', ');
                    (0, notifications_1.createNotification)('chit_scheme_closing', 'Smart Buy Scheme(s) Closing', `${schemes.length} scheme(s) entering their final cycle: ${names}.`, { schemes, branchId }, targetFor(branchId, 'chits'));
                }
            }
            catch { /* Smart Buy sweep must never break the rest of the scheduler */ }
            // Branch performance alert — a branch with zero SmartBuy collections
            // so far this month, once past the configured day-of-month (gives
            // collection time to start before flagging it as a concern).
            try {
                const savedSettings = store.get('app_settings') || {};
                const alertDay = Number(savedSettings.smartbuy_branch_alert_day ?? 15) || 15;
                const dayOfMonth = new Date().getDate();
                if (dayOfMonth >= alertDay) {
                    const quietBranches = db.prepare(`
            SELECT b.id, b.name FROM branches b
            WHERE b.is_active = 1
              AND EXISTS (SELECT 1 FROM chit_schemes cs WHERE cs.branch_id = b.id AND cs.status = 'active')
              AND NOT EXISTS (
                SELECT 1 FROM chit_contributions cc
                WHERE cc.branch_id = b.id AND cc.status = 'approved'
                  AND strftime('%Y-%m', cc.paid_at, '+330 minutes') = strftime('%Y-%m', 'now', '+330 minutes')
              )
          `).all();
                    if (quietBranches.length && !notedToday('branch_performance_alert', null)) {
                        const names = quietBranches.map(b => b.name).join(', ');
                        (0, notifications_1.createNotification)('branch_performance_alert', 'Branch Performance Alert', `${quietBranches.length} branch(es) have zero SmartBuy collections this month: ${names}.`, { branches: quietBranches }, { roleScope: 'owner' });
                    }
                }
            }
            catch { /* Branch alert sweep must never break the rest of the scheduler */ }
            // Customer email / SMS reminders — only if configured.
            if (installmentEmailAllowed || installmentSmsAllowed) {
                for (const inst of overdue) {
                    const amount = Number(Number(inst.due_amount) - Number(inst.paid_amount)).toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
                    const dueDate = String(inst.next_due_date);
                    if (inst.email && installmentEmailAllowed) {
                        await (0, emailService_1.sendEmail)({
                            to: String(inst.email),
                            subject: `⚠ Overdue Payment — ${companyName}`,
                            html: (0, emailService_1.installmentReminderHtml)({ companyName, customerName: String(inst.customer_name), dueDate, dueAmount: amount, currency, overdue: true }),
                        }).catch(() => { });
                    }
                    if (inst.phone && installmentSmsAllowed) {
                        await (0, smsService_1.sendSms)({ to: String(inst.phone), message: (0, smsService_1.installmentOverdueMessage)(String(inst.customer_name), amount, currency, dueDate, companyName), event: 'installment_overdue' }).catch(() => { });
                    }
                }
                for (const inst of [...dueToday, ...due1Day, ...dueSoon]) {
                    const amount = Number(Number(inst.due_amount) - Number(inst.paid_amount)).toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
                    const dueDate = String(inst.next_due_date);
                    if (inst.email && installmentEmailAllowed) {
                        await (0, emailService_1.sendEmail)({
                            to: String(inst.email),
                            subject: `Installment Reminder — ${companyName}`,
                            html: (0, emailService_1.installmentReminderHtml)({ companyName, customerName: String(inst.customer_name), dueDate, dueAmount: amount, currency }),
                        }).catch(() => { });
                    }
                    if (inst.phone && installmentSmsAllowed) {
                        await (0, smsService_1.sendSms)({ to: String(inst.phone), message: (0, smsService_1.installmentDueMessage)(String(inst.customer_name), amount, currency, dueDate, companyName), event: 'installment_due' }).catch(() => { });
                    }
                }
            }
            // Low stock email/SMS once a day
            if (lowStockEmailAllowed || lowStockSmsAllowed) {
                const lowItems = db.prepare(`
          SELECT p.name, p.sku, pi.quantity as current, p.min_stock_level as min
          FROM product_inventory pi
          JOIN products p ON p.id = pi.product_id
          WHERE pi.quantity <= p.min_stock_level AND pi.quantity >= 0
          LIMIT 30
        `).all();
                if (lowItems.length > 0) {
                    const adminEmail = String(settings.company_email ?? '');
                    const adminPhone = String(settings.company_phone ?? '');
                    if (adminEmail && lowStockEmailAllowed) {
                        await (0, emailService_1.sendEmail)({
                            to: adminEmail,
                            subject: `⚠ Low Stock Alert — ${lowItems.length} items`,
                            html: (0, emailService_1.lowStockAlertHtml)({ companyName, items: lowItems }),
                        }).catch(() => { });
                    }
                    if (adminPhone && lowStockSmsAllowed) {
                        await (0, smsService_1.sendSms)({ to: adminPhone, message: (0, smsService_1.lowStockMessage)(lowItems.length, companyName), event: 'low_stock' }).catch(() => { });
                    }
                }
            }
        }
        catch { /* scheduler must never crash the app */ }
    };
    // Schedule: run once after 30s (give DB time to init), then every 24h
    setTimeout(() => {
        runReminders();
        setInterval(runReminders, 24 * 60 * 60 * 1000);
    }, 30000);
}
