"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerLicenseHandlers = registerLicenseHandlers;
const licenseService_1 = require("../services/licenseService");
const ipcHandler_1 = require("./ipcHandler");
function registerLicenseHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'license:status', () => {
        return { success: true, data: (0, licenseService_1.getCachedLicense)() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'license:refresh', async () => {
        const data = await (0, licenseService_1.fetchAndCacheLicense)();
        return { success: true, data };
    });
}
