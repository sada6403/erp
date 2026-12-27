"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateSecret = generateSecret;
exports.generateTOTP = generateTOTP;
exports.verifyTOTP = verifyTOTP;
exports.getOtpAuthUri = getOtpAuthUri;
exports.generateQrDataUrl = generateQrDataUrl;
const crypto_1 = __importDefault(require("crypto"));
const qrcode_1 = __importDefault(require("qrcode"));
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function generateSecret(length = 20) {
    const bytes = crypto_1.default.randomBytes(Math.ceil(length * 5 / 8));
    let result = '';
    let bits = 0;
    let value = 0;
    for (let i = 0; i < bytes.length && result.length < length; i++) {
        value = (value << 8) | bytes[i];
        bits += 8;
        while (bits >= 5 && result.length < length) {
            bits -= 5;
            result += B32[(value >>> bits) & 31];
        }
    }
    return result;
}
function base32Decode(str) {
    const clean = str.toUpperCase().replace(/=+$/, '').replace(/[^A-Z2-7]/g, '');
    const bytes = [];
    let bits = 0;
    let value = 0;
    for (const char of clean) {
        const idx = B32.indexOf(char);
        if (idx === -1)
            continue;
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((value >>> bits) & 0xff);
        }
    }
    return Buffer.from(bytes);
}
function generateTOTP(secret, time = Date.now()) {
    const counter = Math.floor(time / 1000 / 30);
    const buf = Buffer.alloc(8);
    const hi = Math.floor(counter / 0x100000000);
    const lo = counter >>> 0;
    buf.writeUInt32BE(hi, 0);
    buf.writeUInt32BE(lo, 4);
    const key = base32Decode(secret);
    const hmac = crypto_1.default.createHmac('sha1', key).update(buf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const code = (((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff)) % 1000000;
    return code.toString().padStart(6, '0');
}
function verifyTOTP(secret, token, windowSteps = 1) {
    const now = Date.now();
    for (let i = -windowSteps; i <= windowSteps; i++) {
        if (generateTOTP(secret, now + i * 30000) === token)
            return true;
    }
    return false;
}
function getOtpAuthUri(secret, email, issuer = 'Enterprise POS ERP') {
    return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
async function generateQrDataUrl(secret, email, issuer) {
    const uri = getOtpAuthUri(secret, email, issuer);
    return qrcode_1.default.toDataURL(uri, { errorCorrectionLevel: 'H', margin: 2, scale: 6 });
}
