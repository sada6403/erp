"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CloudApi = exports.DeviceRevokedError = exports.CloudRateLimitError = void 0;
const cloudEndpoint_1 = require("../lib/cloudEndpoint");
const testingMode_1 = require("./testingMode");
const fs_1 = __importDefault(require("fs"));
const electron_1 = require("electron");
class CloudRateLimitError extends Error {
    constructor(message, retryAfterSeconds = 60) {
        super(message);
        this.retryAfterSeconds = retryAfterSeconds;
        this.name = 'CloudRateLimitError';
    }
}
exports.CloudRateLimitError = CloudRateLimitError;
// Thrown when the backend reports this specific device as deactivated
// (DEVICE_REVOKED) — distinct from CloudRateLimitError so callers (mainly
// SyncService) can react by locking the device instead of just retrying.
class DeviceRevokedError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
        this.name = 'DeviceRevokedError';
    }
}
exports.DeviceRevokedError = DeviceRevokedError;
class CloudApi {
    requestPasswordReset(email) { return this.request('/api/auth/password-reset/request', { method: 'POST', body: JSON.stringify({ email }) }); }
    constructor(config) {
        this.baseUrl = (0, cloudEndpoint_1.canonicalCloudBaseUrl)(config.baseUrl);
        this.apiKey = config.apiKey;
        this.deviceId = config.deviceId ?? null;
    }
    async health() {
        return this.request('/api/health');
    }
    async push(input) {
        await this.request('/api/sync/push', {
            method: 'POST',
            body: JSON.stringify(input),
        });
    }
    async pages(endpoint, since, table) {
        const all = [];
        let cursor = { since };
        for (let page = 0; page < CloudApi.CHANGES_MAX_PAGES; page++) {
            const query = new URLSearchParams({ ...cursor, ...(table ? { table } : {}) });
            const result = await this.request(`${endpoint}?${query.toString()}`);
            all.push(...result.data);
            if (result.nextCursor === null || result.data.length < CloudApi.CHANGES_PAGE_SIZE)
                return all;
            if (!result.nextCursor)
                throw new Error('Cloud pagination upgrade required; refusing to skip equal-timestamp records');
            if (JSON.stringify(cursor) === JSON.stringify(result.nextCursor))
                throw new Error('Cloud pagination cursor did not advance');
            cursor = result.nextCursor;
            await new Promise(resolve => setTimeout(resolve, 300));
        }
        throw new Error('Cloud pagination safety limit reached; checkpoint was not advanced');
    }
    async changes(table, since) {
        return this.pages('/api/sync/changes', since, table);
    }
    async batchChanges(requests) {
        const result = await this.request('/api/sync/changes/batch', {
            method: 'POST',
            body: JSON.stringify({ requests }),
            signal: AbortSignal.timeout(30000),
        });
        return result.tables;
    }
    async deletions(since) {
        return this.pages('/api/sync/deletions', since);
    }
    async related(table, foreignKey, ids) {
        const result = await this.request('/api/sync/related', {
            method: 'POST',
            body: JSON.stringify({ table, foreignKey, ids }),
        });
        return result.data;
    }
    // Verifies a Clear-All-Data password server-side (Issue 29) — the hash
    // itself never reaches this device. Always resolves (never throws for a
    // normal wrong-password/lockout response, since the backend returns 200
    // with {success:false, error} for those cases); a thrown error here means
    // the device itself couldn't reach/authenticate to the backend at all.
    async verifyClearDataPassword(password) {
        return this.request('/api/company/clear-data-password/verify', {
            method: 'POST',
            body: JSON.stringify({ password }),
        });
    }
    async clearAllData(password, clearedBy) {
        return this.request('/api/company/clear-data', {
            method: 'POST',
            body: JSON.stringify({ password, cleared_by: clearedBy }),
            signal: AbortSignal.timeout(60000),
        });
    }
    // Redeems a single-use emergency support-access token (Issue 33). Requires
    // connectivity by design — there is no offline bypass. Returns the target
    // Company Admin user's identity only, never a password.
    async redeemSupportToken(token, deviceId) {
        return this.request('/api/companies/support-token/redeem', {
            method: 'POST',
            body: JSON.stringify({ token, device_id: deviceId }),
        });
    }
    async endSupportSession(sessionId) {
        return this.request('/api/companies/support-token/end', {
            method: 'POST',
            body: JSON.stringify({ session_id: sessionId }),
        });
    }
    async getSupportSessionStatus(sessionId) {
        const query = new URLSearchParams({ session_id: sessionId });
        return this.request(`/api/companies/support-token/status?${query.toString()}`);
    }
    async requestProductKeyAccess(deviceName) {
        return this.request('/api/company/product-key-access/request', {
            method: 'POST',
            body: JSON.stringify({ device_name: deviceName }),
        });
    }
    async getProductKeyAccessStatus(requestId, requestSecret) {
        const query = new URLSearchParams({ request_id: requestId, request_secret: requestSecret });
        return this.request(`/api/company/product-key-access/status?${query.toString()}`);
    }
    async verifyProductKeyAccess(requestId, requestSecret, code) {
        return this.request('/api/company/product-key-access/verify', {
            method: 'POST',
            body: JSON.stringify({ request_id: requestId, request_secret: requestSecret, code }),
        });
    }
    // Issue 37 (36c) — cheap "did products/stocks/categories change" check,
    // polled far more often than the full pull cycle so a branch notices an
    // admin edit within a few seconds instead of waiting for the next
    // 59-table sweep.
    async getSyncWatermark() {
        return this.request('/api/sync/watermark');
    }
    async getBranding() {
        return this.request('/api/company/branding');
    }
    async putBranding(branding) {
        return this.request('/api/company/branding', {
            method: 'PUT',
            body: JSON.stringify(branding),
        });
    }
    async uploadImage(filePath, fileName, contentType) {
        const body = fs_1.default.readFileSync(filePath);
        const result = await this.request(`/api/upload?filename=${encodeURIComponent(fileName)}`, {
            method: 'POST',
            headers: { 'content-type': contentType },
            body,
        });
        return result.url;
    }
    // Mobile app access (admin endpoints; x-api-key = POS sync key, called from the main process only).
    async appAccessList() {
        return this.request('/api/app/v1/admin/app-access');
    }
    async appAccessInvite(input) {
        return this.request('/api/app/v1/admin/app-access/invite', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(60000) });
    }
    async appAccessSetStatus(userId, status) {
        return this.request('/api/app/v1/admin/app-access/status', { method: 'POST', body: JSON.stringify({ user_id: userId, status }) });
    }
    // Banner impressions / taps (admin endpoint, x-api-key)
    async bannerStats(from, to) {
        const q = new URLSearchParams();
        if (from)
            q.set('from', from);
        if (to)
            q.set('to', to);
        return this.request(`/api/app/v1/admin/banner-stats${q.toString() ? `?${q}` : ''}`);
    }
    // App Versions (in-app update policy per platform/channel; admin endpoints, x-api-key)
    async appVersionsList() {
        return this.request('/api/app/v1/admin/app-versions');
    }
    async appVersionSave(input) {
        return this.request('/api/app/v1/admin/app-versions', { method: 'PUT', body: JSON.stringify(input) });
    }
    async appVersionHashApk(input) {
        return this.request('/api/app/v1/admin/app-versions/hash-apk', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(125000) });
    }
    // Smart Buy join requests + bank slips (admin endpoints; private images come back as bytes).
    async joinRequestsList(status) {
        return this.request(`/api/app/v1/admin/join-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`);
    }
    async joinRequestDecide(id, input) {
        return this.request(`/api/app/v1/admin/join-requests/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30000) });
    }
    async joinRequestPhoto(id, side) {
        return this.requestBinary(`/api/app/v1/admin/join-requests/${encodeURIComponent(id)}/photo?side=${side}`);
    }
    async paymentSlipsList(status) {
        return this.request(`/api/app/v1/admin/payment-slips${status ? `?status=${encodeURIComponent(status)}` : ''}`);
    }
    async paymentSlipDecide(id, input) {
        return this.request(`/api/app/v1/admin/payment-slips/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30000) });
    }
    async paymentSlipImage(id) {
        return this.requestBinary(`/api/app/v1/admin/payment-slips/${encodeURIComponent(id)}/image`);
    }
    // Sales force v1.0 (hierarchy, targets, performance). Cloud-only tables, managed through the admin endpoints.
    async staffAssignments() {
        return this.request('/api/app/v1/admin/staff/assignments');
    }
    async staffAssign(input) {
        return this.request('/api/app/v1/admin/staff/assignments', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30000) });
    }
    async staffUnassign(staffId) {
        return this.request(`/api/app/v1/admin/staff/assignments?staff_id=${encodeURIComponent(staffId)}`, { method: 'DELETE', signal: AbortSignal.timeout(30000) });
    }
    async staffOverview(period) {
        return this.request(`/api/app/v1/admin/staff/overview${period ? `?period=${encodeURIComponent(period)}` : ''}`, { signal: AbortSignal.timeout(60000) });
    }
    async staffTargets(staffId) {
        return this.request(`/api/app/v1/admin/staff/targets?staff_id=${encodeURIComponent(staffId)}`);
    }
    async staffTargetSet(input) {
        return this.request('/api/app/v1/admin/staff/targets', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30000) });
    }
    async requestBinary(path) {
        (0, testingMode_1.requireLiveNetwork)();
        const fetchFn = (typeof electron_1.net !== 'undefined' && typeof electron_1.net.fetch === 'function') ? electron_1.net.fetch : fetch;
        const response = await fetchFn(`${this.baseUrl}${path}`, {
            signal: AbortSignal.timeout(30000),
            headers: { 'x-api-key': this.apiKey, ...(this.deviceId ? { 'x-device-id': this.deviceId } : {}) },
        });
        if (!response.ok)
            throw new Error(`Image request failed with HTTP ${response.status}`);
        return { contentType: response.headers.get('content-type') || 'image/webp', bytes: Buffer.from(await response.arrayBuffer()) };
    }
    async request(path, init = {}) {
        (0, testingMode_1.requireLiveNetwork)();
        const fetchFn = (typeof electron_1.net !== 'undefined' && typeof electron_1.net.fetch === 'function') ? electron_1.net.fetch : fetch;
        const response = await fetchFn(`${this.baseUrl}${path}`, {
            ...init,
            signal: init.signal || AbortSignal.timeout(15000),
            headers: {
                'x-api-key': this.apiKey,
                ...(this.deviceId ? { 'x-device-id': this.deviceId } : {}),
                ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
                ...init.headers,
            },
        });
        const text = await response.text();
        let payload = null;
        if (text) {
            try {
                payload = JSON.parse(text);
            }
            catch {
                payload = { error: text };
            }
        }
        if (!response.ok) {
            const errField = payload && typeof payload === 'object' ? payload.error : undefined;
            const message = errField && typeof errField === 'object' && typeof errField.message === 'string'
                ? errField.message
                : payload && typeof payload === 'object' && 'error' in payload
                    ? String(payload.error)
                    : `Cloud API request failed with HTTP ${response.status}`;
            if (response.status === 429) {
                const headerRetry = Number(response.headers.get('Retry-After') || 0);
                const bodyRetry = payload && typeof payload === 'object' && 'retryAfter' in payload
                    ? Number(payload.retryAfter)
                    : 0;
                throw new CloudRateLimitError(message, Math.max(15, headerRetry || bodyRetry || 60));
            }
            const code = payload && typeof payload === 'object' && 'code' in payload
                ? String(payload.code)
                : '';
            if (code === 'DEVICE_REVOKED' || code === 'DEVICE_SUSPENDED') {
                throw new DeviceRevokedError(message, code);
            }
            throw new Error(message);
        }
        return payload;
    }
}
exports.CloudApi = CloudApi;
// The server caps each response at PAGE_SIZE rows (see backend/app/api/sync/changes/route.ts)
// with no cursor of its own. A single one-shot call would silently truncate any table with
// more changed rows than that since the last pull — most likely on a fresh install's first
// sync, or a device that's been offline a long time. Page through by re-querying with the
// last row's own `updated_at` as the next `since`, until a page comes back under the cap.
CloudApi.CHANGES_PAGE_SIZE = 5000;
CloudApi.CHANGES_MAX_PAGES = 200;
