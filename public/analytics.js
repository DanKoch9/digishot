// Basic consent mode: even the Google library is absent until explicit statistics consent.
// Keep this independent of app.js so a storefront error cannot bypass consent controls.
(() => {
  'use strict';

  const MEASUREMENT_ID = 'G-MD685Y3XDW';
  const COOKIEBOT_ID = '29116e68-7642-4e34-aa5c-e79caadd5215';
  const REVOCATION_KEY = 'digishot_analytics_revoked_at';
  const CONSENT_KEY = 'digishot_cookie_consent';
  const CONSENT_LIFETIME = 180 * 24 * 60 * 60 * 1000;
  const production = ['https://trydigishot.com', 'https://www.trydigishot.com']
    .includes(window.location.origin);
  let disabled = true;
  let stopping = false;
  let consentCookie = null;
  let analyticsScript = null;
  let googleRequested = false;
  let loadFailed = false;
  let consentCheck = null;
  let bannerOpener = null;
  let bannerDismissed = false;

  function readSavedConsent() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(CONSENT_KEY));
      const age = Date.now() - saved.updatedAt;
      return saved.version === 1 && typeof saved.statistics === 'boolean' &&
        Number.isSafeInteger(saved.updatedAt) && age >= 0 && age < CONSENT_LIFETIME ? saved : null;
    } catch {
      return null;
    }
  }

  function saveConsent(statistics) {
    try {
      const value = JSON.stringify({ version: 1, statistics, updatedAt: Date.now() });
      window.localStorage.setItem(CONSENT_KEY, value);
      return window.localStorage.getItem(CONSENT_KEY) === value;
    } catch {
      return false;
    }
  }

  function showBanner(opener) {
    if (bannerDismissed && !opener) return;
    const banner = document.getElementById('cookie-consent-banner');
    if (!banner) return;
    banner.classList.remove('hidden');
    document.getElementById('cookie-settings-btn')?.setAttribute('aria-expanded', 'true');
    if (opener) {
      bannerDismissed = false;
      bannerOpener = opener;
      document.getElementById('cookie-banner-title')?.focus({ preventScroll: true });
    }
  }

  function hideBanner() {
    bannerDismissed = true;
    document.getElementById('cookie-consent-banner')?.classList.add('hidden');
    document.getElementById('cookie-settings-btn')?.setAttribute('aria-expanded', 'false');
    bannerOpener?.focus({ preventScroll: true });
    bannerOpener = null;
  }

  function updateControls() {
    const ready = production && typeof window.Cookiebot?.submitCustomConsent === 'function';
    const accept = document.getElementById('cookie-accept-btn');
    if (accept) accept.disabled = !ready;
    document.getElementById('cookie-banner-loading')?.classList.toggle('hidden', ready);
  }

  function readConsentCookie() {
    try {
      return document.cookie.split(';').map(cookie => cookie.trim())
        .find(cookie => cookie.startsWith('CookieConsent=') && cookie.length > 'CookieConsent='.length) || null;
    } catch {
      return null;
    }
  }

  function hasStatisticsConsent() {
    const cmp = window.Cookiebot;
    // A regional exemption, an implied/old consent or consent to another category is insufficient.
    return production && readSavedConsent()?.statistics === true && cmp?.hasResponse === true &&
      cmp.consent?.method === 'explicit' && cmp.consent.statistics === true &&
      readConsentCookie() !== null;
  }

  function canSend() {
    return !disabled && !stopping && hasStatisticsConsent() &&
      consentCookie === readConsentCookie();
  }

  function needsChoice() {
    const saved = readSavedConsent();
    return !saved || (saved.statistics &&
      typeof window.Cookiebot?.submitCustomConsent === 'function' && !hasStatisticsConsent());
  }

  // Google checks this flag before sending hits or writing cookies. The getter also closes
  // the gap between cookie expiry/a change in another tab and the next CMP event.
  Object.defineProperty(window, `ga-disable-${MEASUREMENT_ID}`, {
    get: () => !canSend(),
  });

  function clearAnalyticsCookies(includeConsent = false) {
    if (!production) return;
    try {
      const names = document.cookie.split(';').map(cookie => cookie.trim().split('=')[0])
        .filter(name => /^_ga(?:_|$)|^_gid$|^_gat(?:_|$)/.test(name) || (includeConsent && name === 'CookieConsent'));
      const domains = ['', window.location.hostname, 'trydigishot.com'];
      for (const name of names) {
        for (const domain of new Set(domains)) {
          document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax; Secure${domain ? `; Domain=${domain}` : ''}`;
        }
      }
    } catch {
      // Blocked cookie access must never turn analytics on.
    }
  }

  function showStatus(key) {
    const status = document.getElementById('cookie-controls-status');
    if (!status) return;
    const english = document.documentElement.lang === 'en';
    const messages = {
      cookieSettingsUnavailable: english
        ? 'Cookie settings could not load. Optional analytics stays off. Please try again.'
        : 'Nastavení cookies se nepodařilo načíst. Volitelná analytika zůstává vypnutá. Zkus to znovu.',
      analyticsUnavailable: english
        ? 'Optional analytics is unavailable. You can still use the site.'
        : 'Volitelná analytika není dostupná. Web můžeš dál používat.',
      cookieSaveFailed: english
        ? 'Your choice could not be saved. Optional analytics stays off. Please try again.'
        : 'Volbu se nepodařilo uložit. Volitelná analytika zůstává vypnutá. Zkus to znovu.',
    };
    for (const target of [status, document.getElementById('cookie-banner-status')]) {
      if (!target) continue;
      target.dataset.cookieStatus = key;
      target.textContent = messages[key];
      target.classList.remove('hidden');
    }
  }

  function stopAnalytics({ broadcast = true, reload = true } = {}) {
    disabled = true;
    if (stopping) return;
    stopping = googleRequested;
    if (consentCheck !== null) window.clearInterval(consentCheck);
    if (googleRequested) {
      window.gtag = () => {};
      if (Array.isArray(window.dataLayer)) window.dataLayer.length = 0;
      analyticsScript?.remove();
    }
    clearAnalyticsCookies();
    if (broadcast) {
      try { window.localStorage.setItem(REVOCATION_KEY, String(Date.now())); } catch {}
    }
    // Do not send a denied-consent update to a live Google tag: that can emit pings.
    // A reload discards its timers/listeners, including a script still being downloaded.
    if (googleRequested && reload) window.location.reload();
  }

  function startAnalytics() {
    if (analyticsScript || stopping || loadFailed || !hasStatisticsConsent()) return;
    consentCookie = readConsentCookie();
    window.dataLayer = [];
    window.gtag = function() {
      if (canSend()) window.dataLayer.push(arguments);
    };
    const script = document.createElement('script');
    analyticsScript = script;
    script.id = 'digishot-google-analytics';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
    script.onload = () => {
      if (stopping || !hasStatisticsConsent() || consentCookie !== readConsentCookie()) {
        stopAnalytics();
        return;
      }
      disabled = false;
      const gtag = window.gtag;
      gtag('consent', 'default', {
        analytics_storage: 'denied', ad_storage: 'denied',
        ad_user_data: 'denied', ad_personalization: 'denied',
      });
      gtag('set', 'ads_data_redaction', true);
      gtag('set', 'url_passthrough', false);
      gtag('set', 'user_data', {});
      gtag('js', new Date());
      gtag('consent', 'update', { analytics_storage: 'granted' });
      gtag('config', MEASUREMENT_ID, {
        // Never copy URLs, referrers, form fields, VIP passes or contact details into GA.
        page_location: 'https://trydigishot.com/',
        page_referrer: '',
        page_title: 'DigiShot',
        ignore_referrer: true,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        cookie_domain: 'none',
        cookie_path: '/',
        cookie_expires: 180 * 24 * 60 * 60,
        cookie_update: false,
        cookie_flags: 'SameSite=Lax;Secure',
      });
    };
    script.onerror = () => {
      disabled = true;
      loadFailed = true;
      if (Array.isArray(window.dataLayer)) window.dataLayer.length = 0;
      script.remove();
      showStatus('analyticsUnavailable');
    };
    googleRequested = true;
    // Only monitors consent while Google is present; expiry never extends consent.
    consentCheck = window.setInterval(reconcileConsent, 1000);
    document.head.appendChild(script);
  }

  function reconcileConsent() {
    updateControls();
    if (stopping) return;
    if (hasStatisticsConsent() && (!googleRequested || consentCookie === readConsentCookie())) {
      startAnalytics();
    } else if (googleRequested) {
      stopAnalytics();
    } else if (production) {
      clearAnalyticsCookies();
    }
    if (production && needsChoice()) showBanner();
  }

  function submitConsent(statistics, withdraw = false) {
    // Disable synchronously before changing the CMP or touching persistent storage.
    if (!statistics) disabled = true;
    const cmp = window.Cookiebot;
    if (statistics && (!production || typeof cmp?.submitCustomConsent !== 'function')) {
      showStatus('cookieSettingsUnavailable');
      return;
    }
    const saved = saveConsent(statistics);
    if (statistics && !saved) {
      disabled = true;
      clearAnalyticsCookies(true);
      showStatus('cookieSaveFailed');
      stopAnalytics();
      return;
    }
    try {
      if (withdraw) {
        if (typeof cmp?.withdraw !== 'function') throw new Error('CMP unavailable');
        cmp.withdraw();
      } else if (typeof cmp?.submitCustomConsent === 'function') {
        // Our UI offers analytics only. Never inherit preselected categories from the account.
        cmp.submitCustomConsent(false, statistics, false);
      } else {
        clearAnalyticsCookies(true);
      }
    } catch {
      disabled = true;
      saveConsent(false);
      clearAnalyticsCookies(true);
      showStatus('cookieSettingsUnavailable');
      stopAnalytics();
      return;
    }
    if (!statistics) stopAnalytics();
    else reconcileConsent();
    hideBanner();
    if (!saved) showStatus('cookieSaveFailed');
  }

  function loadCookiebot() {
    if (!production || document.getElementById('Cookiebot')) return;
    const script = document.createElement('script');
    script.id = 'Cookiebot';
    script.src = 'https://consent.cookiebot.com/uc.js';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.setAttribute('data-cbid', COOKIEBOT_ID);
    script.setAttribute('data-level', 'strict');
    script.setAttribute('data-type', 'leveloptin');
    // This module owns script blocking and consent mode; CMP updates must not enable ads
    // or send denied-consent pings through an already loaded Google library.
    script.setAttribute('data-blockingmode', 'none');
    script.setAttribute('data-consentmode', 'disabled');
    script.onload = () => {
      window.Cookiebot?.hide?.();
      reconcileConsent();
    };
    script.onerror = () => {
      stopAnalytics({ reload: false });
      script.remove();
      showStatus('cookieSettingsUnavailable');
    };
    document.head.appendChild(script);
  }

  // Install listeners before requesting the async CMP; also check an already loaded CMP.
  for (const event of ['CookiebotOnConsentReady', 'CookiebotOnLoad', 'CookiebotOnAccept', 'CookiebotOnDecline']) {
    window.addEventListener(event, reconcileConsent);
  }
  // The site owns the UI because remote account defaults can preselect categories or
  // omit Reject. Cookiebot still records choices through its documented public SDK.
  window.addEventListener('CookiebotOnDialogDisplay', () => {
    window.Cookiebot?.hide?.();
    if (needsChoice()) showBanner();
  });
  window.addEventListener('storage', event => {
    if (event.key === REVOCATION_KEY && googleRequested) stopAnalytics({ broadcast: false });
    else if (event.key === CONSENT_KEY || event.key === null) reconcileConsent();
  });
  window.addEventListener('focus', reconcileConsent);
  document.addEventListener('visibilitychange', reconcileConsent);
  window.cookieStore?.addEventListener('change', reconcileConsent);
  window.addEventListener('pagehide', () => { disabled = true; });
  window.addEventListener('pageshow', event => {
    if (event.persisted && googleRequested) {
      stopAnalytics({ broadcast: false });
    } else {
      reconcileConsent();
    }
  });

  document.getElementById('cookie-settings-btn')?.addEventListener('click', event => {
    showBanner(event.currentTarget);
    updateControls();
    if (typeof window.Cookiebot?.submitCustomConsent !== 'function') {
      showStatus('cookieSettingsUnavailable');
      loadCookiebot();
    }
  });
  document.getElementById('cookie-accept-btn')?.addEventListener('click', () => submitConsent(true));
  document.getElementById('cookie-reject-btn')?.addEventListener('click', () => submitConsent(false));
  document.getElementById('cookie-banner-close-btn')?.addEventListener('click', hideBanner);
  document.getElementById('cookie-withdraw-btn')?.addEventListener('click', () => submitConsent(false, true));

  reconcileConsent();
  loadCookiebot();
})();
