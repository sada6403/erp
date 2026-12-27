"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.catalogueSellingLayers = catalogueSellingLayers;
/** Read-only, operation-scoped projection. No retained stock/price cache. */
function catalogueSellingLayers(db, products, branchId) {
    const result = new Map();
    for (let start = 0; start < products.length; start += 400) {
        const page = products.slice(start, start + 400);
        const ids = page.map(product => String(product.id));
        const placeholders = ids.map(() => '?').join(',');
        const batches = db.prepare(`WITH layers AS (
      SELECT b.*,MAX(expiry_date IS NOT NULL) OVER(PARTITION BY product_id) has_expiry,
        CASE WHEN expiry_date IS NULL OR date(expiry_date)>=date('now','+5 hours','+30 minutes') THEN 1 ELSE 0 END saleable
      FROM product_batches b WHERE branch_id=? AND product_id IN (${placeholders}) AND quantity>0)
      SELECT * FROM layers ORDER BY product_id,
        CASE WHEN has_expiry=1 THEN CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ELSE CASE WHEN historical_cost_known=0 THEN 0 ELSE 1 END END,
        CASE WHEN has_expiry=1 THEN date(expiry_date) END,
        COALESCE(date(purchase_date),date(created_at)),created_at,id`).all(branchId, ...ids);
        const stockRows = db.prepare(`SELECT product_id,SUM(MAX(0,quantity-COALESCE(damaged_qty,0))) quantity FROM stocks
      WHERE branch_id=? AND warehouse_id IS NULL AND product_id IN (${placeholders}) GROUP BY product_id`).all(branchId, ...ids);
        const stocks = new Map(stockRows.map(row => [row.product_id, Number(row.quantity)]));
        const grouped = new Map();
        for (const batch of batches) {
            const group = grouped.get(batch.product_id) || [];
            group.push(batch);
            grouped.set(batch.product_id, group);
        }
        for (const product of page) {
            const all = grouped.get(product.id) || [];
            const quantity = all.reduce((sum, row) => sum + Number(row.quantity), 0);
            const gap = Math.max(0, Math.round(((stocks.get(product.id) || 0) - quantity) * 1e6) / 1e6);
            let common;
            if (product.inventory_pricing_mode === 'weighted') {
                if (gap > 0 || all.some(row => !row.historical_cost_known))
                    throw new Error('Weighted-average selling requires known historical costs');
                const value = all.reduce((sum, row) => sum + Number(row.quantity) * Number(row.cost_price), 0);
                common = Math.round((quantity ? value / quantity : 0) * (1 + Number(product.pricing_markup_pct || 0) / 100) * 100) / 100;
            }
            else if (product.inventory_pricing_mode === 'latest' || Number(product.sale_as_latest_price) === 1)
                common = Number(product.selling_price || 0);
            const layers = all.filter(row => row.saleable);
            if (gap > 0) {
                const opening = { quantity: gap, mrp: null, selling_price: null };
                if (all.some(row => row.has_expiry))
                    layers.push(opening);
                else
                    layers.unshift(opening);
            }
            result.set(String(product.id), layers.map(layer => {
                const ceiling = layer.mrp == null ? null : Number(layer.mrp) / (1 + Number(product.tax_rate || 0) / 100);
                return { quantity: layer.quantity, mrp: layer.mrp ?? null, price_ceiling: ceiling,
                    selling_price: ceiling == null ? (common ?? layer.selling_price) : Math.min(common ?? layer.selling_price ?? Number(product.selling_price || 0), Math.floor(ceiling * 100) / 100) };
            }));
        }
    }
    return result;
}
