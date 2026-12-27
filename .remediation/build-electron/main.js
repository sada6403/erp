"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const electron_updater_1 = require("electron-updater");
const path_1 = __importDefault(require("path"));
const url_1 = require("url");
const database_1 = require("./database");
const products_1 = require("./ipc/products");
const invoices_1 = require("./ipc/invoices");
const holds_1 = require("./ipc/holds");
const customers_1 = require("./ipc/customers");
const agents_1 = require("./ipc/agents");
const regions_1 = require("./ipc/regions");
const stocks_1 = require("./ipc/stocks");
const auth_1 = require("./ipc/auth");
const sync_1 = require("./ipc/sync");
const printer_1 = require("./ipc/printer");
const settings_1 = require("./ipc/settings");
const analytics_1 = require("./ipc/analytics");
const admin_1 = require("./ipc/admin");
const orders_1 = require("./ipc/orders");
const appAccess_1 = require("./ipc/appAccess");
const appRequests_1 = require("./ipc/appRequests");
const salesTeam_1 = require("./ipc/salesTeam");
const onlineStore_1 = require("./ipc/onlineStore");
const appVersions_1 = require("./ipc/appVersions");
const productReviews_1 = require("./ipc/productReviews");
const purchases_1 = require("./ipc/purchases");
const investments_1 = require("./ipc/investments");
const management_1 = require("./ipc/management");
const returns_1 = require("./ipc/returns");
const cashRegister_1 = require("./ipc/cashRegister");
const activation_1 = require("./ipc/activation");
const notifications_1 = require("./ipc/notifications");
const reports_1 = require("./ipc/reports");
const communications_1 = require("./ipc/communications");
const loyalty_1 = require("./ipc/loyalty");
const coupons_1 = require("./ipc/coupons");
const batches_1 = require("./ipc/batches");
const discounts_1 = require("./ipc/discounts");
const branchTransfers_1 = require("./ipc/branchTransfers");
const backup_1 = require("./ipc/backup");
const monitor_1 = require("./ipc/monitor");
const license_1 = require("./ipc/license");
const chits_1 = require("./ipc/chits");
const commissions_1 = require("./ipc/commissions");
const editRequests_1 = require("./ipc/editRequests");
const backupService_1 = require("./services/backupService");
const licenseService_1 = require("./services/licenseService");
const syncService_1 = require("./services/syncService");
const claimReminderService_1 = require("./services/claimReminderService");
const companyWorkspace_1 = require("./services/companyWorkspace");
const branchHubRuntime_1 = require("./services/branchHubRuntime");
const keywords_1 = require("./ipc/keywords");
const testing_1 = require("./ipc/testing");
const testingMode_1 = require("./services/testingMode");
const imports_1 = require("./ipc/imports");
const isDev = process.env.NODE_ENV === 'development';
const devPort = process.env.DEV_PORT || '5173';
// Without this, launching the app twice runs two independent SyncService
// loops against the same SQLite file — concurrent writers hit SQLITE_BUSY,
// which sync's per-table try/catch swallows silently, so pulls/pushes for
// whichever table loses the race just vanish with no visible error.
if (!isDev && !electron_1.app.requestSingleInstanceLock()) {
    electron_1.app.quit();
}
else {
    electron_1.app.on('second-instance', () => {
        const existing = electron_1.BrowserWindow.getAllWindows()[0];
        if (existing) {
            if (existing.isMinimized())
                existing.restore();
            existing.focus();
        }
    });
    // Hardware acceleration is essential for the dense POS grids, charts and
    // scrolling views. Software rendering made the renderer saturate the CPU and
    // could stall the whole laptop. Keep an explicit escape hatch for the rare
    // machine whose graphics driver cannot render Electron correctly.
    if (process.argv.includes('--disable-gpu') || process.env.POS_DISABLE_GPU === '1') {
        electron_1.app.disableHardwareAcceleration();
    }
    if (process.platform === 'win32') {
        electron_1.app.setAppUserModelId('com.enterprise.pos-erp');
    }
    // Register custom protocol scheme before app is ready
    electron_1.protocol.registerSchemesAsPrivileged([
        { scheme: 'app-img', privileges: { bypassCSP: true, stream: true, secure: true, supportFetchAPI: true } }
    ]);
    let mainWindow = null;
    let syncService = null;
    let claimReminderService = null;
    function getWindowIconPath() {
        const fs = require('fs');
        const candidates = [
            electron_1.app.isPackaged ? path_1.default.join(process.resourcesPath, 'assets', 'icon.ico') : '',
            path_1.default.join(__dirname, '../assets/icon.ico'),
            path_1.default.join(__dirname, '../assets/icon.png'),
        ].filter(Boolean);
        return candidates.find((candidate) => fs.existsSync(candidate));
    }
    function createWindow() {
        // No File/Edit/View/Window/Help bar — Electron's default menu ships a
        // "Reload"/"Force Reload" item (and Ctrl+R/Ctrl+Shift+R accelerators)
        // that fully reloads the renderer on a stray click, wiping whatever the
        // cashier/manager was doing. Not appropriate for a POS terminal anyway.
        electron_1.Menu.setApplicationMenu(null);
        const iconPath = getWindowIconPath();
        mainWindow = new electron_1.BrowserWindow({
            width: 1440,
            height: 900,
            minWidth: 1280,
            minHeight: 768,
            backgroundColor: '#0f172a',
            show: false,
            icon: iconPath,
            webPreferences: {
                preload: path_1.default.join(__dirname, 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
                webSecurity: true
            }
        });
        if (isDev) {
            mainWindow.loadURL(`http://localhost:${devPort}`);
        }
        else {
            mainWindow.loadFile(path_1.default.join(__dirname, '../dist/index.html'));
        }
        mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
            console.log(`[RENDERER][${level}] ${message} (${sourceId}:${line})`);
        });
        mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
            console.error(`[RENDERER] Failed to load: ${url} — ${code} ${desc}`);
        });
        mainWindow.once('ready-to-show', () => {
            mainWindow?.show();
            mainWindow?.focus();
            if (isDev)
                mainWindow?.webContents.openDevTools();
        });
        // Fallback: force show after 10s if ready-to-show never fires
        setTimeout(() => { if (mainWindow && !mainWindow.isVisible())
            mainWindow.show(); }, 10000);
        mainWindow.webContents.setWindowOpenHandler(({ url }) => {
            // window.open('', ...) (e.g. a print-preview popup) resolves to 'about:blank' —
            // handing that to the OS shell has no registered handler and pops an unwanted
            // "Get an app to open this link" dialog. Only hand off real http(s) links.
            if (/^https?:\/\//i.test(url))
                electron_1.shell.openExternal(url);
            return { action: 'deny' };
        });
        mainWindow.on('closed', () => { mainWindow = null; });
    }
    async function bootstrap() {
        await electron_1.app.whenReady();
        if ((0, testingMode_1.isTestingMode)()) {
            const { session } = require('electron');
            session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
                const url = new URL(details.url);
                const local = ['file:', 'data:', 'devtools:'].includes(url.protocol) || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
                callback({ cancel: !local });
            });
        }
        // Register custom protocol handler for offline image loading.
        // SECURITY: urlPath comes from a product's stored image_url (renderer
        // src/lib/imageUrl.ts builds `app-img://<value>` from it) — that column is
        // reachable via CSV/Excel import and cloud sync, not just the built-in
        // upload picker, so it must be treated as untrusted input. Without the
        // containment check below, a value like `../../../../Windows/System32/...`
        // or an encoded equivalent resolves outside the uploads directory and lets
        // the app read (and serve back into the renderer) an arbitrary file on
        // disk — e.g. the app's own SQLite DB or OS files. Resolving the final
        // path and verifying it's still inside uploadsDir closes that off; any
        // request that would escape is rejected with 403 instead of served.
        const uploadsDir = (0, companyWorkspace_1.getWorkspaceDataPath)('uploads');
        electron_1.protocol.handle('app-img', (request) => {
            const urlPath = decodeURIComponent(request.url.replace('app-img://', ''));
            const filePath = path_1.default.resolve(uploadsDir, urlPath);
            if (filePath !== uploadsDir && !filePath.startsWith(uploadsDir + path_1.default.sep)) {
                return new Response('Forbidden', { status: 403 });
            }
            return electron_1.net.fetch((0, url_1.pathToFileURL)(filePath).toString());
        });
        await (0, database_1.initDatabase)();
        (0, settings_1.ensureSettingsDefaults)();
        // Register all IPC handlers
        (0, auth_1.registerAuthHandlers)(electron_1.ipcMain);
        (0, testing_1.registerTestingHandlers)(electron_1.ipcMain);
        (0, products_1.registerProductHandlers)(electron_1.ipcMain);
        (0, invoices_1.registerInvoiceHandlers)(electron_1.ipcMain);
        (0, holds_1.registerHoldHandlers)(electron_1.ipcMain);
        (0, customers_1.registerCustomerHandlers)(electron_1.ipcMain);
        (0, agents_1.registerAgentHandlers)(electron_1.ipcMain);
        (0, regions_1.registerRegionHandlers)(electron_1.ipcMain);
        (0, stocks_1.registerStockHandlers)(electron_1.ipcMain);
        (0, sync_1.registerSyncHandlers)(electron_1.ipcMain);
        (0, printer_1.registerPrinterHandlers)(electron_1.ipcMain);
        (0, settings_1.registerSettingsHandlers)(electron_1.ipcMain);
        (0, keywords_1.registerKeywordHandlers)(electron_1.ipcMain);
        (0, imports_1.registerImportHandlers)(electron_1.ipcMain);
        (0, analytics_1.registerAnalyticsHandlers)(electron_1.ipcMain);
        (0, admin_1.registerAdminHandlers)(electron_1.ipcMain);
        (0, orders_1.registerOrderHandlers)(electron_1.ipcMain);
        (0, appAccess_1.registerAppAccessHandlers)(electron_1.ipcMain);
        (0, appRequests_1.registerAppRequestHandlers)(electron_1.ipcMain);
        (0, salesTeam_1.registerSalesTeamHandlers)(electron_1.ipcMain);
        (0, onlineStore_1.registerOnlineStoreHandlers)(electron_1.ipcMain);
        (0, appVersions_1.registerAppVersionsHandlers)(electron_1.ipcMain);
        (0, productReviews_1.registerProductReviewHandlers)(electron_1.ipcMain);
        (0, purchases_1.registerPurchaseHandlers)(electron_1.ipcMain);
        (0, investments_1.registerInvestmentHandlers)(electron_1.ipcMain);
        (0, management_1.registerManagementHandlers)(electron_1.ipcMain);
        (0, returns_1.registerReturnHandlers)();
        (0, cashRegister_1.registerCashRegisterHandlers)();
        (0, activation_1.registerActivationHandlers)();
        (0, notifications_1.registerNotificationHandlers)();
        (0, reports_1.registerReportHandlers)();
        (0, communications_1.registerCommunicationHandlers)();
        (0, communications_1.startReminderScheduler)();
        (0, loyalty_1.registerLoyaltyHandlers)();
        (0, coupons_1.registerCouponHandlers)();
        (0, batches_1.registerBatchHandlers)();
        (0, discounts_1.registerDiscountHandlers)();
        (0, branchTransfers_1.registerBranchTransferHandlers)(electron_1.ipcMain);
        (0, backup_1.registerBackupHandlers)();
        (0, monitor_1.registerMonitorHandlers)();
        (0, license_1.registerLicenseHandlers)(electron_1.ipcMain);
        (0, chits_1.registerChitHandlers)(electron_1.ipcMain);
        (0, commissions_1.registerCommissionHandlers)(electron_1.ipcMain);
        (0, editRequests_1.registerEditRequestHandlers)(electron_1.ipcMain);
        (0, backupService_1.startAutoBackup)();
        (0, licenseService_1.startLicenseChecks)();
        electron_1.ipcMain.handle('app:getVersion', () => electron_1.app.getVersion());
        electron_1.ipcMain.handle('update:check', () => isDev || (0, testingMode_1.isTestingMode)() ? null : electron_updater_1.autoUpdater.checkForUpdates());
        electron_1.ipcMain.handle('update:download', () => isDev || (0, testingMode_1.isTestingMode)() ? null : electron_updater_1.autoUpdater.downloadUpdate());
        electron_1.ipcMain.handle('update:install', () => { if (!isDev && !(0, testingMode_1.isTestingMode)())
            electron_updater_1.autoUpdater.quitAndInstall(false, true); });
        createWindow();
        // Auto-updater (production only)
        if (!isDev && !(0, testingMode_1.isTestingMode)()) {
            electron_updater_1.autoUpdater.autoDownload = false;
            electron_updater_1.autoUpdater.autoInstallOnAppQuit = true;
            electron_updater_1.autoUpdater.on('update-available', (info) => {
                mainWindow?.webContents.send('update:available', info);
            });
            electron_updater_1.autoUpdater.on('download-progress', (progress) => {
                mainWindow?.webContents.send('update:progress', progress);
            });
            electron_updater_1.autoUpdater.on('update-downloaded', (info) => {
                mainWindow?.webContents.send('update:downloaded', info);
            });
            electron_updater_1.autoUpdater.on('error', (err) => {
                mainWindow?.webContents.send('update:error', err.message);
            });
            // Check after 8s so the app fully loads first
            setTimeout(() => { electron_updater_1.autoUpdater.checkForUpdates().catch(() => { }); }, 8000);
        }
        // (dev no-op update handlers not needed — the update:* handlers above
        // already return null in dev; registering twice crashes on startup)
        // Start background sync service
        syncService = (0, syncService_1.getSyncService)();
        syncService.start();
        // SmartBuy claim reminder — local-only, independent of cloud sync.
        claimReminderService = (0, claimReminderService_1.getClaimReminderService)();
        claimReminderService.start();
        electron_1.app.on('activate', () => {
            if (electron_1.BrowserWindow.getAllWindows().length === 0)
                createWindow();
        });
    }
    bootstrap().catch((err) => {
        console.error('[FATAL]', err);
        const { dialog } = require('electron');
        try {
            dialog.showErrorBox('Startup Error', String(err?.message || err));
        }
        catch { }
        electron_1.app.quit();
    });
    let hubShutdownFinished = false;
    electron_1.app.on('before-quit', event => {
        if (hubShutdownFinished)
            return;
        event.preventDefault();
        void (0, branchHubRuntime_1.stopTerminalHub)().catch(err => console.error('[Hub] Shutdown failed:', err.message)).finally(() => { hubShutdownFinished = true; electron_1.app.quit(); });
    });
    electron_1.app.on('window-all-closed', () => {
        syncService?.stop();
        claimReminderService?.stop();
        (0, backupService_1.stopAutoBackup)();
        (0, licenseService_1.stopLicenseChecks)();
        if (process.platform !== 'darwin')
            electron_1.app.quit();
    });
}
