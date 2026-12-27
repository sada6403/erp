"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isTestingMode = isTestingMode;
exports.requireLiveNetwork = requireLiveNetwork;
function isTestingMode() { return process.env.POS_TEST_MODE === '1'; }
function requireLiveNetwork() {
    if (isTestingMode())
        throw new Error('External services are disabled in POS Testing Mode');
}
