import { I18N, renderTranslations } from './i18n.js';
import { VARIANTS, renderVariant, renderPricing } from './product.js';
import { setResponsiveImage } from './images.js';
import { createDialogManager } from './dialogs.js';
import { sound } from './effects.js';
import { createShop } from './shop.js';
import { getPreference, initPreferences } from './preferences.js';

// App State
let currentLang = 'cz';
let selectedVariant = 'blush';

const dialogs = createDialogManager();
const shop = createShop({ getLanguage: () => currentLang, getVariant: () => selectedVariant });

function updateVariant(variantId) {
  selectedVariant = VARIANTS[variantId] ? variantId : 'blush';
  renderVariant(selectedVariant);
  shop.render();
}

function updateLanguage(lang) {
  currentLang = Object.hasOwn(I18N, lang) ? lang : 'cz';
  renderTranslations(currentLang);
  renderVariant(selectedVariant);
  shop.render();
  renderPricing();
}

function init() {
  const theme = getPreference('digishot_theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.classList.toggle('dark', theme === 'dark');

  // Mobile Menu Drawer
  const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
  const mobileMenu = document.getElementById('mobile-menu');
  const hamburgerIcon = document.getElementById('hamburger-icon');
  const closeMenuIcon = document.getElementById('close-menu-icon');
  if (mobileMenuToggle && mobileMenu) {
    mobileMenuToggle.addEventListener('click', function() {
      sound.playClick();
      const open = !mobileMenu.classList.toggle('hidden');
      mobileMenuToggle.setAttribute('aria-expanded', String(open));
      if (hamburgerIcon) hamburgerIcon.classList.toggle('hidden', open);
      if (closeMenuIcon) closeMenuIcon.classList.toggle('hidden', !open);
    });
    document.querySelectorAll('.mobile-nav-link').forEach(link => {
      link.addEventListener('click', function() {
        mobileMenu.classList.add('hidden');
        mobileMenuToggle.setAttribute('aria-expanded', 'false');
        if (hamburgerIcon) hamburgerIcon.classList.remove('hidden');
        if (closeMenuIcon) closeMenuIcon.classList.add('hidden');
      });
    });
  }

  // Variant selection click handlers
  document.querySelectorAll('.variant-pill-btn, .variant-select-card, .mobile-bottom-dot').forEach(el => {
    el.addEventListener('click', function() {
      sound.playClick();
      const vId = this.getAttribute('data-variant');
      updateVariant(vId);
    });
  });

  const lightboxModal = document.getElementById('lightbox-modal');
  const lightboxCloseBtn = document.getElementById('lightbox-close-btn');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxTitle = document.getElementById('lightbox-title');
  const filmPreview = document.getElementById('film-preview');
  const gallery = document.querySelector('.home-gallery-grid');
  document.querySelectorAll('.home-film-frame:not([aria-hidden]) img').forEach((image, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gallery-card';
    button.dataset.frame = String(index + 1);
    button.setAttribute('aria-haspopup', 'dialog');
    button.append(image.cloneNode());
    gallery.append(button);
  });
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

      lightboxImg.hidden = !img;
      filmPreview.hidden = Boolean(img);
      if (img) {
        setResponsiveImage(lightboxImg, img);
        lightboxImg.alt = title;
      } else {
        filmPreview.src = this.querySelector('img').src;
        filmPreview.alt = title;
      }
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

  // Back to top
  const backToTop = document.getElementById('back-to-top-btn');
  if (backToTop) {
    backToTop.addEventListener('click', function() {
      sound.playClick();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  updateLanguage(getPreference('digishot_lang'));
  initPreferences({ onLanguage: updateLanguage });
  const mobileBar = document.getElementById('mobile-bottom-bar');
  const hero = document.getElementById('hero-purchase');
  if (mobileBar && hero && typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(([entry]) => {
      mobileBar.dataset.visible = String(!entry.isIntersecting && entry.boundingClientRect.bottom < 0);
    }).observe(hero);
  }

  shop.init();
}

// Safe DOMContentLoaded wrapper (supports non-blocking defer/async execution)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
