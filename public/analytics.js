// Basic consent mode: even the Google library is absent until explicit statistics consent.
// Keep this independent of app.js so a storefront error cannot bypass consent controls.
(() => {
  'use strict';

  const MEASUREMENT_ID = 'G-MD685Y3XDW';
  const COOKIEBOT_ID = '29116e68-7642-4e34-aa5c-e79caadd5215';
  const REVOCATION_KEY = 'digishot_analytics_revoked_at';
  const production = ['https://trydigishot.com', 'https://www.trydigishot.com']
    .includes(window.location.origin);
  let disabled = true;
  let stopping = false;
  let consentCookie = null;
  let analyticsScript = null;
  let googleRequested = false;
  let loadFailed = false;
  let consentCheck = null;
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
    return production && cmp?.hasResponse === true &&
      cmp.consent?.method === 'explicit' && cmp.consent.statistics === true &&
      readConsentCookie() !== null;
  }

  function canSend() {
    return !disabled && !stopping && hasStatisticsConsent() &&
      consentCookie === readConsentCookie();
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
    };
    status.dataset.cookieStatus = key;
    status.textContent = messages[key];
    status.classList.remove('hidden');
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
    disabled = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function() {
      if (canSend()) window.dataLayer.push(arguments);
    };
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
    const script = document.createElement('script');
    analyticsScript = script;
    script.id = 'digishot-google-analytics';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
    script.onload = () => {
      if (stopping || !hasStatisticsConsent() || consentCookie !== readConsentCookie()) {
        stopAnalytics();
      }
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
    if (stopping) return;
    if (hasStatisticsConsent() && (!googleRequested || consentCookie === readConsentCookie())) {
      startAnalytics();
    } else if (googleRequested) {
      stopAnalytics();
    } else if (production) {
      clearAnalyticsCookies();
    }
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
    // This module owns script blocking and consent mode; CMP updates must not enable ads
    // or send denied-consent pings through an already loaded Google library.
    script.setAttribute('data-blockingmode', 'none');
    script.setAttribute('data-consentmode', 'disabled');
    script.onload = reconcileConsent;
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
  window.addEventListener('storage', event => {
    if (event.key === REVOCATION_KEY && googleRequested) stopAnalytics({ broadcast: false });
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

  document.getElementById('cookie-settings-btn')?.addEventListener('click', () => {
    if (production && typeof window.Cookiebot?.renew === 'function') {
      window.Cookiebot.renew();
    } else {
      showStatus('cookieSettingsUnavailable');
      loadCookiebot();
    }
  });
  document.getElementById('cookie-withdraw-btn')?.addEventListener('click', () => {
    disabled = true;
    try {
      if (!production || typeof window.Cookiebot?.withdraw !== 'function') throw new Error('CMP unavailable');
      window.Cookiebot.withdraw();
    } catch {
      clearAnalyticsCookies(true);
      showStatus('cookieSettingsUnavailable');
    }
    stopAnalytics();
  });

  reconcileConsent();
  loadCookiebot();
})();
