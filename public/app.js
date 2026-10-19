import { I18N, renderTranslations } from './i18n.js';
import { VARIANTS, renderVariant, renderPricing } from './product.js';
import { setResponsiveImage } from './images.js';
import { createDialogManager } from './dialogs.js';
import { sound, triggerFlash } from './effects.js';
import { createWaitlist } from './waitlist.js';
import { initPreferences } from './preferences.js';
import { priceText } from './signup.js';

// App State
let currentLang = 'cz';
let currentCurrency = 'CZK';
let selectedVariant = 'blush';
const STORAGE_KEY_THEME = 'digishot_theme';
const STORAGE_KEY_LANG = 'digishot_lang';
const STORAGE_KEY_CURRENCY = 'digishot_currency';

function getStoredItem(key) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

function setStoredItem(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch (e) {}
}

const dialogs = createDialogManager({
  onEscape: dialog => {
    if (dialog.id === 'waitlist-modal') sound.playClick();
  }
});
const waitlist = createWaitlist({
  dialogs,
  getLanguage: () => currentLang,
  getVariant: () => selectedVariant,
  renderVariant: () => renderVariant(selectedVariant, currentLang)
});

function updateVariant(variantId) {
  selectedVariant = VARIANTS[variantId] ? variantId : 'blush';
  renderVariant(selectedVariant, currentLang);
}

function updatePricing() {
  renderPricing(currentCurrency);
  const step = document.getElementById('hero-step-3');
  if (step) step.innerText = priceText(I18N[currentLang].heroStep3, currentCurrency);
}

function updateLanguage(lang) {
  currentLang = I18N[lang] ? lang : 'cz';
  setStoredItem(STORAGE_KEY_LANG, currentLang);
  renderTranslations(currentLang);
  renderVariant(selectedVariant, currentLang);
  waitlist.render();
  updatePricing();
}

function init() {
  // Theme Toggle & Persistence
  const themeBtn = document.getElementById('theme-toggle');
  const themeMoon = document.getElementById('theme-moon');
  const themeSun = document.getElementById('theme-sun');
  function syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    if (isDark) {
      if (themeMoon) themeMoon.classList.remove('hidden');
      if (themeSun) themeSun.classList.add('hidden');
    } else {
      if (themeMoon) themeMoon.classList.add('hidden');
      if (themeSun) themeSun.classList.remove('hidden');
    }
  }
  function applyTheme(theme) {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    syncThemeIcons();
    setStoredItem(STORAGE_KEY_THEME, theme);
  }

  const savedTheme = getStoredItem(STORAGE_KEY_THEME);
  if (savedTheme === 'dark' || savedTheme === 'light') {
    applyTheme(savedTheme);
  } else {
    syncThemeIcons();
  }

  if (themeBtn) {
    themeBtn.addEventListener('click', function() {
      sound.playClick();
      const isDark = document.documentElement.classList.contains('dark');
      applyTheme(isDark ? 'light' : 'dark');
    });
  }

  // Currency Toggle & Persistence
  const btnCzk = document.getElementById('currency-czk');
  const btnEur = document.getElementById('currency-eur');
  function syncCurrencyUI(curr) {
    currentCurrency = curr;
    setStoredItem(STORAGE_KEY_CURRENCY, curr);
    if (btnCzk && btnEur) {
      if (curr === 'CZK') {
        btnCzk.className = 'currency-btn px-2.5 py-1 rounded-full font-bold transition-all cursor-pointer bg-[#A2B997] text-black shadow-sm';
        btnEur.className = 'currency-btn px-2.5 py-1 rounded-full font-bold transition-all cursor-pointer text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white';
      } else {
        btnEur.className = 'currency-btn px-2.5 py-1 rounded-full font-bold transition-all cursor-pointer bg-[#A2B997] text-black shadow-sm';
        btnCzk.className = 'currency-btn px-2.5 py-1 rounded-full font-bold transition-all cursor-pointer text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white';
      }
    }
    updatePricing();
  }
  if (btnCzk && btnEur) {
    btnCzk.addEventListener('click', function() {
      sound.playClick();
      syncCurrencyUI('CZK');
    });
    btnEur.addEventListener('click', function() {
      sound.playClick();
      syncCurrencyUI('EUR');
    });
  }

  // Language Dropdown
  const langBtn = document.getElementById('lang-menu-btn');
  const langMenu = document.getElementById('lang-dropdown-menu');
  const langArrow = document.getElementById('lang-arrow');
  if (langBtn && langMenu) {
    langBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      langMenu.classList.toggle('hidden');
      if (langArrow) langArrow.classList.toggle('rotate-180');
    });
    document.addEventListener('click', function(e) {
      if (!langMenu.contains(e.target) && !langBtn.contains(e.target)) {
        langMenu.classList.add('hidden');
        if (langArrow) langArrow.classList.remove('rotate-180');
      }
    });
  }
  document.querySelectorAll('.lang-option-btn').forEach(btn => {
    btn.addEventListener('click', function() {
      sound.playClick();
      const l = this.getAttribute('data-lang');
      updateLanguage(l);
      if (langMenu) langMenu.classList.add('hidden');
      if (langArrow) langArrow.classList.remove('rotate-180');
    });
  });

  // Mobile Language Toggle
  document.querySelectorAll('.mobile-lang-btn').forEach(btn => {
    btn.addEventListener('click', function() {
      sound.playClick();
      const l = this.getAttribute('data-lang');
      updateLanguage(l);
    });
  });

  // Mobile Menu Drawer
  const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
  const mobileMenu = document.getElementById('mobile-menu');
  const hamburgerIcon = document.getElementById('hamburger-icon');
  const closeMenuIcon = document.getElementById('close-menu-icon');
  if (mobileMenuToggle && mobileMenu) {
    mobileMenuToggle.addEventListener('click', function() {
      sound.playClick();
      mobileMenu.classList.toggle('hidden');
      if (hamburgerIcon) hamburgerIcon.classList.toggle('hidden');
      if (closeMenuIcon) closeMenuIcon.classList.toggle('hidden');
    });
    document.querySelectorAll('.mobile-nav-link').forEach(link => {
      link.addEventListener('click', function() {
        mobileMenu.classList.add('hidden');
        if (hamburgerIcon) hamburgerIcon.classList.remove('hidden');
        if (closeMenuIcon) closeMenuIcon.classList.add('hidden');
      });
    });
  }

  // Variant selection click handlers
  document.querySelectorAll('.variant-pill-btn, .variant-select-card, .modal-variant-btn, .mobile-bottom-dot').forEach(el => {
    el.addEventListener('click', function() {
      sound.playClick();
      const vId = this.getAttribute('data-variant');
      updateVariant(vId);
    });
  });

  // Camera Click Target
  const cameraTarget = document.getElementById('camera-click-target');
  if (cameraTarget) cameraTarget.addEventListener('click', triggerFlash);

  const lightboxModal = document.getElementById('lightbox-modal');
  const lightboxCloseBtn = document.getElementById('lightbox-close-btn');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxTitle = document.getElementById('lightbox-title');
  const { showDialog, hideDialog } = dialogs;
  function closeLightbox() {
    if (lightboxModal) hideDialog(lightboxModal);
  }

  // Gallery Lightbox Modal
  document.querySelectorAll('.gallery-card').forEach(card => {
    card.addEventListener('click', function() {
      sound.playClick();
      const img = this.getAttribute('data-img');
      const title = this.getAttribute('data-title');

      setResponsiveImage(lightboxImg, img);
      if (lightboxTitle) lightboxTitle.innerText = title;

      if (lightboxModal) {
        showDialog(lightboxModal, lightboxCloseBtn, this);
      }
    });
  });

  if (lightboxCloseBtn) {
    lightboxCloseBtn.addEventListener('click', function() {
      closeLightbox();
    });
  }
  if (lightboxModal) {
    lightboxModal.addEventListener('click', function(e) {
      if (e.target === lightboxModal) closeLightbox();
    });
  }

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && langMenu && !langMenu.classList.contains('hidden')) {
      langMenu.classList.add('hidden');
      if (langArrow) langArrow.classList.remove('rotate-180');
    }
  });

  // Back to top
  const backToTop = document.getElementById('back-to-top-btn');
  if (backToTop) {
    backToTop.addEventListener('click', function() {
      sound.playClick();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // Check existing VIP pass & restore preferences
  const existingPass = waitlist.getPass();
  if (existingPass?.variant && VARIANTS[existingPass.variant]) {
    selectedVariant = existingPass.variant;
  } else {
    selectedVariant = 'blush';
  }

  const savedLang = getStoredItem(STORAGE_KEY_LANG);
  if (savedLang === 'en' || savedLang === 'cz') {
    currentLang = savedLang;
  }

  const savedCurrency = getStoredItem(STORAGE_KEY_CURRENCY);
  if (savedCurrency === 'EUR' || savedCurrency === 'CZK') {
    syncCurrencyUI(savedCurrency);
  } else {
    updatePricing();
  }

  updateLanguage(currentLang);

  initPreferences({ onLanguage: updateLanguage, onCurrency: syncCurrencyUI });
  const mobileBar = document.getElementById('mobile-bottom-bar');
  const hero = document.getElementById('hero-waitlist-form');
  if (mobileBar && hero && typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(([entry]) => {
      mobileBar.dataset.visible = String(!entry.isIntersecting && entry.boundingClientRect.bottom < 0);
    }).observe(hero);
  }

  waitlist.init();
}

// Safe DOMContentLoaded wrapper (supports non-blocking defer/async execution)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
