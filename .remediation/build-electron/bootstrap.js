"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const testingSandbox_1 = require("./services/testingSandbox");
// Select userData BEFORE main.ts imports stores, databases or background services.
const liveRoot = electron_1.app.getPath('userData');
process.env.POS_LIVE_USER_DATA = liveRoot;
delete process.env.POS_TEST_MODE;
let sandbox;
let launchError;
try {
    sandbox = (0, testingSandbox_1.testingLaunchDirectory)(liveRoot);
}
catch (error) {
    launchError = error;
}
if (launchError) {
    // Never fall back to live data when the testing sandbox is unreadable.
    electron_1.app.whenReady().then(() => {
        electron_1.dialog.showErrorBox('POS Testing Mode', `${launchError.message}

Delete pos-testing-control.json in ${liveRoot} to return to live mode.`);
        electron_1.app.quit();
    });
}
else {
    if (sandbox) {
        electron_1.app.setPath('userData', sandbox);
        process.env.POS_TEST_MODE = '1';
        const blocked = () => { throw new Error('External services are disabled in POS Testing Mode'); };
        for (const name of ['http', 'https']) {
            const transport = require(name);
            transport.request = blocked;
            transport.get = blocked;
        }
        globalThis.fetch = async () => blocked();
    }
    require('./main');
}
