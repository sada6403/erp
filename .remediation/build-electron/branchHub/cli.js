"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const server_1 = require("./server");
const postgres_1 = require("./postgres");
async function main() {
    const configPath = process.env.POS_HUB_CONFIG;
    if (!configPath)
        throw new Error('Set POS_HUB_CONFIG to the absolute Hub JSON configuration path');
    const absolute = path_1.default.resolve(configPath);
    const config = JSON.parse(fs_1.default.readFileSync(absolute, 'utf8'));
    const base = path_1.default.dirname(absolute);
    config.database = path_1.default.resolve(base, config.database || 'branch-hub.db');
    config.backupDirectory = path_1.default.resolve(base, config.backupDirectory || 'backups');
    fs_1.default.mkdirSync(path_1.default.dirname(config.database), { recursive: true });
    let postgres;
    config.postgresStatus = () => postgres?.status() || { configured: false };
    const hub = (0, server_1.createBranchHub)(config);
    let postgresTimer;
    if (process.env.POS_BRANCH_POSTGRES_URL) {
        // pg is a standalone Hub dependency; the cashier Electron app never loads it.
        const { Pool } = require('pg');
        const pool = new Pool({ connectionString: process.env.POS_BRANCH_POSTGRES_URL, max: 2,
            connectionTimeoutMillis: 3000, idleTimeoutMillis: 10000, query_timeout: 5000, statement_timeout: 5000,
            application_name: 'pos-branch-hub' });
        pool.on?.('error', () => { console.error('[Hub] PostgreSQL connection interrupted; queued invoices are retained'); });
        postgres = new postgres_1.BranchPostgres(hub.store, pool);
        void postgres.flush();
        postgresTimer = setInterval(() => { void postgres?.flush(); }, 2000);
        postgresTimer.unref();
    }
    const port = await hub.listen();
    console.log(`[Hub] Branch ${config.branchId} listening on ${config.host || '127.0.0.1'}:${port}`);
    void hub.backup().catch(err => console.error('[Hub] Initial backup failed:', err.message));
    let stopping = false;
    const stop = async () => { if (!stopping) {
        stopping = true;
        if (postgresTimer)
            clearInterval(postgresTimer);
        await postgres?.close();
        await hub.close();
    } };
    process.on('SIGINT', () => { void stop(); });
    process.on('SIGTERM', () => { void stop(); });
}
if (require.main === module)
    void main().catch(() => { console.error('[Hub] Startup failed. Verify local configuration and dependencies.'); process.exitCode = 1; });
