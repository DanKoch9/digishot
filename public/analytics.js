// Start production analytics as soon as the document is parsed, independently of app.js.
(() => {
  'use strict';


  //return; //analytics disabled till consent resolved
  const MEASUREMENT_ID = 'G-Q3JYTK9CNQ';
  const production = ['https://trydigishot.com', 'https://www.trydigishot.com']
    .includes(window.location.origin);
  // Checkout contains contact and shipping fields; never load third-party analytics there.
  if (/^\/(?:order|return)(?:\/|$)/i.test(window.location.pathname || '/')) return;
  if (!production || document.getElementById('digishot-google-analytics')) return;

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
    // Keep URLs, referrers, form fields, VIP passes and contact details out of GA.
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
  script.id = 'digishot-google-analytics';
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.appendChild(script);
})();
