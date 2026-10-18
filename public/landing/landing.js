import { I18N } from '../i18n.js';
import { sound } from '../effects.js';

let currentLang = 'cz';

function initLanding() {
  // Sync language
  const savedLang = localStorage.getItem('digishot_lang');
  if (savedLang === 'en' || savedLang === 'cz') {
    currentLang = savedLang;
  }
  applyLanguage(currentLang);

  // Sync theme
  const savedTheme = localStorage.getItem('digishot_theme');
  if (savedTheme === 'dark') {
    document.documentElement.classList.add('dark');
  } else if (savedTheme === 'light') {
    document.documentElement.classList.remove('dark');
  }

  // Language switch buttons
  document.querySelectorAll('.landing-lang-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      sound.playClick();
      const lang = btn.getAttribute('data-lang');
      if (lang && I18N[lang]) {
        currentLang = lang;
        try { localStorage.setItem('digishot_lang', lang); } catch (e) {}
        applyLanguage(lang);
      }
    });
  });

  function applyLanguage(lang) {
    const t = I18N[lang] || I18N.cz;
    document.documentElement.lang = lang === 'en' ? 'en' : 'cs';

    const lBadge = document.getElementById('landing-badge');
    if (lBadge) lBadge.innerText = t.landingBadge;
    const lTitle = document.getElementById('landing-title');
    if (lTitle) lTitle.innerText = t.landingTitle;
    const lSub = document.getElementById('landing-subtitle');
    if (lSub) lSub.innerText = t.landingSubtitle;
    const lBen1 = document.getElementById('landing-benefit-1');
    if (lBen1) lBen1.innerText = t.landingBenefit1;
    const lBen2 = document.getElementById('landing-benefit-2');
    if (lBen2) lBen2.innerText = t.landingBenefit2;
    const lBen3 = document.getElementById('landing-benefit-3');
    if (lBen3) lBen3.innerText = t.landingBenefit3;
    const lEmail = document.getElementById('landing-email-input');
    if (lEmail) lEmail.placeholder = t.landingPlaceholder;
    const lCta = document.getElementById('landing-cta-text');
    if (lCta) lCta.innerText = t.landingCta;
    const lMicro = document.getElementById('landing-microcopy');
    if (lMicro) lMicro.innerText = t.landingMicrocopy;
    const lStep1 = document.getElementById('landing-step-1');
    if (lStep1) lStep1.innerText = t.landingStep1;
    const lStep2 = document.getElementById('landing-step-2');
    if (lStep2) lStep2.innerText = t.landingStep2;
    const lStep3 = document.getElementById('landing-step-3');
    if (lStep3) lStep3.innerText = t.landingStep3;

    document.querySelectorAll('.landing-lang-btn').forEach(b => {
      const isSel = b.getAttribute('data-lang') === lang;
      if (isSel) {
        b.className = 'landing-lang-btn px-2.5 py-1 rounded-full font-bold bg-[#A2B997] text-black shadow-sm transition-all cursor-pointer';
      } else {
        b.className = 'landing-lang-btn px-2.5 py-1 rounded-full font-bold text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-all cursor-pointer';
      }
    });
  }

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

      if (!email || !email.includes('@') || !email.includes('.')) {
        if (errorMsg) {
          errorMsg.innerText = t.landingErrInvalid;
          errorMsg.classList.remove('hidden');
        }
        if (emailInput) emailInput.focus();
        return;
      }

      if (errorMsg) errorMsg.classList.add('hidden');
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
        window.location.href = `/order?email=${encodeURIComponent(email)}`;
      }, 250);
    });
  }
}

document.addEventListener('DOMContentLoaded', initLanding);
