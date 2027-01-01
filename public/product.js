import { setResponsiveImage } from './images.js';

export const VARIANTS = {
  blush: {
    id: 'blush',
    name: 'DigiShot Blush',
    colorDot: '#FFB7C5',
    image: 'camera-pink'
  },
  white: {
    id: 'white',
    name: 'DigiShot Retro White',
    colorDot: '#E2E8F0',
    image: 'camera-white'
  },
  brown: {
    id: 'brown',
    name: 'DigiShot Classic',
    colorDot: '#8D4F28',
    image: 'camera-brown'
  },
  purple: {
    id: 'purple',
    name: 'DigiShot Purple',
    colorDot: '#9333EA',
    image: 'camera-purple'
  },
  black: {
    id: 'black',
    name: 'DigiShot Noir',
    colorDot: '#27272A',
    image: 'camera-black'
  }
};

export function deliveryLabel(language) {
  return language === 'en' ? 'Delivery in 3–5 working days from receipt of your order' : 'Doručení za 3–5 pracovních dnů od obdržení objednávky';
}

export function stockAnnouncement(settings, language) {
  const total = settings?.total_stock;
  if (!settings?.enabled || !Number.isInteger(total)) return '';
  if (total === 0) return language === 'en' ? 'Sold out' : 'Vyprodáno';
  const stock = language === 'en' ? `${total} in stock` : `Skladem ${total} ks`;
  return `${stock} · ${deliveryLabel(language)}`;
}

export function stockLabel(quantity, language) {
  if (!Number.isInteger(quantity)) return '';
  if (language === 'en') {
    if (quantity > 5) return 'More than 5 in stock';
    return quantity === 0 ? 'Out of stock' : `${quantity} in stock`;
  }
  if (quantity === 0) return 'Vyprodáno';
  if (quantity > 5) return 'Více než 5 kusů skladem';
  const unit = quantity === 1 ? 'kus' : quantity < 5 ? 'kusy' : 'kusů';
  return `${quantity} ${unit} skladem`;
}

export function renderVariant(variantId) {
  if (!VARIANTS[variantId]) variantId = 'blush';
  const v = VARIANTS[variantId];

  const cameraImg = document.getElementById('camera-render-img');
  if (cameraImg) {
    const picture = cameraImg.closest('picture');
    const changed = picture.dataset.image !== v.image;
    setResponsiveImage(cameraImg, v.image);
    cameraImg.alt = v.name;
    if (changed && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cameraImg.decode().then(() => {
        if (picture.dataset.image === v.image) {
          cameraImg.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
        }
      }, () => {});
    }
  }

  // Update Hero Color Pills Active State
  document.querySelectorAll('.variant-pill-btn').forEach(btn => {
    const isMatch = btn.getAttribute('data-variant') === variantId;
    btn.setAttribute('aria-pressed', String(isMatch));
    if (isMatch) {
      btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500 shadow-sm font-semibold scale-105 ring-2 ring-emerald-500/40';
    } else {
      btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-white/80 dark:bg-zinc-900/80 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-500';
    }
  });

  document.querySelectorAll('.variant-select-card').forEach(button => {
    const selected = button.dataset.variant === variantId;
    button.setAttribute('aria-pressed', String(selected));
    if (selected) document.getElementById('selected-color').textContent = button.textContent.trim();
  });

  // Update Modal Variant Buttons Active State
  document.querySelectorAll('.modal-variant-btn').forEach(btn => {
    const isMatch = btn.getAttribute('data-variant') === variantId;
    btn.setAttribute('aria-pressed', String(isMatch));
    if (isMatch) {
      btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-emerald-500/10 border-emerald-500 text-slate-900 dark:text-white font-bold shadow-sm';
    } else {
      btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-white dark:bg-white/5 border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white';
    }
  });

  // Update Mobile Sticky Bottom Dots Active State
  document.querySelectorAll('.mobile-bottom-dot').forEach(dot => {
    const isMatch = dot.getAttribute('data-variant') === variantId;
    dot.setAttribute('aria-pressed', String(isMatch));
    if (isMatch) {
      dot.className = 'mobile-bottom-dot w-7 h-7 rounded-full border-2 transition-all cursor-pointer border-emerald-500 scale-110 shadow-sm';
    } else {
      dot.className = 'mobile-bottom-dot w-7 h-7 rounded-full border-2 transition-all cursor-pointer border-transparent opacity-60';
    }
  });
}

let shopPriceCents = 149000;
export function setShopPrice(cents) { if (Number.isSafeInteger(cents) && cents > 0) shopPriceCents = cents; }

const LIST_PRICE_CENTS = 189000;

export function renderPricing() {
  const en = document.documentElement?.lang === 'en';
  const fmt = cents => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  const active = fmt(shopPriceCents);
  const saving = LIST_PRICE_CENTS - shopPriceCents;
  const save = saving > 0 ? `−${fmt(saving)}` : '';
  const note = saving > 0 ? `${en ? 'Later' : 'Později'} ${fmt(LIST_PRICE_CENTS)}` : '';

  for (const id of ['hero-discount-price', 'variant-active-price']) {
    const el = document.getElementById(id);
    if (el) el.innerText = active;
  }
  document.querySelectorAll('[data-price-save]').forEach(el => { el.textContent = save; el.hidden = !save; });
  document.querySelectorAll('[data-price-note]').forEach(el => { el.textContent = note; el.hidden = !note; });
}
