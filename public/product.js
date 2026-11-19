import { setResponsiveImage } from './images.js';

export const VARIANTS = {
  blush: {
    id: 'blush',
    name: 'DigiShot Blush',
    colorDot: '#FFB7C5',
    glowClass: 'glow-blush',
    glowColor: 'rgba(255, 112, 166, 0.45)',
    badgeText: 'BLUSH PINK EDITION',
    image: 'camera-pink',
    czDesc: 'Pastelově růžová & vanilkový krém. Vlajková loď a hit TikToku, perfektní k party outfitu a festivalovému třpytkovému líčení.',
    enDesc: 'Pastel Pink & Cream White. Flagship drop and TikTok favorite matching your party outfits and glitter makeup.'
  },
  white: {
    id: 'white',
    name: 'DigiShot Retro White',
    colorDot: '#E2E8F0',
    glowClass: 'glow-white',
    glowColor: 'rgba(255, 255, 255, 0.4)',
    badgeText: 'RETRO WHITE EDITION',
    image: 'camera-white',
    czDesc: 'Čistá křídově bílá evokující ikonické foťáky počátku milénia. Minimalismus v ryzí retro podobě.',
    enDesc: 'Clean chalk white celebrating the iconic digital cameras of the early 2000s. Pure lo-fi minimalism.'
  },
  brown: {
    id: 'brown',
    name: 'DigiShot Classic',
    colorDot: '#8D4F28',
    glowClass: 'glow-classic',
    glowColor: 'rgba(141, 79, 40, 0.45)',
    badgeText: 'VINTAGE CLASSIC EDITION',
    image: 'camera-brown',
    czDesc: 'Koňaková kůže & terakota. Nadčasová vintage estetika pro elegantní noční akce a stylové večírky.',
    enDesc: 'Cognac Leather & Terracotta. Timeless vintage vibe built for aesthetic night raves and stylish party nights.'
  },
  purple: {
    id: 'purple',
    name: 'DigiShot Purple',
    colorDot: '#9333EA',
    glowClass: 'glow-purple',
    glowColor: 'rgba(147, 51, 234, 0.45)',
    badgeText: 'DEEP PURPLE EDITION',
    image: 'camera-purple',
    czDesc: 'Sytě fialový odstín s noční klubovou aurou. Navrženo pro noční ravy, neonová světla a festivalový vibe.',
    enDesc: 'Deep electric purple with neon night vibes. Engineered for underground raves and festival lighting.'
  },
  black: {
    id: 'black',
    name: 'DigiShot Noir',
    colorDot: '#27272A',
    glowClass: 'glow-noir',
    glowColor: 'rgba(39, 39, 42, 0.5)',
    badgeText: 'CLASSIC NOIR EDITION',
    image: 'camera-black',
    czDesc: 'Matná černá & minimalistický industriální styl. Diskrétní společník na divoké klubové afterparty.',
    enDesc: 'Matte noir black & industrial stealth finish. Sleek, minimal, and party-proof companion for late-night afters.'
  }
};

export function renderVariant(variantId, lang) {
  if (!VARIANTS[variantId]) variantId = 'blush';
  const v = VARIANTS[variantId];

  // 1. Update Camera Render Image & Glow
  const cameraImg = document.getElementById('camera-render-img');
  setResponsiveImage(cameraImg, v.image);
  if (cameraImg) cameraImg.alt = v.name;
  const heroImg = document.getElementById('hero-camera-img');
  if (heroImg) {
    setResponsiveImage(heroImg, v.image);
    heroImg.alt = v.name;
    heroImg.sizes = '(max-width: 760px) 76vw, (min-width: 1382px) 760px, 55vw';
    heroImg.closest('picture')?.querySelectorAll('source').forEach(source => { source.sizes = heroImg.sizes; });
  }
  const ambientGlow = document.getElementById('camera-ambient-glow');
  if (ambientGlow) {
    ambientGlow.className = `absolute w-[300px] h-[300px] sm:w-[420px] sm:h-[420px] rounded-full filter blur-3xl -z-10 pointer-events-none transition-colors duration-700 animate-pulse-glow ${v.glowClass}`;
    ambientGlow.style.backgroundColor = v.glowColor;
  }
  const badgeDot = document.getElementById('camera-badge-dot');
  if (badgeDot) badgeDot.style.backgroundColor = v.colorDot;
  const badgeText = document.getElementById('camera-badge-text');
  if (badgeText) badgeText.innerText = v.badgeText;

  // 2. Update Variant Details in Right Column
  const displayTitle = document.getElementById('variant-display-title');
  if (displayTitle) displayTitle.innerText = v.name;
  const displayDesc = document.getElementById('variant-display-desc');
  if (displayDesc) displayDesc.innerText = lang === 'en' ? v.enDesc : v.czDesc;

  // 3. Update Hero Color Pills Active State
  document.querySelectorAll('.variant-pill-btn').forEach(btn => {
    const isMatch = btn.getAttribute('data-variant') === variantId;
    btn.setAttribute('aria-pressed', String(isMatch));
    if (isMatch) {
      btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500 shadow-sm font-semibold scale-105 ring-2 ring-emerald-500/40';
    } else {
      btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-white/80 dark:bg-zinc-900/80 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-500';
    }
  });

  // 4. Update Variants Selector Grid Cards Active State
  document.querySelectorAll('.variant-select-card').forEach(card => {
    const isMatch = card.getAttribute('data-variant') === variantId;
    card.setAttribute('aria-pressed', String(isMatch));
    const check = card.querySelector('.active-check');
    if (isMatch) {
      card.className = 'variant-select-card p-3 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer bg-emerald-500/10 border-emerald-500 shadow-sm ring-1 ring-emerald-500';
      if (check) check.classList.remove('hidden');
    } else {
      card.className = 'variant-select-card p-3 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer bg-white dark:bg-white/5 border-black/10 dark:border-white/10 hover:border-black/20 dark:hover:border-white/20 text-slate-600 dark:text-slate-400';
      if (check) check.classList.add('hidden');
    }
  });

  // 5. Update Modal Variant Buttons Active State
  document.querySelectorAll('.modal-variant-btn').forEach(btn => {
    const isMatch = btn.getAttribute('data-variant') === variantId;
    btn.setAttribute('aria-pressed', String(isMatch));
    if (isMatch) {
      btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-emerald-500/10 border-emerald-500 text-slate-900 dark:text-white font-bold shadow-sm';
    } else {
      btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-white dark:bg-white/5 border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white';
    }
  });

  // 6. Update Mobile Sticky Bottom Dots Active State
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

export function renderPricing(currency) {
  const crossed = '';
  const active = new Intl.NumberFormat(currency === 'EUR' ? 'en-GB' : 'cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: shopPriceCents % 100 ? 2 : 0 }).format(shopPriceCents / 100);

  const heroReg = document.getElementById('hero-regular-price');
  if (heroReg) heroReg.innerText = crossed;
  const heroDisc = document.getElementById('hero-discount-price');
  if (heroDisc) heroDisc.innerText = active;

  const varCross = document.getElementById('variant-crossed-price');
  if (varCross) varCross.innerText = crossed;
  const varAct = document.getElementById('variant-active-price');
  if (varAct) varAct.innerText = active;
}
