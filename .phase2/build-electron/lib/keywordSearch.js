"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.KeywordSearchIndex = void 0;
const keywordNormalize_1 = require("./keywordNormalize");
const codesOf = (product) => [product.sku, product.barcode, ...String(product.extra_barcodes || '').split('|')].filter(Boolean).map(code => (0, keywordNormalize_1.normalizeKeyword)(String(code)));
const priority = { user: 4, terminal: 3, branch: 2, global: 1 };
const grams = (value) => new Set(Array.from({ length: Math.max(0, value.length - 2) }, (_, i) => value.slice(i, i + 3)));
/** Immutable, authorized local snapshot. Matches contain metadata, never a
 * translated product name. Numeric queries never enter partial/fuzzy search. */
class KeywordSearchIndex {
    constructor(products, keywords, context) {
        this.records = [];
        this.exact = new Map();
        this.prefixes = new Map();
        this.trigrams = new Map();
        this.masters = products.filter(product => product.is_active !== false && product.is_active !== 0);
        const productIds = new Set(this.masters.map(product => product.id));
        const add = (map, key, index) => { let set = map.get(key); if (!set) {
            set = new Set();
            map.set(key, set);
        } set.add(index); };
        for (const keyword of keywords) {
            const visible = keyword.scope_type === 'global' || keyword.scope_type === 'branch' && keyword.branch_id === context.branchId || keyword.scope_type === 'terminal' && keyword.terminal_id === context.terminalId || keyword.scope_type === 'user' && keyword.user_id === context.userId;
            if (!visible || !keyword.is_active || keyword.review_status !== 'approved' || !productIds.has(keyword.product_id))
                continue;
            const normalized = (0, keywordNormalize_1.normalizeKeyword)(keyword.keyword_normalized), keys = [...new Set([normalized, (0, keywordNormalize_1.foldTanglish)(normalized)])];
            const index = this.records.length;
            this.records.push({ keyword, keys });
            for (const key of keys) {
                add(this.exact, key, index);
                for (const word of new Set([key, ...key.split(' ')]))
                    for (let n = 1; n <= Math.min(word.length, 32); n++)
                        add(this.prefixes, word.slice(0, n), index);
                for (const gram of grams(key))
                    add(this.trigrams, gram, index);
            }
        }
    }
    search(query, limit = 30, masterFallback = []) {
        const q = (0, keywordNormalize_1.normalizeKeyword)(query);
        if (!q || limit <= 0)
            return [];
        const numeric = /^\d+$/.test(q), queries = [...new Set([q, (0, keywordNormalize_1.foldTanglish)(q)])];
        const candidates = new Map();
        for (const key of queries) {
            for (const index of this.exact.get(key) || [])
                candidates.set(index, 4);
            if (numeric)
                continue;
            for (const index of this.prefixes.get(key) || [])
                candidates.set(index, Math.max(candidates.get(index) || 0, 3));
            const queryGrams = grams(key);
            if (key.length >= 3) {
                const postings = [...queryGrams].map(gram => this.trigrams.get(gram) || new Set()).sort((a, b) => a.size - b.size);
                for (const index of postings[0] || []) {
                    if (this.records[index].keys.some(value => value.includes(key)))
                        candidates.set(index, Math.max(candidates.get(index) || 0, 2));
                }
                if (!candidates.size && key.length >= 4) {
                    const overlap = new Map();
                    for (const gram of queryGrams)
                        for (const index of this.trigrams.get(gram) || [])
                            overlap.set(index, (overlap.get(index) || 0) + 1);
                    for (const [index, count] of overlap)
                        if (count / queryGrams.size >= 0.5)
                            candidates.set(index, 1);
                }
            }
            else {
                this.records.forEach((record, index) => { if (record.keys.some(value => value.includes(key)))
                    candidates.set(index, Math.max(candidates.get(index) || 0, 2)); });
            }
        }
        const best = new Map();
        const offer = (match, rank) => { if (!best.has(match.productId) || best.get(match.productId).rank < rank)
            best.set(match.productId, { match, rank }); };
        for (const [index, strength] of candidates) {
            const keyword = this.records[index].keyword;
            if (numeric && keyword.keyword_type !== 'code')
                continue;
            offer({ productId: keyword.product_id, matchedBy: keyword.keyword, scope: keyword.scope_type, strength }, strength * 100 + (priority[keyword.scope_type] || 0) * 10);
        }
        // Digits are a barcode/SKU. From 4 digits, match any part of a code (also additional barcodes) so a partly typed barcode still lists the product.
        // Short numbers (quick codes such as 1 or 12) stay exact.
        const fallback = numeric ? best.size ? [] : this.masters.filter(product => codesOf(product).some(code => q.length >= 4 ? code.includes(q) : code === q)) : masterFallback;
        for (const product of fallback) {
            const texts = [(0, keywordNormalize_1.normalizeKeyword)(product.name), ...codesOf(product)];
            const strength = texts.includes(q) ? 4 : texts.some(value => value.split(' ').some(word => word.startsWith(q))) ? 3 : texts.some(value => value.includes(q)) ? 2 : 1;
            offer({ productId: product.id, strength }, strength * 100);
        }
        return [...best.values()].sort((a, b) => b.rank - a.rank || a.match.productId.localeCompare(b.match.productId)).slice(0, limit).map(row => row.match);
    }
}
exports.KeywordSearchIndex = KeywordSearchIndex;
