"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.safeHandle = safeHandle;
exports.safeHandleModule = safeHandleModule;
const licenseService_1 = require("../services/licenseService");
/**
 * Wraps ipcMain.handle with a standard try/catch so every handler in
 * electron/ipc/*.ts returns { success: false, error } on an unexpected
 * throw instead of crashing the IPC round-trip. Handlers that already
 * return their own { success, error } shape on validation failures are
 * unaffected — this only catches what would otherwise be an unhandled
 * exception. Signature intentionally mirrors ipcMain.handle's own
 * (event, ...args: any[]) shape so any existing handler function can be
 * passed through unchanged.
 */
function safeHandle(ipcMain, channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
        try {
            return await fn(event, ...args);
        }
        catch (err) {
            return { success: false, error: err?.message ?? String(err) };
        }
    });
}
/**
 * Same as safeHandle, but rejects with a plan-restriction error before ever
 * calling fn when the company's cached license doesn't include moduleKey.
 * Fails open (allows the call) if no license has been cached yet — see
 * hasModule() in services/licenseService.ts for why.
 */
function safeHandleModule(ipcMain, channel, moduleKey, fn) {
    safeHandle(ipcMain, channel, async (event, ...args) => {
        if (!(0, licenseService_1.hasModule)(moduleKey)) {
            return { success: false, error: 'Feature not available on your current plan' };
        }
        return fn(event, ...args);
    });
}
