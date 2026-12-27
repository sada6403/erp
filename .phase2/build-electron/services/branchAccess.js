"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_MAIN_BRANCH_ID = void 0;
exports.permissionsFor = permissionsFor;
exports.isCompanyAdmin = isCompanyAdmin;
exports.resolveMainBranchId = resolveMainBranchId;
exports.isMainBranchUser = isMainBranchUser;
exports.canManageAllBranchStock = canManageAllBranchStock;
exports.canManageProcurement = canManageProcurement;
exports.DEFAULT_MAIN_BRANCH_ID = 'b1111111-1111-4111-8111-111111111111';
function permissionsFor(user) {
    if (!user)
        return {};
    return user.role?.permissions
        || user.permissions
        || {};
}
function isCompanyAdmin(user) {
    if (!user)
        return false;
    const roleName = String(user.role?.name || user.role_name || '').toLowerCase();
    return Boolean(permissionsFor(user).all) || roleName === 'company admin' || roleName === 'super admin' || roleName === 'admin' || roleName === 'owner';
}
function resolveMainBranchId(db) {
    const branch = db.prepare(`
    SELECT id
    FROM branches
    WHERE is_active = 1 AND (
      id = ?
      OR UPPER(COALESCE(code, '')) IN ('MAIN', 'CMB')
      OR LOWER(name) LIKE '%main%'
      OR LOWER(name) LIKE '%colombo%'
      OR LOWER(name) LIKE '%head office%'
      OR LOWER(name) LIKE '%hq%'
    )
    ORDER BY CASE
      WHEN id = ? THEN 0
      WHEN UPPER(COALESCE(code, '')) IN ('MAIN', 'CMB') THEN 1
      WHEN LOWER(name) LIKE '%main%' OR LOWER(name) LIKE '%colombo%'
        OR LOWER(name) LIKE '%head office%' OR LOWER(name) LIKE '%hq%' THEN 2
      ELSE 3
    END, created_at, name
    LIMIT 1
  `).get(exports.DEFAULT_MAIN_BRANCH_ID, exports.DEFAULT_MAIN_BRANCH_ID);
    return branch?.id || exports.DEFAULT_MAIN_BRANCH_ID;
}
function isMainBranchUser(db, user) {
    if (isCompanyAdmin(user))
        return true;
    const branchId = String(user?.branch_id || '');
    return Boolean(branchId && branchId === resolveMainBranchId(db));
}
function canManageAllBranchStock(db, user) {
    return isCompanyAdmin(user) || (isMainBranchUser(db, user) && Boolean(permissionsFor(user).inventory));
}
function canManageProcurement(db, user) {
    return canManageAllBranchStock(db, user);
}
