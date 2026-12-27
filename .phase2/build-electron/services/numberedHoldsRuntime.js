"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.localNumberedHolds = localNumberedHolds;
exports.stopNumberedHolds = stopNumberedHolds;
const fs_1 = __importDefault(require("fs"));
const localHolds_1 = require("../branchHub/localHolds");
const companyWorkspace_1 = require("./companyWorkspace");
const stores = new Map();
function localNumberedHolds(create = false) {
    const filename = (0, companyWorkspace_1.getWorkspaceDataPath)('numbered-held-carts.db');
    if (!stores.has(filename) && (create || fs_1.default.existsSync(filename)))
        stores.set(filename, new localHolds_1.LocalNumberedHolds(filename));
    return stores.get(filename);
}
function stopNumberedHolds() { for (const store of stores.values())
    store.close(); stores.clear(); }
