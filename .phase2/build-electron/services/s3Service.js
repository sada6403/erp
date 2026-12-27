"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.uploadFile = uploadFile;
exports.deleteFile = deleteFile;
exports.testConnection = testConnection;
exports.getPublicUrl = getPublicUrl;
exports.getS3KeyFromPath = getS3KeyFromPath;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const electron_1 = require("electron");
function sha256Hex(data) {
    return crypto_1.default.createHash('sha256').update(data).digest('hex');
}
function hmacSha256(key, data) {
    return crypto_1.default.createHmac('sha256', key).update(data, 'utf8').digest();
}
function getSigningKey(secretKey, dateStamp, region, service) {
    const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, service);
    return hmacSha256(kService, 'aws4_request');
}
function getEndpointUrl(config) {
    if (config.endpoint) {
        const ep = config.endpoint.replace(/\/$/, '');
        return `${ep}/${config.bucket}`;
    }
    return `https://${config.bucket}.s3.${config.region}.amazonaws.com`;
}
function buildSignedHeaders(method, objectKey, payloadHash, config, extraHeaders) {
    const now = new Date();
    const datetime = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const dateStamp = datetime.slice(0, 8);
    const host = config.endpoint
        ? new URL(getEndpointUrl(config)).host
        : `${config.bucket}.s3.${config.region}.amazonaws.com`;
    const allHeaders = {
        'host': host,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': datetime,
        ...extraHeaders,
    };
    const sortedKeys = Object.keys(allHeaders).sort();
    const canonicalHeaders = sortedKeys.map(k => `${k}:${allHeaders[k]}`).join('\n') + '\n';
    const signedHeaders = sortedKeys.join(';');
    const canonicalURI = '/' + objectKey.replace(/^\//, '');
    const canonicalRequest = [
        method,
        canonicalURI,
        '', // no query params for PUT/DELETE
        canonicalHeaders,
        signedHeaders,
        payloadHash,
    ].join('\n');
    const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        datetime,
        credentialScope,
        sha256Hex(canonicalRequest),
    ].join('\n');
    const signingKey = getSigningKey(config.secretKey, dateStamp, config.region, 's3');
    const signature = hmacSha256(signingKey, stringToSign).toString('hex');
    const authHeader = `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
        headers: { ...allHeaders, 'Authorization': authHeader },
        datetime,
    };
}
function netRequest(method, url, headers, body) {
    return new Promise((resolve, reject) => {
        const req = electron_1.net.request({ method, url, redirect: 'follow' });
        for (const [k, v] of Object.entries(headers)) {
            if (k.toLowerCase() !== 'host')
                req.setHeader(k, v);
        }
        let resBody = '';
        req.on('response', (res) => {
            res.on('data', (d) => resBody += d.toString());
            res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: resBody }));
        });
        req.on('error', reject);
        if (body)
            req.write(body);
        req.end();
    });
}
async function uploadFile(localPath, key, config, mimeType = 'application/octet-stream') {
    try {
        const body = fs_1.default.readFileSync(localPath);
        const payloadHash = sha256Hex(body);
        const { headers } = buildSignedHeaders('PUT', key, payloadHash, config, {
            'content-type': mimeType,
            'content-length': String(body.length),
        });
        const baseUrl = getEndpointUrl(config);
        const url = `${baseUrl}/${key.replace(/^\//, '')}`;
        const res = await netRequest('PUT', url, headers, body);
        if (res.statusCode >= 200 && res.statusCode < 300) {
            const publicUrl = config.cdnUrl
                ? `${config.cdnUrl.replace(/\/$/, '')}/${key}`
                : url;
            return { success: true, url: publicUrl };
        }
        return { success: false, error: `S3 error ${res.statusCode}: ${res.body}` };
    }
    catch (err) {
        return { success: false, error: String(err) };
    }
}
async function deleteFile(key, config) {
    try {
        const payloadHash = sha256Hex('');
        const { headers } = buildSignedHeaders('DELETE', key, payloadHash, config);
        const baseUrl = getEndpointUrl(config);
        const url = `${baseUrl}/${key.replace(/^\//, '')}`;
        const res = await netRequest('DELETE', url, headers);
        if (res.statusCode >= 200 && res.statusCode < 300)
            return { success: true };
        return { success: false, error: `S3 error ${res.statusCode}: ${res.body}` };
    }
    catch (err) {
        return { success: false, error: String(err) };
    }
}
async function testConnection(config) {
    // HEAD request to test bucket access
    try {
        const payloadHash = sha256Hex('');
        const testKey = '.pos-erp-connection-test';
        const { headers } = buildSignedHeaders('HEAD', testKey, payloadHash, config);
        const baseUrl = getEndpointUrl(config);
        const url = `${baseUrl}/${testKey}`;
        const res = await netRequest('HEAD', url, headers);
        // 200 or 404 means we can reach the bucket
        if (res.statusCode === 200 || res.statusCode === 404)
            return { success: true };
        if (res.statusCode === 403)
            return { success: false, error: 'Access denied — check your access key and bucket permissions' };
        return { success: false, error: `S3 error ${res.statusCode}: ${res.body}` };
    }
    catch (err) {
        return { success: false, error: String(err) };
    }
}
function getPublicUrl(key, config) {
    if (config.cdnUrl)
        return `${config.cdnUrl.replace(/\/$/, '')}/${key}`;
    return `${getEndpointUrl(config)}/${key.replace(/^\//, '')}`;
}
function getS3KeyFromPath(filePath) {
    return `pos-uploads/${path_1.default.basename(filePath)}`;
}
