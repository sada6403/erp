"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SQL_COLOMBO_TODAY = exports.COLOMBO_OFFSET_MIN = void 0;
exports.colomboToday = colomboToday;
/** Business dates (YYYY-MM-DD) are Sri Lanka calendar days (Asia/Colombo, UTC+05:30, no DST), not UTC days or PC-local days. */
exports.COLOMBO_OFFSET_MIN = 330;
function colomboToday(now = Date.now()) {
    return new Date(now + exports.COLOMBO_OFFSET_MIN * 60000).toISOString().slice(0, 10);
}
/** SQLite: today's Colombo date. Use instead of date('now') when writing a business date. */
exports.SQL_COLOMBO_TODAY = "date('now','+330 minutes')";
