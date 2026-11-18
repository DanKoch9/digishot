export const ADMIN_KEY_STORAGE = 'digishot.email-admin.key';

export function readAdminKey() {
    try { return localStorage.getItem(ADMIN_KEY_STORAGE) || ''; } catch { return ''; }
}

export function saveAdminKey(key) {
    try { localStorage.setItem(ADMIN_KEY_STORAGE, key); return true; } catch { return false; }
}

export function wipeAdminKey() {
    try { localStorage.removeItem(ADMIN_KEY_STORAGE); return true; } catch { return false; }
}

export function campaignStats(campaign) {
    const sent = Number(campaign.sent) || 0;
    const failed = Number(campaign.failed) || 0;
    const uncertain = Number(campaign.uncertain) || 0;
    const deliverySkipped = Number(campaign.deliverySkipped) || 0;
    const total = Number(campaign.total) || 0;
    const attempted = sent + failed + uncertain;
    const processed = attempted + deliverySkipped;
    return { sent, failed, uncertain, deliverySkipped, total, processed,
        pending: Math.max(0, total - processed),
        successRate: attempted ? Math.round(sent / attempted * 1000) / 10 : null };
}
