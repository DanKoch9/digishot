export const ADMIN_KEY_STORAGE = 'digishot.email-admin.key';
export const ADMIN_KEY_REVOCATION = 'digishot.email-admin.revocation';

// Remove credentials saved by older dashboard versions. Only a nonsecret sign-out
// notification uses localStorage; authentication lives in an HttpOnly cookie.
export function wipeAdminKey(notify = true) {
    try { sessionStorage.removeItem(ADMIN_KEY_STORAGE); } catch {}
    try { localStorage.removeItem(ADMIN_KEY_STORAGE); } catch {}
    if (notify) try { localStorage.setItem(ADMIN_KEY_REVOCATION, crypto.randomUUID()); } catch {}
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
