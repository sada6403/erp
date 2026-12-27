"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeKeyword = normalizeKeyword;
exports.foldTanglish = foldTanglish;
function normalizeKeyword(value) {
    return value.normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g, '').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function foldTanglish(value) { return normalizeKeyword(value).replace(/aa+/g, 'a').replace(/ee+/g, 'i'); }
