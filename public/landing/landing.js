import { I18N } from '../i18n.js';
import { sound } from '../effects.js';
import { isValidEmail, showEmailError, getPreference, priceText, hasAcknowledgement } from '../signup.js';
import { initPreferences } from '../preferences.js';

let currentLang = 'cz';

function initLanding() {
  // Sync language
  const savedLang = getPreference('digishot_lang');
  if (savedLang === 'en' || savedLang === 'cz') {
    currentLang = savedLang;
  }
  applyLanguage(currentLang);

  // Sync theme
  const savedTheme = getPreference('digishot_theme');
  if (savedTheme === 'dark') {
    document.documentElement.classList.add('dark');
  } else if (savedTheme === 'light') {
    document.documentElement.classList.remove('dark');
  }

  initPreferences({
    onLanguage: lang => { currentLang = lang; applyLanguage(lang); },
    onCurrency: () => applyLanguage(currentLang)
  });

  function applyLanguage(lang) {
    const t = I18N[lang] || I18N.cz;
    document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
    document.title = lang === 'en' ? 'DigiShot | Retro camera · 20% off for the waitlist' : 'DigiShot | Retro foťák · −20 % pro waitlist';

    const lBadge = document.getElementById('landing-badge');
    if (lBadge) lBadge.innerText = t.landingBadge;
    const lTitle = document.getElementById('landing-title');
    if (lTitle) lTitle.innerText = t.landingTitle;
    const lSub = document.getElementById('landing-subtitle');
    if (lSub) lSub.innerText = priceText(t.landingSubtitle, getPreference('digishot_currency') || 'CZK').replace(/(\d) (\d{3}) Kč/g, '$1\u00a0$2\u00a0Kč').replace(/(\d) (Kč|€)/g, '$1\u00a0$2');
    const lBen1 = document.getElementById('landing-benefit-1');
    if (lBen1) lBen1.innerText = t.landingBenefit1;
    const lBen2 = document.getElementById('landing-benefit-2');
    if (lBen2) lBen2.innerText = t.landingBenefit2;
    const lBen3 = document.getElementById('landing-benefit-3');
    if (lBen3) lBen3.innerText = t.landingBenefit3;
    const emailLabel = document.getElementById('landing-email-label');
    if (emailLabel) emailLabel.innerText = t.orderEmailLabel;
    const lEmail = document.getElementById('landing-email-input');
    if (lEmail) lEmail.placeholder = t.landingPlaceholder;
    const lCta = document.getElementById('landing-cta-text');
    if (lCta) lCta.innerText = t.landingCta;
    const lMicro = document.getElementById('landing-microcopy');
    if (lMicro) lMicro.innerText = t.landingMicrocopy;
  }

  // Camera preview: swatches swap the product render (preview only)
  const camera = document.getElementById('lp-camera');
  const cameraName = document.getElementById('lp-camera-name');
  document.querySelectorAll('.lp-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      document.querySelectorAll('.lp-swatch').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      if (camera) {
        camera.src = `/assets/cameras/480/camera-${color}.webp`;
        camera.srcset = [320, 480, 640, 768].map(w => `/assets/cameras/${w}/camera-${color}.webp ${w}w`).join(', ');
      }
      if (cameraName) cameraName.textContent = btn.dataset.name || '';
    });
  });

  // Form submission
  const form = document.getElementById('landing-form');
  const emailInput = document.getElementById('landing-email-input');
  const errorMsg = document.getElementById('landing-error-msg');
  const toast = document.getElementById('landing-toast');

  if (form) {
    form.addEventListener('submit', e => {
      e.preventDefault();
      const email = (emailInput?.value || '').trim();
      const t = I18N[currentLang] || I18N.cz;

      if (hasAcknowledgement()) {
        window.location.href = '/order?from=landing';
        return;
      }
      if (!isValidEmail(email)) {
        showEmailError(emailInput, t.landingErrInvalid, errorMsg);
        return;
      }

      showEmailError(emailInput, '', errorMsg);
      sound.playClick();

      // Show toast
      if (toast) {
        toast.innerText = t.landingToast;
        toast.classList.remove('hidden');
      }

      // Save to sessionStorage/localStorage so order page can read it cleanly
      try {
        sessionStorage.setItem('digishot_pending_email', email);
      } catch (err) {}

      // Smooth navigate to /order
      setTimeout(() => {
        window.location.href = `/order?from=landing&email=${encodeURIComponent(email)}`;
      }, 250);
    });
  }
}

document.addEventListener('DOMContentLoaded', initLanding);
