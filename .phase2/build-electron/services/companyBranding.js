"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CLOUD_BRANDING_KEYS = void 0;
exports.hasCloudBrandingDifferences = hasCloudBrandingDifferences;
exports.CLOUD_BRANDING_KEYS = [
    'company_name', 'company_address', 'company_phone', 'company_email',
    'company_website', 'company_tin', 'invoice_note',
    'company_legal_name', 'support_email', 'support_phone',
    'company_logo_url', 'login_logo_url', 'pos_bill_logo_url',
    'invoice_logo_url', 'favicon_url', 'brand_color', 'footer_text',
    'business_type',
];
function hasCloudBrandingDifferences(settings, branding) {
    return exports.CLOUD_BRANDING_KEYS.some(key => {
        const value = branding[key];
        return value !== null && value !== undefined
            && String(settings[key] ?? '') !== String(value);
    });
}
