"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.usesSupermarketStock = usesSupermarketStock;
/** Stock/profit opt-in is independent of the company industry and other modules. */
function usesSupermarketStock(settings) {
    return String(settings?.business_type || '').trim().toLowerCase() === 'supermarket'
        || settings?.supermarket_stock_enabled === true
        || settings?.supermarket_stock_enabled === 1;
}
