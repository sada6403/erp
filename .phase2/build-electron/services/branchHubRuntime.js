"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTerminalHub = getTerminalHub;
exports.stopTerminalHub = stopTerminalHub;
const fs_1 = __importDefault(require("fs"));
const testingMode_1 = require("./testingMode");
const electron_1 = require("electron");
const client_1 = require("../branchHub/client");
const companyWorkspace_1 = require("./companyWorkspace");
const numberedHoldsRuntime_1 = require("./numberedHoldsRuntime");
const database_1 = require("../database");
const billing_1 = require("../branchHub/billing");
let client;
let activeConfigPath = '';
/** Operator provisioned per-workspace file. Credentials never enter renderer,
 * cloud settings synchronization, logs or status responses. Restart to reconfigure. */
function getTerminalHub() {
    if ((0, testingMode_1.isTestingMode)())
        return undefined;
    const configPath = (0, companyWorkspace_1.getWorkspaceDataPath)('branch-hub-terminal.json');
    if (!fs_1.default.existsSync(configPath))
        return undefined;
    const user = (0, companyWorkspace_1.createCompanyStore)().get('auth_user');
    if (!user?.branch_id)
        return undefined;
    if (client && activeConfigPath !== configPath)
        throw new Error('Restart the application after changing company workspace');
    if (!client) {
        const config = JSON.parse(fs_1.default.readFileSync(configPath, 'utf8'));
        if (config.branchId !== user.branch_id)
            throw new Error('Hub configuration does not match the signed-in branch');
        (0, billing_1.initializeBillingOutbox)((0, database_1.getDb)(), config.branchId, config.terminalId);
        client = new client_1.TerminalHubClient(config, (0, companyWorkspace_1.getWorkspaceDataPath)('branch-terminal.db'), () => {
            for (const window of electron_1.BrowserWindow.getAllWindows())
                if (!window.isDestroyed())
                    window.webContents.send('branchHub:changed');
        });
        activeConfigPath = configPath;
        const billingClient = client;
        client.setBillingSync(() => (0, billing_1.flushBillingSnapshots)((0, database_1.getDb)(), event => billingClient.sendBillingSnapshot(event)));
        client.start();
    }
    if (client.config.branchId !== user.branch_id)
        throw new Error('Hub client belongs to a different branch; restart and reconfigure');
    return client;
}
async function stopTerminalHub() { if (client) {
    await client.close();
    client = undefined;
    activeConfigPath = '';
} (0, numberedHoldsRuntime_1.stopNumberedHolds)(); }
