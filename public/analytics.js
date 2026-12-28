// Start production analytics as soon as the document is parsed, independently of app.js.
(() => {
  'use strict';


  //return; //analytics disabled till consent resolved
  const MEASUREMENT_ID = 'G-Q3JYTK9CNQ';
  const production = ['https://trydigishot.com', 'https://www.trydigishot.com']
    .includes(window.location.origin);
  const pathname = window.location.pathname || '/';
  // Checkout contains contact and shipping fields; never load third-party analytics there.
  if (/^\/(?:order|return)(?:\/|$)/i.test(pathname)) return;
  if (!production || document.getElementById('digishot-google-analytics')) return;
  const landing = /^\/landing(?:\/|$)/i.test(pathname);

  window.dataLayer = window.dataLayer || [];
  window.gtag = function() {
    window.dataLayer.push(arguments);
  };
  const gtag = window.gtag;
  gtag('consent', 'default', {
    analytics_storage: 'granted', ad_storage: 'denied',
    ad_user_data: 'denied', ad_personalization: 'denied',
  });
  gtag('set', 'ads_data_redaction', true);
  gtag('set', 'url_passthrough', false);
  gtag('set', 'user_data', {});
  gtag('js', new Date());
  gtag('config', MEASUREMENT_ID, {
    send_page_view: true,
    // Keep URLs, referrers, form fields and contact details out of GA.
    page_location: landing ? 'https://trydigishot.com/landing/' : 'https://trydigishot.com/',
    page_referrer: '',
    page_title: landing ? 'DigiShot | Landing' : 'DigiShot',
    ignore_referrer: true,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    cookie_domain: 'none',
    cookie_path: '/',
    cookie_expires: 180 * 24 * 60 * 60,
    cookie_update: false,
    cookie_flags: 'SameSite=Lax;Secure',
  });

  const pageType = landing ? 'landing' : 'home';
  gtag('event', 'view_item', {
    page_type: pageType,
    items: [{ item_id: 'digishot', item_name: 'DigiShot' }],
  });

  if (typeof document.addEventListener === 'function') {
    const safeToken = /^[a-z0-9_-]{1,32}$/i;
    document.addEventListener('click', event => {
      const target = event?.target;
      if (!target || typeof target.closest !== 'function') return;

      const variantEl = target.closest('[data-variant]');
      if (variantEl) {
        const variant = variantEl.getAttribute('data-variant') || '';
        if (safeToken.test(variant)) {
          gtag('event', 'select_item', {
            item_list_name: 'home_variants',
            items: [{ item_id: 'digishot', item_name: 'DigiShot', item_variant: variant }],
          });
        }
        return;
      }

      const orderLink = target.closest('a[href^="/order"]');
      if (orderLink) {
        const href = orderLink.getAttribute('href') || '';
        const match = /[?&]variant=([a-z0-9_-]{1,32})(?:&|$)/i.exec(href);
        const variant = match ? match[1] : '';
        const rawCta = orderLink.getAttribute('data-cta') || pageType;
        const item = variant
          ? { item_id: 'digishot', item_name: 'DigiShot', item_variant: variant }
          : { item_id: 'digishot', item_name: 'DigiShot' };
        gtag('event', 'begin_checkout', {
          cta_location: safeToken.test(rawCta) ? rawCta : 'unknown',
          page_type: pageType,
          items: [item],
          transport_type: 'beacon',
        });
      }
    });
  }

  const script = document.createElement('script');
  script.id = 'digishot-google-analytics';
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.appendChild(script);
})();
