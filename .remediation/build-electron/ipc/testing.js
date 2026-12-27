"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerTestingHandlers = registerTestingHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const companyWorkspace_1 = require("../services/companyWorkspace");
const testingMode_1 = require("../services/testingMode");
const testingSandbox_1 = require("../services/testingSandbox");
const ipcHandler_1 = require("./ipcHandler");
function registerTestingHandlers(ipcMain) {
    let busy = false;
    const store = (0, companyWorkspace_1.createCompanyStore)();
    const caller = () => store.get('auth_user');
    const admin = () => Boolean(caller()?.role?.permissions?.all || caller()?.permissions?.all);
    const root = () => process.env.POS_LIVE_USER_DATA || electron_1.app.getPath('userData');
    (0, ipcHandler_1.safeHandle)(ipcMain, 'testing:status', () => ({ success: true, data: { enabled: (0, testingMode_1.isTestingMode)(), can_configure: admin(), can_clear: (0, testingMode_1.isTestingMode)() && Boolean(caller()?.id) } }));
    (0, ipcHandler_1.safeHandle)(ipcMain, 'testing:change', async (_e, action) => {
        if (!caller()?.id)
            throw new Error('Sign in first');
        if (busy)
            throw new Error('Testing mode change is already in progress');
        if (action !== 'reset' && !admin())
            throw new Error('Only Admin can enable or disable Testing Mode');
        if (action === 'reset' && !(0, testingMode_1.isTestingMode)())
            throw new Error('Test history can only be cleared in Testing Mode');
        busy = true;
        try {
            if (action === 'enable') {
                if ((0, testingMode_1.isTestingMode)())
                    throw new Error('Testing Mode is already enabled');
                await (0, testingSandbox_1.prepareTestSession)(root(), (0, database_1.getDb)(), (0, companyWorkspace_1.getActiveWorkspaceId)(), store.store);
            }
            else if (action === 'reset')
                (0, testingSandbox_1.resetTestSession)(root());
            else if (action === 'clear_existing') {
                if (!(0, testingMode_1.isTestingMode)())
                    throw new Error('Enable Testing Mode first');
                (0, testingSandbox_1.clearExistingTestSales)(root());
            }
            else if (action === 'disable')
                (0, testingSandbox_1.disableTestSession)(root());
            else
                throw new Error('Unknown testing action');
            return { success: true, data: { restart_required: true } };
        }
        finally {
            busy = false;
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'testing:restart', () => {
        if (!caller()?.id)
            throw new Error('Sign in first');
        electron_1.app.relaunch();
        electron_1.app.quit();
        return { success: true };
    });
}
