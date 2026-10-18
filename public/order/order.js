import { I18N } from '../i18n.js';
import { sound, fireConfetti } from '../effects.js';

let selectedVariant = 'blush';
let turnstileToken = '';
let turnstileWidgetId = null;
let isSubmitting = false;
let currentLang = 'cz';

const VARIANT_NAMES = {
  cz: {
    blush: 'Blush Pink',
    white: 'Retro White',
    brown: 'Classic',
    purple: 'Purple',
    black: 'Noir'
  },
  en: {
    blush: 'Blush Pink',
    white: 'Retro White',
    brown: 'Classic',
    purple: 'Purple',
    black: 'Noir'
  }
};

function initOrderPage() {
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

  // Language buttons
  document.querySelectorAll('.order-lang-btn').forEach(btn => {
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

    const oBack = document.getElementById('order-back-link');
    if (oBack && t.orderBack) oBack.innerText = t.orderBack;
    const oStep = document.getElementById('order-step-badge');
    if (oStep) oStep.innerText = t.orderStep;
    const oDisc = document.getElementById('order-discount-badge');
    if (oDisc && t.orderDiscountBadge) oDisc.innerText = t.orderDiscountBadge;
    const oTitle = document.getElementById('order-title');
    if (oTitle) oTitle.innerText = t.orderTitle;
    const oSub = document.getElementById('order-subtitle');
    if (oSub) oSub.innerText = t.orderSubtitle;
    const oEmailLbl = document.getElementById('order-email-label');
    if (oEmailLbl && t.orderEmailLabel) oEmailLbl.innerText = t.orderEmailLabel;
    const oEmailInp = document.getElementById('order-email-input');
    if (oEmailInp && t.orderEmailPlaceholder) oEmailInp.placeholder = t.orderEmailPlaceholder;
    const oNameLbl = document.getElementById('order-name-label');
    if (oNameLbl) oNameLbl.innerText = t.orderNameLabel;
    const oNameInp = document.getElementById('order-name-input');
    if (oNameInp && t.orderNamePlaceholder) oNameInp.placeholder = t.orderNamePlaceholder;
    const oPhoneLbl = document.getElementById('order-phone-label');
    if (oPhoneLbl) oPhoneLbl.innerText = t.orderPhoneLabel;
    const oPhoneInp = document.getElementById('order-phone-input');
    if (oPhoneInp && t.orderPhonePlaceholder) oPhoneInp.placeholder = t.orderPhonePlaceholder;
    const oPhoneHlp = document.getElementById('order-phone-helper');
    if (oPhoneHlp) oPhoneHlp.innerText = t.orderPhoneHelper;
    const oColorLbl = document.getElementById('order-color-label');
    if (oColorLbl) oColorLbl.innerText = t.orderColorLabel;
    const oColorHlp = document.getElementById('order-color-helper');
    if (oColorHlp) oColorHlp.innerText = t.orderColorHelper;
    const oCta = document.getElementById('order-submit-btn-text');
    if (oCta) oCta.innerText = t.orderCta;
    const oSubCta = document.getElementById('order-subcta');
    if (oSubCta) oSubCta.innerText = t.orderSubCta;

    const variantDescMap = {
      blush: t.orderVariantBlushDesc,
      white: t.orderVariantWhiteDesc,
      brown: t.orderVariantClassicDesc,
      purple: t.orderVariantPurpleDesc,
      black: t.orderVariantNoirDesc
    };
    for (const [key, desc] of Object.entries(variantDescMap)) {
      const el = document.getElementById(`order-variant-${key}-desc`);
      if (el && desc) el.innerText = desc;
    }

    const oRetry = document.getElementById('order-turnstile-retry');
    if (oRetry && t.turnstileRetry) oRetry.innerText = t.turnstileRetry;
    const oStatus = document.getElementById('order-turnstile-status');
    if (oStatus && !turnstileToken && t.landingRobotCheck) oStatus.innerText = t.landingRobotCheck;

    const oStepsTitle = document.getElementById('order-steps-title');
    if (oStepsTitle && t.orderStepsTitle) oStepsTitle.innerText = t.orderStepsTitle;
    for (let i = 1; i <= 3; i++) {
      const step = document.getElementById(`order-step-${i}`);
      if (step && t[`orderStep${i}`]) step.innerText = t[`orderStep${i}`];
    }

    // FAQ
    const oFaqTitle = document.getElementById('order-faq-title');
    if (oFaqTitle && t.orderFaqTitle) oFaqTitle.innerText = t.orderFaqTitle;
    for (let i = 1; i <= 4; i++) {
      const q = document.getElementById(`order-faq-${i}-q`);
      const a = document.getElementById(`order-faq-${i}-a`);
      if (q && t[`orderFaq${i}Q`]) q.innerText = t[`orderFaq${i}Q`];
      if (a && t[`orderFaq${i}A`]) a.innerText = t[`orderFaq${i}A`];
    }

    // Success View & Footer
    const oSuccTitle = document.getElementById('order-success-title');
    if (oSuccTitle && t.orderSuccessTitle) oSuccTitle.innerText = t.orderSuccessTitle;
    const oSuccNext = document.getElementById('order-success-next-title');
    if (oSuccNext && t.orderSuccessNextTitle) oSuccNext.innerText = t.orderSuccessNextTitle;
    for (let i = 1; i <= 3; i++) {
      const sStep = document.getElementById(`order-success-step-${i}`);
      if (sStep && t[`orderSuccessStep${i}`]) sStep.innerText = t[`orderSuccessStep${i}`];
    }
    const oSuccFollow = document.getElementById('order-success-follow');
    if (oSuccFollow && t.orderSuccessFollow) oSuccFollow.innerText = t.orderSuccessFollow;
    const oSuccShare = document.getElementById('order-success-share');
    if (oSuccShare && t.orderSuccessShare) oSuccShare.innerText = t.orderSuccessShare;
    const oSuccBack = document.getElementById('order-success-back-home');
    if (oSuccBack && t.orderSuccessBackHome) oSuccBack.innerText = t.orderSuccessBackHome;
    const oFooter = document.getElementById('order-footer-text');
    if (oFooter && t.orderFooterText) oFooter.innerText = t.orderFooterText;

    document.querySelectorAll('.order-lang-btn').forEach(b => {
      const isSel = b.getAttribute('data-lang') === lang;
      if (isSel) {
        b.className = 'order-lang-btn px-2.5 py-1 rounded-full font-bold bg-[#A2B997] text-black shadow-sm transition-all cursor-pointer';
      } else {
        b.className = 'order-lang-btn px-2.5 py-1 rounded-full font-bold text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-all cursor-pointer';
      }
    });
  }

  // Prefill email from query param OR sessionStorage
  const urlParams = new URLSearchParams(window.location.search);
  const emailParam = urlParams.get('email') || sessionStorage.getItem('digishot_pending_email');
  const emailInput = document.getElementById('order-email-input');
  if (emailInput && emailParam) {
    emailInput.value = emailParam.trim();
  }

  // Compact Variant Selector pills
  function selectVariant(vId) {
    selectedVariant = vId;
    document.querySelectorAll('.order-variant-pill').forEach(btn => {
      const isSelected = btn.getAttribute('data-variant') === vId;
      if (isSelected) {
        btn.classList.add('ring-2', 'ring-emerald-500', 'border-transparent', 'bg-emerald-500/10', 'font-bold');
        btn.classList.remove('border-black/10', 'dark:border-white/10', 'opacity-70');
      } else {
        btn.classList.remove('ring-2', 'ring-emerald-500', 'border-transparent', 'bg-emerald-500/10', 'font-bold');
        btn.classList.add('border-black/10', 'dark:border-white/10', 'opacity-70');
      }
    });
  }

  document.querySelectorAll('.order-variant-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      sound.playClick();
      selectVariant(btn.getAttribute('data-variant'));
    });
  });

  selectVariant('blush');

  // Turnstile
  const submitBtn = document.getElementById('order-submit-btn');
  const statusEl = document.getElementById('order-turnstile-status');
  const retryBtn = document.getElementById('order-turnstile-retry');

  function syncSubmitState() {
    if (submitBtn) {
      submitBtn.disabled = isSubmitting || !turnstileToken;
    }
  }

  function resetVerification() {
    turnstileToken = '';
    syncSubmitState();
    if (statusEl) statusEl.innerText = I18N[currentLang].turnstileWaiting;
    try {
      if (turnstileWidgetId !== null && window.turnstile) {
        window.turnstile.reset(turnstileWidgetId);
        return;
      }
    } catch (err) {
      turnstileWidgetId = null;
    }
    if (statusEl) statusEl.innerText = I18N[currentLang].turnstileUnavailable;
    if (retryBtn) retryBtn.classList.remove('hidden');
  }

  async function initTurnstile() {
    const t = I18N[currentLang] || I18N.cz;
    turnstileToken = '';
    syncSubmitState();
    try {
      if (statusEl) statusEl.innerText = t.landingRobotCheck || 'Ještě rychle ověříme, že nejsi robot 🤖';
      const configRes = await fetch('/api/waitlist/config', {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(10000)
      }).catch(() => null);

      if (!configRes || !configRes.ok) throw new Error('CONFIG_ERROR');
      const config = await configRes.json();
      if (!config.sitekey) throw new Error('NO_SITEKEY');

      if (!window.turnstile) {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
          s.async = true;
          s.onload = () => resolve();
          s.onerror = () => reject(new Error('SCRIPT_LOAD_FAIL'));
          document.head.appendChild(s);
        });
      }

      const container = document.getElementById('order-turnstile');
      if (!container || !window.turnstile) throw new Error('CONTAINER_ERROR');

      turnstileWidgetId = window.turnstile.render(container, {
        sitekey: config.sitekey,
        action: 'waitlist_signup',
        language: currentLang === 'cz' ? 'cs' : 'en',
        theme: 'auto',
        size: 'flexible',
        callback: token => {
          turnstileToken = token;
          if (statusEl) statusEl.innerText = '✓';
          if (retryBtn) retryBtn.classList.add('hidden');
          syncSubmitState();
        },
        'expired-callback': () => {
          turnstileToken = '';
          if (statusEl) statusEl.innerText = t.turnstileExpired;
          if (retryBtn) retryBtn.classList.remove('hidden');
          syncSubmitState();
        },
        'error-callback': () => {
          turnstileToken = '';
          if (statusEl) statusEl.innerText = t.turnstileError;
          if (retryBtn) retryBtn.classList.remove('hidden');
          syncSubmitState();
        }
      });
    } catch (err) {
      turnstileToken = '';
      syncSubmitState();
      if (statusEl) statusEl.innerText = t.turnstileUnavailable;
      if (retryBtn) retryBtn.classList.remove('hidden');
    }
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      if (isSubmitting) return;
      if (turnstileWidgetId !== null && window.turnstile) {
        resetVerification();
      } else {
        initTurnstile();
      }
    });
  }

  initTurnstile();

  // Form submit
  const form = document.getElementById('order-form');
  const errorMsg = document.getElementById('order-error-msg');
  const successView = document.getElementById('order-success-view');

  if (form) {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (isSubmitting) return;

      const t = I18N[currentLang] || I18N.cz;
      const email = (emailInput?.value || '').trim();
      const name = (document.getElementById('order-name-input')?.value || '').trim();
      const phone = (document.getElementById('order-phone-input')?.value || '').trim();

      if (!email) {
        if (errorMsg) {
          errorMsg.innerText = t.landingErrInvalid;
          errorMsg.classList.remove('hidden');
        }
        return;
      }

      if (!turnstileToken) {
        if (errorMsg) {
          errorMsg.innerText = t.turnstileRequired;
          errorMsg.classList.remove('hidden');
        }
        return;
      }

      isSubmitting = true;
      if (errorMsg) errorMsg.classList.add('hidden');
      if (submitBtn) submitBtn.disabled = true;

      try {
        const res = await fetch('/api/waitlist', {
          method: 'POST',
          headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            email,
            phone,
            variant: selectedVariant,
            source: 'order_page',
            'cf-turnstile-response': turnstileToken
          })
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok || data.success !== true) {
          throw new Error(data.error || t.landingErrGeneral);
        }

        sound.playShutter();
        fireConfetti();

        // Update success text
        const variantName = (VARIANT_NAMES[currentLang] || VARIANT_NAMES.cz)[selectedVariant] || selectedVariant;
        const succTitle = document.getElementById('order-success-title');
        if (succTitle) succTitle.innerText = t.orderSuccessTitle;
        const succText = document.getElementById('order-success-text');
        if (succText) {
          succText.innerText = (t.orderSuccessText || '')
            .replace('{barva}', variantName)
            .replace('{email}', email);
        }

        // Hide form and show success
        form.classList.add('hidden');
        const headerBlock = document.getElementById('order-header-block');
        if (headerBlock) headerBlock.classList.add('hidden');
        if (successView) {
          successView.classList.remove('hidden');
          successView.scrollIntoView({ behavior: 'smooth' });
        }

        try {
          localStorage.setItem('digishot_waitlist_acknowledgement', 'true');
        } catch (err) {}

      } catch (err) {
        resetVerification();
        if (errorMsg) {
          errorMsg.innerText = err.message || t.landingErrGeneral;
          errorMsg.classList.remove('hidden');
        }
      } finally {
        isSubmitting = false;
        syncSubmitState();
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', initOrderPage);
