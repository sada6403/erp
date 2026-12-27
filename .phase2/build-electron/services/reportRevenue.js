"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.unallocatedQuantitySql = exports.lineNetRevenueSql = exports.invoiceNetRevenueSql = exports.eligibleSaleSql = void 0;
// Fixed aliases only: i=invoices, ii=invoice_items. These expressions report
// the original sale period restated for accepted returns, matching net COGS.
const eligible = "i.status='completed' AND COALESCE(i.bill_type,'RETAIL')<>'QUOTATION'";
exports.eligibleSaleSql = eligible;
const refundNet = `(SELECT COALESCE(SUM(ri.quantity*ri.unit_price*
  CASE WHEN original.line_total>0 THEN MAX(0,original.line_total-original.tax_amount)/original.line_total ELSE 0 END),0)
  FROM return_items ri JOIN returns r ON r.id=ri.return_id JOIN invoice_items original ON original.id=ri.invoice_item_id
  WHERE r.status<>'cancelled' AND r.invoice_id=i.id`;
exports.invoiceNetRevenueSql = `(CASE WHEN ${eligible} THEN i.total_amount-i.tax_amount-${refundNet}) ELSE 0 END)`;
const discountFactor = `(CASE WHEN (SELECT SUM(original.line_total) FROM invoice_items original WHERE original.invoice_id=i.id)>0
  THEN MIN(1,MAX(0,i.total_amount-COALESCE(i.delivery_fee,0))/(SELECT SUM(original.line_total) FROM invoice_items original WHERE original.invoice_id=i.id)) ELSE 0 END)`;
exports.lineNetRevenueSql = `(CASE WHEN ${eligible} THEN (ii.line_total-ii.tax_amount)*${discountFactor}-${refundNet} AND ri.invoice_item_id=ii.id) ELSE 0 END)`;
exports.unallocatedQuantitySql = `MAX(0,ii.quantity-(SELECT COALESCE(SUM(ri.quantity),0) FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE ri.invoice_item_id=ii.id AND r.status<>'cancelled'))`;
