"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.insertStockMovement = insertStockMovement;
const crypto_1 = __importDefault(require("crypto"));
function insertStockMovement(db, input) {
    const record = {
        id: crypto_1.default.randomUUID(),
        product_id: input.product_id,
        variant_id: input.variant_id || null,
        from_branch_id: input.from_branch_id || null,
        to_branch_id: input.to_branch_id || null,
        quantity: Math.max(0, Math.round((Number(input.quantity) || 0) * 1000000) / 1000000),
        movement_type: input.movement_type,
        reference_order_id: input.reference_order_id || null,
        reference_transfer_id: input.reference_transfer_id || null,
        reference_branch_transfer_id: input.reference_branch_transfer_id || null,
        notes: input.notes || null,
        created_by: input.created_by || null,
        status: input.status || 'POSTED',
    };
    if (record.quantity <= 0) {
        throw new Error('Stock movement quantity must be greater than zero');
    }
    db.prepare(`
    INSERT INTO stock_movements (
      id, product_id, variant_id, from_branch_id, to_branch_id, quantity, movement_type,
      reference_order_id, reference_transfer_id, reference_branch_transfer_id, notes, created_by, status
    )
    VALUES (
      @id, @product_id, @variant_id, @from_branch_id, @to_branch_id, @quantity, @movement_type,
      @reference_order_id, @reference_transfer_id, @reference_branch_transfer_id, @notes, @created_by, @status
    )
  `).run(record);
    return record;
}
