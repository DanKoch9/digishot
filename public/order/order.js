import { VARIANTS } from '../product.js';
import { IMAGE_ASSETS, setResponsiveImage } from '../images.js';
import { sound, triggerFlash, fireConfetti } from '../effects.js';

let selectedVariant = 'blush';
let turnstileToken = '';
let turnstileWidgetId = null;
let isSubmitting = false;

function initOrderPage() {
  // 1. Sync theme from localStorage
  const savedTheme = localStorage.getItem('digishot_theme');
  if (savedTheme === 'dark') {
    document.documentElement.classList.add('dark');
  } else if (savedTheme === 'light') {
    document.documentElement.classList.remove('dark');
  }
  syncThemeIcons();

  const themeBtn = document.getElementById('order-theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      sound.playClick();
      const isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem('digishot_theme', isDark ? 'dark' : 'light');
      syncThemeIcons();
    });
  }

  function syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    const moon = document.getElementById('theme-moon');
    const sun = document.getElementById('theme-sun');
    if (moon) moon.classList.toggle('hidden', !isDark);
    if (sun) sun.classList.toggle('hidden', isDark);
  }

  // 2. Prefill email from URL search params
  const urlParams = new URLSearchParams(window.location.search);
  const emailParam = urlParams.get('email');
  const emailInput = document.getElementById('order-email-input');
  if (emailInput && emailParam) {
    emailInput.value = emailParam.trim();
  }

  // 3. Variant selection
  function updateSelectedVariant(variantId) {
    if (!VARIANTS[variantId]) variantId = 'blush';
    selectedVariant = variantId;
    const variantData = VARIANTS[variantId];

    // Update active state of selector buttons
    document.querySelectorAll('.order-variant-btn').forEach(btn => {
      const v = btn.getAttribute('data-variant');
      if (v === variantId) {
        btn.classList.add('ring-2', 'ring-emerald-500', 'border-transparent', 'bg-emerald-500/10', 'font-bold');
        btn.classList.remove('border-black/10', 'dark:border-white/10');
      } else {
        btn.classList.remove('ring-2', 'ring-emerald-500', 'border-transparent', 'bg-emerald-500/10', 'font-bold');
        btn.classList.add('border-black/10', 'dark:border-white/10');
      }
    });

    // Update camera picture
    const picture = document.getElementById('order-camera-picture');
    if (picture) {
      setResponsiveImage(picture, variantData.image, {
        className: 'w-full h-full object-contain relative z-10 transition-transform duration-300 drop-shadow-[0_20px_35px_rgba(0,0,0,0.25)] dark:drop-shadow-[0_25px_45px_rgba(0,0,0,0.7)] group-hover:scale-105',
        lazy: false,
        alt: variantData.name
      });
    }

    // Update text labels
    const nameEl = document.getElementById('order-variant-name');
    if (nameEl) nameEl.innerText = variantData.name;
    const descEl = document.getElementById('order-variant-desc');
    if (descEl) descEl.innerText = variantData.czDesc;
    const badgeEl = document.getElementById('order-variant-badge');
    if (badgeEl) badgeEl.innerText = variantData.badgeText;

    // Update glow backdrop
    const glowEl = document.getElementById('order-camera-glow');
    if (glowEl) {
      glowEl.className = `absolute inset-4 rounded-full blur-3xl opacity-60 animate-pulse-glow pointer-events-none transition-colors duration-500 ${variantData.glowClass}`;
    }
  }

  document.querySelectorAll('.order-variant-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      sound.playClick();
      updateSelectedVariant(btn.getAttribute('data-variant'));
    });
  });

  // Default selection
  updateSelectedVariant('blush');

  // Flash test on camera click
  const cameraContainer = document.getElementById('order-camera-interactive');
  if (cameraContainer) {
    cameraContainer.addEventListener('click', triggerFlash);
  }

  // 4. Cloudflare Turnstile setup
  const submitBtn = document.getElementById('order-submit-btn');
  const statusEl = document.getElementById('order-turnstile-status');
  const retryBtn = document.getElementById('order-turnstile-retry');

  function syncSubmitState() {
    if (submitBtn) {
      submitBtn.disabled = isSubmitting || !turnstileToken;
    }
  }

  async function initTurnstile() {
    try {
      if (statusEl) statusEl.innerText = 'Načítám bezpečnostní ověření…';
      const configRes = await fetch('/api/waitlist/config', {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(10000)
      }).catch(() => null);

      if (!configRes || !configRes.ok) throw new Error('CONFIG_ERROR');
      const config = await configRes.json();
      if (!config.sitekey) throw new Error('NO_SITEKEY');

      // Load script if not loaded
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
        action: 'order_signup',
        language: 'cs',
        theme: 'auto',
        size: 'flexible',
        callback: token => {
          turnstileToken = token;
          if (statusEl) statusEl.innerText = 'Ověření proběhlo úspěšně ✓';
          if (retryBtn) retryBtn.classList.add('hidden');
          syncSubmitState();
        },
        'expired-callback': () => {
          turnstileToken = '';
          if (statusEl) statusEl.innerText = 'Platnost ověření vypršela. Zkuste to prosím znovu.';
          if (retryBtn) retryBtn.classList.remove('hidden');
          syncSubmitState();
        },
        'error-callback': () => {
          turnstileToken = '';
          if (statusEl) statusEl.innerText = 'Chyba bezpečnostního ověření.';
          if (retryBtn) retryBtn.classList.remove('hidden');
          syncSubmitState();
        }
      });
    } catch (err) {
      if (statusEl) statusEl.innerText = 'Bezpečnostní ověření se nepodařilo načíst.';
      if (retryBtn) retryBtn.classList.remove('hidden');
      // In local dev without strict Turnstile, fallback allow submit
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        turnstileToken = '1x0000000000000000000000000000000AA';
        syncSubmitState();
      }
    }
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      if (turnstileWidgetId && window.turnstile) {
        window.turnstile.reset(turnstileWidgetId);
      } else {
        initTurnstile();
      }
    });
  }

  initTurnstile();

  // 5. Form submission
  const orderForm = document.getElementById('order-reservation-form');
  const errorMsg = document.getElementById('order-error-msg');
  const successView = document.getElementById('order-success-view');

  if (orderForm) {
    orderForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (isSubmitting) return;

      const email = (emailInput?.value || '').trim();
      const name = (document.getElementById('order-name-input')?.value || '').trim();
      const phone = (document.getElementById('order-phone-input')?.value || '').trim();

      if (!email) {
        if (errorMsg) {
          errorMsg.innerText = 'Vyplňte prosím platný e-mail.';
          errorMsg.classList.remove('hidden');
        }
        return;
      }

      if (!turnstileToken) {
        if (errorMsg) {
          errorMsg.innerText = 'Nejprve prosím dokončete bezpečnostní ověření níže.';
          errorMsg.classList.remove('hidden');
        }
        return;
      }

      isSubmitting = true;
      if (errorMsg) errorMsg.classList.add('hidden');
      if (submitBtn) {
        submitBtn.disabled = true;
        const btnText = document.getElementById('order-submit-btn-text');
        if (btnText) btnText.innerText = 'Odesílám rezervaci…';
      }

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
          const msg = data.error || (res.status === 429
            ? 'Příliš mnoho pokusů. Zkuste to prosím za minutu.'
            : 'Chyba při odesílání rezervace. Zkuste to prosím znovu.');
          throw new Error(msg);
        }

        // Success!
        sound.playShutter();
        fireConfetti();

        // Update success card details
        const succVariant = document.getElementById('order-success-variant');
        if (succVariant) succVariant.innerText = VARIANTS[selectedVariant]?.name || selectedVariant;
        const succEmail = document.getElementById('order-success-email');
        if (succEmail) succEmail.innerText = email;

        // Hide form and show success
        orderForm.classList.add('hidden');
        if (successView) {
          successView.classList.remove('hidden');
          successView.scrollIntoView({ behavior: 'smooth' });
        }

        // Store acknowledgment
        try {
          localStorage.setItem('digishot_waitlist_acknowledgement', 'true');
        } catch (e) {}

      } catch (err) {
        if (errorMsg) {
          errorMsg.innerText = err.message || 'Chyba při odesílání rezervace.';
          errorMsg.classList.remove('hidden');
        }
        if (turnstileWidgetId && window.turnstile) {
          turnstileToken = '';
          try { window.turnstile.reset(turnstileWidgetId); } catch (e) {}
        }
      } finally {
        isSubmitting = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          const btnText = document.getElementById('order-submit-btn-text');
          if (btnText) btnText.innerText = 'Dokončit rezervaci se slevou 20 % →';
        }
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', initOrderPage);
