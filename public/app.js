/**
 * DigiShot Rebuild — Pure Y2K Retro Camera Web Application Controller
 * Lightweight, zero-dependency controller with Web Audio API synthesis & i18n
 */
(function() {
  'use strict';

  // --- 1. Sound Synthesizer via Web Audio API ---
  class SoundSynth {
    constructor() {
      this.ctx = null;
      this.shutterBuffer = null;
    }
    getContext() {
      if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
        const AC = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    playShutter() {
      try {
        const ctx = this.getContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        if (!this.shutterBuffer) {
          const len = Math.floor(ctx.sampleRate * 0.05);
          const b = ctx.createBuffer(1, len, ctx.sampleRate);
          const d = b.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.2));
          this.shutterBuffer = b;
        }
        const n = ctx.createBufferSource();
        n.buffer = this.shutterBuffer;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.setValueAtTime(1400, now);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.7, now);
        g.gain.exponentialRampToValueAtTime(0.01, now + 0.05);
        n.connect(f);
        f.connect(g);
        g.connect(ctx.destination);
        n.start(now);
      } catch (e) {}
    }
    playFlashCharge() {
      try {
        const ctx = this.getContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1200, now);
        osc.frequency.exponentialRampToValueAtTime(5200, now + 0.4);
        g.gain.setValueAtTime(0.01, now);
        g.gain.linearRampToValueAtTime(0.12, now + 0.3);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.45);
      } catch (e) {}
    }
    playClick() {
      try {
        const ctx = this.getContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1200, now);
        osc.frequency.exponentialRampToValueAtTime(400, now + 0.02);
        g.gain.setValueAtTime(0.1, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.03);
      } catch (e) {}
    }
  }
  const sound = new SoundSynth();

  // --- 2. Confetti Particle Canvas Generator ---
  let confettiRafId = null;
  function fireConfetti() {
    if (confettiRafId) {
      cancelAnimationFrame(confettiRafId);
      confettiRafId = null;
    }
    const c = document.getElementById('confetti-canvas');
    if (!c) return;
    const ctx = c.getContext('2d');
    c.width = window.innerWidth;
    c.height = window.innerHeight;
    const particles = [];
    const colors = ['#A2B997', '#FF70A6', '#70EEFF', '#FFFFFF', '#FCD34D'];
    for (let i = 0; i < 90; i++) {
      particles.push({
        x: c.width / 2,
        y: c.height * 0.55,
        vx: (Math.random() - 0.5) * 14,
        vy: (Math.random() - 0.8) * 16,
        size: Math.random() * 8 + 4,
        color: colors[Math.floor(Math.random() * colors.length)],
        rotation: Math.random() * 360,
        vRot: (Math.random() - 0.5) * 10,
        opacity: 1
      });
    }
    let frames = 0;
    function render() {
      ctx.clearRect(0, 0, c.width, c.height);
      particles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.35;
        p.rotation += p.vRot;
        p.opacity -= 0.012;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.opacity);
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      });
      frames++;
      if (frames < 90) {
        confettiRafId = requestAnimationFrame(render);
      } else {
        ctx.clearRect(0, 0, c.width, c.height);
        confettiRafId = null;
      }
    }
    confettiRafId = requestAnimationFrame(render);
  }

  // --- 3. Variant Definitions ---
  // BEGIN GENERATED IMAGE ASSETS (python3 scripts/optimize_images.py)
  const IMAGE_ASSETS = {
    "camera-pink": {
      "src": "assets/cameras/640/camera-pink.webp",
      "avif": "assets/cameras/320/camera-pink.avif 320w, assets/cameras/640/camera-pink.avif 640w, assets/cameras/camera-pink.avif 928w",
      "webp": "assets/cameras/320/camera-pink.webp 320w, assets/cameras/640/camera-pink.webp 640w, assets/cameras/camera-pink.webp 928w",
      "sizes": "(min-width: 1120px) 440px, (min-width: 1024px) calc(50vw - 120px), (min-width: 640px) 440px, (min-width: 480px) 400px, calc(100vw - 80px)",
      "width": 928,
      "height": 928
    },
    "camera-white": {
      "src": "assets/cameras/640/camera-white.webp",
      "avif": "assets/cameras/320/camera-white.avif 320w, assets/cameras/640/camera-white.avif 640w, assets/cameras/camera-white.avif 928w",
      "webp": "assets/cameras/320/camera-white.webp 320w, assets/cameras/640/camera-white.webp 640w, assets/cameras/camera-white.webp 928w",
      "sizes": "(min-width: 1120px) 440px, (min-width: 1024px) calc(50vw - 120px), (min-width: 640px) 440px, (min-width: 480px) 400px, calc(100vw - 80px)",
      "width": 928,
      "height": 928
    },
    "camera-brown": {
      "src": "assets/cameras/640/camera-brown.webp",
      "avif": "assets/cameras/320/camera-brown.avif 320w, assets/cameras/640/camera-brown.avif 640w, assets/cameras/camera-brown.avif 928w",
      "webp": "assets/cameras/320/camera-brown.webp 320w, assets/cameras/640/camera-brown.webp 640w, assets/cameras/camera-brown.webp 928w",
      "sizes": "(min-width: 1120px) 440px, (min-width: 1024px) calc(50vw - 120px), (min-width: 640px) 440px, (min-width: 480px) 400px, calc(100vw - 80px)",
      "width": 928,
      "height": 928
    },
    "camera-purple": {
      "src": "assets/cameras/640/camera-purple.webp",
      "avif": "assets/cameras/320/camera-purple.avif 320w, assets/cameras/640/camera-purple.avif 640w, assets/cameras/camera-purple.avif 928w",
      "webp": "assets/cameras/320/camera-purple.webp 320w, assets/cameras/640/camera-purple.webp 640w, assets/cameras/camera-purple.webp 928w",
      "sizes": "(min-width: 1120px) 440px, (min-width: 1024px) calc(50vw - 120px), (min-width: 640px) 440px, (min-width: 480px) 400px, calc(100vw - 80px)",
      "width": 928,
      "height": 928
    },
    "camera-black": {
      "src": "assets/cameras/640/camera-black.webp",
      "avif": "assets/cameras/320/camera-black.avif 320w, assets/cameras/640/camera-black.avif 640w, assets/cameras/camera-black.avif 928w",
      "webp": "assets/cameras/320/camera-black.webp 320w, assets/cameras/640/camera-black.webp 640w, assets/cameras/camera-black.webp 928w",
      "sizes": "(min-width: 1120px) 440px, (min-width: 1024px) calc(50vw - 120px), (min-width: 640px) 440px, (min-width: 480px) 400px, calc(100vw - 80px)",
      "width": 928,
      "height": 928
    },
    "shot1-card": {
      "src": "assets/gallery/thumbnails/640/shot1.webp",
      "avif": "assets/gallery/thumbnails/320/shot1.avif 320w, assets/gallery/thumbnails/640/shot1.avif 640w, assets/gallery/thumbnails/960/shot1.avif 960w",
      "webp": "assets/gallery/thumbnails/320/shot1.webp 320w, assets/gallery/thumbnails/640/shot1.webp 640w, assets/gallery/thumbnails/960/shot1.webp 960w",
      "sizes": "(min-width: 1280px) 286px, (min-width: 1024px) calc(25vw - 34px), (min-width: 768px) calc(25vw - 27px), (min-width: 640px) calc(50vw - 34px), calc(50vw - 22px)",
      "width": 960,
      "height": 1280
    },
    "shot1-lightbox": {
      "src": "assets/gallery/800/shot1.webp",
      "avif": "assets/gallery/800/shot1.avif 800w, assets/gallery/shot1.avif 1600w",
      "webp": "assets/gallery/800/shot1.webp 800w, assets/gallery/shot1.webp 1600w",
      "sizes": "(min-width: 640px) min(848px, calc(100vw - 112px), 93.333vh), min(calc(100vw - 64px), 93.333vh)",
      "width": 1600,
      "height": 1200
    },
    "shot2-card": {
      "src": "assets/gallery/thumbnails/640/shot2.webp",
      "avif": "assets/gallery/thumbnails/320/shot2.avif 320w, assets/gallery/thumbnails/640/shot2.avif 640w, assets/gallery/thumbnails/960/shot2.avif 960w",
      "webp": "assets/gallery/thumbnails/320/shot2.webp 320w, assets/gallery/thumbnails/640/shot2.webp 640w, assets/gallery/thumbnails/960/shot2.webp 960w",
      "sizes": "(min-width: 1280px) 286px, (min-width: 1024px) calc(25vw - 34px), (min-width: 768px) calc(25vw - 27px), (min-width: 640px) calc(50vw - 34px), calc(50vw - 22px)",
      "width": 960,
      "height": 1280
    },
    "shot2-lightbox": {
      "src": "assets/gallery/800/shot2.webp",
      "avif": "assets/gallery/800/shot2.avif 800w, assets/gallery/shot2.avif 1600w",
      "webp": "assets/gallery/800/shot2.webp 800w, assets/gallery/shot2.webp 1600w",
      "sizes": "(min-width: 640px) min(848px, calc(100vw - 112px), 93.333vh), min(calc(100vw - 64px), 93.333vh)",
      "width": 1600,
      "height": 1200
    },
    "shot3-card": {
      "src": "assets/gallery/thumbnails/640/shot3.webp",
      "avif": "assets/gallery/thumbnails/320/shot3.avif 320w, assets/gallery/thumbnails/640/shot3.avif 640w, assets/gallery/thumbnails/960/shot3.avif 960w",
      "webp": "assets/gallery/thumbnails/320/shot3.webp 320w, assets/gallery/thumbnails/640/shot3.webp 640w, assets/gallery/thumbnails/960/shot3.webp 960w",
      "sizes": "(min-width: 1280px) 286px, (min-width: 1024px) calc(25vw - 34px), (min-width: 768px) calc(25vw - 27px), (min-width: 640px) calc(50vw - 34px), calc(50vw - 22px)",
      "width": 960,
      "height": 1280
    },
    "shot3-lightbox": {
      "src": "assets/gallery/800/shot3.webp",
      "avif": "assets/gallery/800/shot3.avif 800w, assets/gallery/shot3.avif 1600w",
      "webp": "assets/gallery/800/shot3.webp 800w, assets/gallery/shot3.webp 1600w",
      "sizes": "(min-width: 640px) min(848px, calc(100vw - 112px), 93.333vh), min(calc(100vw - 64px), 93.333vh)",
      "width": 1600,
      "height": 1200
    },
    "shot4-card": {
      "src": "assets/gallery/thumbnails/640/shot4.webp",
      "avif": "assets/gallery/thumbnails/320/shot4.avif 320w, assets/gallery/thumbnails/640/shot4.avif 640w, assets/gallery/thumbnails/960/shot4.avif 960w",
      "webp": "assets/gallery/thumbnails/320/shot4.webp 320w, assets/gallery/thumbnails/640/shot4.webp 640w, assets/gallery/thumbnails/960/shot4.webp 960w",
      "sizes": "(min-width: 1280px) 286px, (min-width: 1024px) calc(25vw - 34px), (min-width: 768px) calc(25vw - 27px), (min-width: 640px) calc(50vw - 34px), calc(50vw - 22px)",
      "width": 960,
      "height": 1280
    },
    "shot4-lightbox": {
      "src": "assets/gallery/800/shot4.webp",
      "avif": "assets/gallery/800/shot4.avif 800w, assets/gallery/shot4.avif 1600w",
      "webp": "assets/gallery/800/shot4.webp 800w, assets/gallery/shot4.webp 1600w",
      "sizes": "(min-width: 640px) min(848px, calc(100vw - 112px), 93.333vh), min(calc(100vw - 64px), 93.333vh)",
      "width": 1600,
      "height": 1200
    }
  };
  // END GENERATED IMAGE ASSETS

  function setResponsiveImage(image, assetKey) {
    const asset = IMAGE_ASSETS[assetKey];
    if (!image || !asset) return;
    const picture = image.closest('picture');
    if (!picture || picture.dataset.image === assetKey) return;
    image.sizes = asset.sizes;
    picture.querySelectorAll('source').forEach(source => {
      source.sizes = asset.sizes;
      source.srcset = source.type === 'image/avif' ? asset.avif : asset.webp;
    });
    image.width = asset.width;
    image.height = asset.height;
    image.srcset = asset.webp;
    image.src = asset.src;
    picture.dataset.image = assetKey;
  }

  const VARIANTS = {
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

  // App State
  let currentLang = 'cz';
  let currentCurrency = 'CZK';
  let selectedVariant = 'blush';
  const DROP_CAPACITY = 75;
  let numberOfSignups = 0;
  const STORAGE_KEY_PASS = 'digishot_vip_pass';
  const STORAGE_KEY_COUNT = 'digishot_total_signups';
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

  // --- VIP LocalStorage & Drop Count Helpers ---
  function getUserVipPass() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PASS);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function setUserVipPass(passData) {
    try {
      localStorage.setItem(STORAGE_KEY_PASS, JSON.stringify(passData));
    } catch (e) {}
  }

  function getRemainingSpots(count = numberOfSignups) {
    return Math.max(0, DROP_CAPACITY - (count || 0));
  }

  function formatRemainingText(count = numberOfSignups, lang = currentLang) {
    const x = getRemainingSpots(count);
    if (lang === 'en') {
      if (x === 0) return '0 spots remaining (Drop capacity reached)';
      if (x === 1) return '1 spot remaining until drop';
      return `${x} spots remaining until drop`;
    } else {
      if (x === 0) return '0 lidí (kapacita dropu naplněna)';
      return `zbývá ${x} lidí do dropu`;
    }
  }

  function formatMobileRemainingText(count = numberOfSignups, lang = currentLang) {
    const x = getRemainingSpots(count);
    if (lang === 'en') {
      return `${x} spots left`;
    } else {
      return `zbývá ${x} lidí`;
    }
  }

  function updateRemainingUI() {
    const remainingText = formatRemainingText(numberOfSignups, currentLang);
    const mobileText = formatMobileRemainingText(numberOfSignups, currentLang);

    const heroSpots = document.getElementById('hero-remaining-drop-spots');
    if (heroSpots) heroSpots.innerText = remainingText;

    const modalSpots = document.getElementById('modal-remaining-spots');
    if (modalSpots) modalSpots.innerText = remainingText;

    const heroSuccessSpots = document.getElementById('hero-success-remaining-spots');
    if (heroSuccessSpots) heroSuccessSpots.innerText = remainingText;

    const mobileSpots = document.getElementById('mobile-remaining-spots');
    if (mobileSpots) mobileSpots.innerText = mobileText;
  }

  function applyUserVipPass(pass) {
    if (!pass) return;

    const title = document.getElementById('modal-success-title');
    const subtitle = document.getElementById('modal-success-subtitle');
    const text = I18N[currentLang];
    if (title) title.innerText = pass.alreadyRegistered ? text.modalAlreadyRegisteredTitle : text.modalSuccessTitle;
    if (subtitle) subtitle.innerText = pass.alreadyRegistered ? text.modalAlreadyRegisteredSubtitle : text.modalSuccessSubtitle;

    const passNumStr = String(pass.passNumber || '--');
    const modalBadge = document.getElementById('modal-vip-badge-num');
    if (modalBadge) modalBadge.innerText = passNumStr;
    const modalNum = document.getElementById('modal-vip-number');
    if (modalNum) modalNum.innerText = passNumStr;

    const heroBadge = document.getElementById('hero-vip-badge-num');
    if (heroBadge) heroBadge.innerText = passNumStr;
    const heroNum = document.getElementById('hero-vip-pass-num');
    if (heroNum) heroNum.innerText = passNumStr;

    const variantTitle = pass.variantName || (VARIANTS[pass.variant] ? VARIANTS[pass.variant].name : 'DigiShot Blush');
    const modalVar = document.getElementById('modal-confirmed-variant');
    if (modalVar) modalVar.innerText = variantTitle;
    const heroVar = document.getElementById('hero-success-edition-name');
    if (heroVar) heroVar.innerText = variantTitle;

    // On main page: hide signup form, display user's VIP access card
    const heroForm = document.getElementById('hero-waitlist-form');
    const heroSuccess = document.getElementById('hero-success-card');
    if (heroForm) heroForm.classList.add('hidden');
    if (heroSuccess) heroSuccess.classList.remove('hidden');

    // In modal: hide signup form, show VIP card
    const modalForm = document.getElementById('modal-waitlist-form');
    const modalSuccess = document.getElementById('modal-success-view');
    if (modalForm) modalForm.classList.add('hidden');
    if (modalSuccess) modalSuccess.classList.remove('hidden');

    // Update CTA buttons
    document.querySelectorAll('.btn-order-label').forEach(el => {
      el.innerText = currentLang === 'en' ? 'My VIP Pass ★' : 'Můj VIP Pass ★';
    });
    const vResLabel = document.getElementById('variant-reserve-btn-label');
    if (vResLabel) {
      vResLabel.innerText = currentLang === 'en' ? `VIP Pass #${passNumStr} Active ✓` : `VIP Pass #${passNumStr} aktivní ✓`;
    }
  }

  async function loadInitialCount() {
    try {
      const res = await fetch('/api/waitlist');
      if (!res.ok) throw new Error('API_ERROR');
      const data = await res.json();
      const total = data.stats?.totalSignups;
      if (!Number.isSafeInteger(total) || total < 0) throw new Error('API_ERROR');
      numberOfSignups = total;
      setStoredItem(STORAGE_KEY_COUNT, numberOfSignups.toString());
    } catch (e) {
      const savedCount = parseInt(getStoredItem(STORAGE_KEY_COUNT) || '0', 10);
      if (Number.isSafeInteger(savedCount) && savedCount >= 0) {
        numberOfSignups = savedCount;
      }
    }

    updateRemainingUI();
  }

  // --- 4. Translations Dictionary ---
  const I18N = {
    cz: {
      announcement: '✦ DROP #1 SE PŘIPRAVUJE — LIMITOVANÁ SÉRIE 75 KUSŮ ✦',
      navVariants: 'Barevné edice',
      navGallery: 'Galerie fotek',
      navCta: 'Waitlist Drop →',
      heroBadge: '⚡ DROP #1: SLEVA 20 % PRO WAITLIST',
      heroTitle: 'Žádný displej. Čistá párty.',
      heroSubtitle: 'Zapiš se na waitlist a získej VIP kód na 20% slevu pro nadcházející Drop #1.',
      heroChooseColor: 'Vyber si barvu pro rezervaci:',
      heroEmailPlaceholder: 'Tvůj e-mail pro slevový kód...',
      heroSubmitBtn: 'Získat kód (-20 %) ✦',
      heroSuccessReserved: '✓ Místo v Dropu #1 rezervováno pro edici:',
      heroSuccessCode: 'Tvůj kód na 20% slevu:',
      heroSuccessNote: 'Místo v Dropu #1 máš bezpečně rezervované. Kód DROP20 platí po spuštění dropu.',
      passNumberLabel: 'Číslo passu:',
      editionLabel: 'Rezervovaná edice:',
      vipDiscountLabel: 'VIP Sleva:',
      dropStatusLabel: 'Stav dropu:',
      mobileRemainingLabel: 'LIMITOVANÁ SÉRIE',
      myVipPass: 'Můj VIP Pass ★',
      variantsTag: '5 IKONICKÝCH EDIC',
      variantsHeading: 'Vyber si barvu pro nadcházející drop',
      variantsSubheading: 'Všechny varianty sdílejí legendární retro CCD senzor s drsným bleskem a okamžitým USB-C propojením s mobilem.',
      variantsSelectColor: 'Zvolit barvu:',
      variantsReserveBtn: 'Zarezervovat v dropu #1 (sleva -20 %)',
      specNoScreenTitle: 'ŽÁDNÝ DISPLEJ',
      specNoScreenDesc: 'Už žádné nekonečné přefocování ani zírání do obrazovky. Vyfoť to a užívej si večírek naplno.',
      specFlashTitle: 'SILNÝ VINTAGE XENON BLESK',
      specFlashDesc: 'Ostrý blesk s charakteristickým glow efektem, který okamžitě promění každou noční fotku v ikonický záběr.',
      specUsbTitle: 'BLESKOVÝ USB-C PŘENOS',
      specUsbDesc: 'Ráno po party zapoj kabel přímo do iPhonu nebo Androidu a všechny fotky máš během 5 vteřin v galerii.',
      boxTitle: 'Co najdeš v balení:',
      boxItems: [
        'DigiShot retro fotoaparát',
        'MicroSD paměťová karta 4 GB (až 1 500 fotek v balení)',
        'USB-C kabel pro okamžitý přenos do mobilu i nabíjení',
        'Nastavitelný řemínek na ruku'
      ],
      galleryTag: 'SHOT ON DIGISHOT',
      galleryHeading: 'Žádný displej. Žádné filtry. Čistá nostalgie.',
      gallerySubheading: 'Reálné momenty pořízené přímo fotoaparátem DigiShot.',
      footerTagline: 'Tajemství noci zachycené v retro stylu. Žádné displeje, žádné přetvářky.',
      footerNewsletterTitle: 'Chceš vědět o tajných festivalových dropech?',
      footerNewsletterDesc: 'Zadej svůj e-mail a přidej se na VIP waitlist s 20% slevou na Drop #1.',
      footerSubscribeBtn: 'Odebírat',
      footerCopyright: '© 2026 DigiShot. Všechna práva vyhrazena. Navrženo pro party generaci.',
      modalTitle: 'VIP Rezervace do Dropu #1',
      modalSubtitle: 'Drop #1 se připravuje — limitovaná série 75 kusů. Zaregistruj se a získej přednostní nákupní přístup a slevu 20 %.',
      modalSelectVariant: 'Vyber preferovanou edici pro drop:',
      modalPerksTitle: '★ VÝHODY PRO ČLENY VIP WAITLISTU:',
      modalPerk1: '2 hodiny přednostní přístup k nákupu před veřejným spuštěním',
      modalPerk2: 'Garantovaný slevový kód na 20% slevu (kód DROP20)',
      modalPerk3: 'Rezervace vybrané barvy (5 ikonických edic)',
      modalSubmitBtn: 'Získat přednostní přístup k dropu (sleva -20 %)',
      modalSuccessTitle: 'Místo na VIP Waitlistu je tvoje! 🎉',
      modalSuccessSubtitle: 'Skvělé! Úspěšně jsme tě zařadili na seznam přednostních nákupčích pro Drop #1.',
      modalAlreadyRegisteredTitle: 'Už jsi na VIP waitlistu!',
      modalAlreadyRegisteredSubtitle: 'Tento e-mail už je zaregistrovaný. Tady je tvůj původní VIP pass — místo na waitlistu máš potvrzené.',
      modalSuccessNote: 'Místo na waitlistu máš potvrzené. Před spuštěním dropu ti pošleme přednostní přístupový odkaz. Kód DROP20 platí na cenu 1 490 Kč / 60 € po spuštění dropu.',
      modalNamePlaceholder: 'Tvoje jméno',
      modalEmailPlaceholder: 'Tvůj e-mail (pro zaslání přednostního odkazu)',
      modalPhonePlaceholder: 'Telefonní číslo (+420)',
      modalErrorMsg: 'Chyba při odesílání. Zkuste to prosím znovu.',
      turnstileLoading: 'Načítám bezpečnostní ověření…',
      turnstileWaiting: 'Dokonči bezpečnostní ověření před odesláním.',
      turnstileReady: 'Bezpečnostní ověření je hotové.',
      turnstileRequired: 'Nejdřív prosím dokonči bezpečnostní ověření.',
      turnstileExpired: 'Ověření vypršelo nebo už bylo použité. Dokonči prosím nové ověření a zkus to znovu.',
      turnstileInvalid: 'Ověření nebylo platné. Dokonči prosím nové ověření a zkus to znovu.',
      turnstileError: 'Ověření se nepodařilo. Obnov ho a zkus to znovu.',
      turnstileUnavailable: 'Bezpečnostní ověření se nepodařilo načíst. Zkontroluj připojení a obnov ověření.',
      turnstileValidationUnavailable: 'Server teď nemůže zkontrolovat bezpečnostní ověření. Zkus registraci znovu za chvíli.',
      turnstileRetry: 'Obnovit ověření',
      flashBtnLabel: '⚡ Vyzkoušet blesk',
      copyBtnText: 'Kopírovat',
      copyBtnSuccess: '✓ Zkopírováno',
      footerPrivacy: 'Zásady ochrany osobních údajů',
      footerTerms: 'Obchodní podmínky'
    },
    en: {
      announcement: '✦ DROP #1 IN PREPARATION — LIMITED RUN 75 PIECES ✦',
      navVariants: 'Color Editions',
      navGallery: 'Photo Gallery',
      navCta: 'Waitlist Drop →',
      heroBadge: '⚡ DROP #1: 20% OFF FOR WAITLIST',
      heroTitle: 'No screen. Pure party.',
      heroSubtitle: 'Join the waitlist and get an exclusive VIP code for 20% off upcoming Drop #1.',
      heroChooseColor: 'Choose color for your reservation:',
      heroEmailPlaceholder: 'Your email for discount code...',
      heroSubmitBtn: 'Get Code (-20%) ✦',
      heroSuccessReserved: '✓ Spot in Drop #1 reserved for edition:',
      heroSuccessCode: 'Your 20% discount code:',
      heroSuccessNote: 'Your spot in Drop #1 is safely reserved. DROP20 code valid once drop launches.',
      passNumberLabel: 'Pass Number:',
      editionLabel: 'Reserved Edition:',
      vipDiscountLabel: 'VIP Discount:',
      dropStatusLabel: 'Drop Status:',
      mobileRemainingLabel: 'LIMITED RUN',
      myVipPass: 'My VIP Pass ★',
      variantsTag: '5 ICONIC EDITIONS',
      variantsHeading: 'Choose your color for next drop',
      variantsSubheading: 'All variants share the legendary lo-fi CCD sensor with harsh flash and instant USB-C phone sync.',
      variantsSelectColor: 'Select Color:',
      variantsReserveBtn: 'Reserve in Drop #1 (-20% OFF)',
      specNoScreenTitle: 'NO SCREEN',
      specNoScreenDesc: 'No endless retakes or staring at a glowing display. Snap the moment and live the party.',
      specFlashTitle: 'VINTAGE XENON FLASH',
      specFlashDesc: 'Sharp harsh flash with signature glow effect that instantly turns any night photo into an iconic shot.',
      specUsbTitle: 'LIGHTNING USB-C SYNC',
      specUsbDesc: 'The morning after, plug the cable into your iPhone or Android and all photos dump in 5 seconds flat.',
      boxTitle: "What's in the box:",
      boxItems: [
        'DigiShot retro digital camera',
        '4GB MicroSD memory card (up to 1,500 photos)',
        'USB-C cable for instant phone sync & fast charging',
        'Adjustable wrist lanyard'
      ],
      galleryTag: 'SHOT ON DIGISHOT',
      galleryHeading: 'No screen. No filters. Pure nostalgia.',
      gallerySubheading: 'Real chaotic moments captured directly with DigiShot.',
      footerTagline: 'The secret of the night captured in lo-fi retro style. No screens, no faking.',
      footerNewsletterTitle: 'Want access to secret festival drops?',
      footerNewsletterDesc: 'Enter your email to join the VIP waitlist with 20% off Drop #1.',
      footerSubscribeBtn: 'Subscribe',
      footerCopyright: '© 2026 DigiShot. All rights reserved. Built for the party generation.',
      modalTitle: 'VIP Drop #1 Reservation',
      modalSubtitle: 'Drop #1 in preparation — limited 75 pieces. Register to secure priority purchase access and 20% discount.',
      modalSelectVariant: 'Select preferred edition for drop:',
      modalPerksTitle: '★ VIP WAITLIST MEMBER PERKS:',
      modalPerk1: '2 hours early shopping window before public drop',
      modalPerk2: 'Guaranteed 20% discount code (DROP20)',
      modalPerk3: 'Reserved inventory of your preferred edition (5 colors)',
      modalSubmitBtn: 'Get Priority Drop Access (-20% OFF)',
      modalSuccessTitle: 'Your VIP Spot Is Locked! 🎉',
      modalSuccessSubtitle: 'Awesome! You have been placed on the priority buyer list for Drop #1.',
      modalAlreadyRegisteredTitle: 'You are already on the VIP waitlist!',
      modalAlreadyRegisteredSubtitle: 'This email is already registered. Here is your original VIP pass — your waitlist spot is confirmed.',
      modalSuccessNote: 'Your waitlist spot is confirmed. We will email your priority access link before the drop launches. DROP20 is valid on the €60 launch price.',
      modalNamePlaceholder: 'Your name',
      modalEmailPlaceholder: 'Your email (for priority access link)',
      modalPhonePlaceholder: 'Phone number (+420)',
      modalErrorMsg: 'Submission error. Please try again.',
      turnstileLoading: 'Loading security verification…',
      turnstileWaiting: 'Complete the security verification before submitting.',
      turnstileReady: 'Security verification complete.',
      turnstileRequired: 'Please complete the security verification first.',
      turnstileExpired: 'Your verification expired or was already used. Complete a fresh verification and try again.',
      turnstileInvalid: 'Your verification was invalid. Complete a fresh verification and try again.',
      turnstileError: 'Verification failed. Refresh it and try again.',
      turnstileUnavailable: 'Security verification could not load. Check your connection and refresh the verification.',
      turnstileValidationUnavailable: 'The server cannot check your security verification right now. Please try registering again shortly.',
      turnstileRetry: 'Refresh verification',
      flashBtnLabel: '⚡ Test Flash',
      copyBtnText: 'Copy',
      copyBtnSuccess: '✓ Copied',
      footerPrivacy: 'Privacy Policy',
      footerTerms: 'Terms & Conditions'
    }
  };

  // The token is single use. Only the modal can submit a committed waitlist signup.
  let turnstileToken = '';
  let turnstileWidgetId = null;
  let turnstileLoading = null;
  let turnstileScriptPromise = null;
  let turnstileStatusKey = 'turnstileLoading';
  let waitlistSubmitting = false;

  function syncWaitlistSubmit() {
    const button = document.getElementById('modal-submit-btn');
    if (button) button.disabled = waitlistSubmitting || !turnstileToken;
  }

  function updateTurnstileStatus(key = turnstileStatusKey) {
    turnstileStatusKey = key;
    const container = document.getElementById('modal-turnstile');
    if (container) container.classList.toggle('hidden', key === 'turnstileReady');
    const status = document.getElementById('modal-turnstile-status');
    if (status) status.innerText = I18N[currentLang][key];
    const retry = document.getElementById('modal-turnstile-retry');
    if (retry) {
      retry.innerText = I18N[currentLang].turnstileRetry;
      retry.disabled = waitlistSubmitting;
      retry.classList.toggle('hidden', ['turnstileLoading', 'turnstileWaiting', 'turnstileReady'].includes(key));
    }
    syncWaitlistSubmit();
  }

  function resetTurnstile(key = 'turnstileWaiting') {
    turnstileToken = '';
    updateTurnstileStatus(key);
    if (turnstileWidgetId !== null && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch (e) {
        turnstileWidgetId = null;
        updateTurnstileStatus('turnstileUnavailable');
      }
    }
  }

  function loadTurnstileScript() {
    if (window.turnstile) return Promise.resolve();
    if (turnstileScriptPromise) return turnstileScriptPromise;
    turnstileScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      const timeout = setTimeout(fail, 15000);
      function fail() {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        script.remove();
        reject(new Error('TURNSTILE_UNAVAILABLE'));
      }
      script.onerror = fail;
      script.onload = () => {
        if (!window.turnstile) return fail();
        // The load event signals readiness; ready() rejects async/defer scripts.
        clearTimeout(timeout);
        resolve();
      };
      document.head.appendChild(script);
    }).catch(error => {
      turnstileScriptPromise = null;
      throw error;
    });
    return turnstileScriptPromise;
  }

  async function ensureTurnstile() {
    if (turnstileWidgetId !== null) return;
    if (turnstileLoading) return turnstileLoading;
    turnstileToken = '';
    updateTurnstileStatus('turnstileLoading');
    turnstileLoading = (async () => {
      try {
        const response = await fetch('/api/waitlist/config', {
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error('TURNSTILE_UNAVAILABLE');
        const config = await response.json();
        if (typeof config.sitekey !== 'string' || !config.sitekey.trim()) throw new Error('TURNSTILE_UNAVAILABLE');
        await loadTurnstileScript();
        const container = document.getElementById('modal-turnstile');
        if (!container) throw new Error('TURNSTILE_UNAVAILABLE');
        updateTurnstileStatus('turnstileWaiting');
        turnstileWidgetId = window.turnstile.render(container, {
          sitekey: config.sitekey,
          action: 'waitlist_signup',
          language: currentLang === 'cz' ? 'cs' : 'en',
          theme: 'auto',
          size: 'flexible',
          'response-field': false,
          'refresh-expired': 'manual',
          callback: token => {
            turnstileToken = typeof token === 'string' && token.length <= 2048 ? token : '';
            updateTurnstileStatus(turnstileToken ? 'turnstileReady' : 'turnstileInvalid');
          },
          'expired-callback': () => resetTurnstile('turnstileExpired'),
          'timeout-callback': () => resetTurnstile('turnstileExpired'),
          'error-callback': () => {
            turnstileToken = '';
            updateTurnstileStatus('turnstileError');
            return true;
          }
        });
      } catch (e) {
        turnstileToken = '';
        updateTurnstileStatus('turnstileUnavailable');
      } finally {
        turnstileLoading = null;
      }
    })();
    return turnstileLoading;
  }

  // --- 5. UI Synchronization Functions ---
  function updateVariant(variantId) {
    if (!VARIANTS[variantId]) variantId = 'blush';
    selectedVariant = variantId;
    const v = VARIANTS[variantId];

    // 1. Update Camera Render Image & Glow
    const cameraImg = document.getElementById('camera-render-img');
    setResponsiveImage(cameraImg, v.image);
    if (cameraImg) cameraImg.alt = v.name;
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
    if (displayDesc) displayDesc.innerText = currentLang === 'en' ? v.enDesc : v.czDesc;

    // 3. Update Hero Color Pills Active State
    document.querySelectorAll('.variant-pill-btn').forEach(btn => {
      const isMatch = btn.getAttribute('data-variant') === variantId;
      if (isMatch) {
        btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 border-transparent shadow-sm font-semibold scale-105 ring-2 ring-emerald-500/40';
      } else {
        btn.className = 'variant-pill-btn px-3 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer border bg-white/80 dark:bg-zinc-900/80 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-500';
      }
    });

    // 4. Update Variants Selector Grid Cards Active State
    document.querySelectorAll('.variant-select-card').forEach(card => {
      const isMatch = card.getAttribute('data-variant') === variantId;
      const check = card.querySelector('.active-check');
      if (isMatch) {
        card.className = 'variant-select-card p-3 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer bg-pink-500/15 dark:bg-pink-500/20 border-pink-500 dark:border-pink-400 shadow-sm dark:shadow-[0_0_15px_rgba(255,183,197,0.3)] ring-1 ring-pink-400';
        if (check) check.classList.remove('hidden');
      } else {
        card.className = 'variant-select-card p-3 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer bg-white dark:bg-white/5 border-black/10 dark:border-white/10 hover:border-black/20 dark:hover:border-white/20 text-slate-600 dark:text-slate-400';
        if (check) check.classList.add('hidden');
      }
    });

    // 5. Update Modal Variant Buttons Active State
    document.querySelectorAll('.modal-variant-btn').forEach(btn => {
      const isMatch = btn.getAttribute('data-variant') === variantId;
      if (isMatch) {
        btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-pink-500/20 border-pink-500 dark:border-pink-400 text-slate-900 dark:text-white font-bold shadow-sm';
      } else {
        btn.className = 'modal-variant-btn p-2.5 rounded-xl border text-xs text-left transition-all cursor-pointer bg-white dark:bg-white/5 border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white';
      }
    });

    // 6. Update Mobile Sticky Bottom Dots Active State
    document.querySelectorAll('.mobile-bottom-dot').forEach(dot => {
      const isMatch = dot.getAttribute('data-variant') === variantId;
      if (isMatch) {
        dot.className = 'mobile-bottom-dot w-7 h-7 rounded-full border-2 transition-all cursor-pointer border-pink-500 dark:border-pink-400 scale-110 shadow-sm';
      } else {
        dot.className = 'mobile-bottom-dot w-7 h-7 rounded-full border-2 transition-all cursor-pointer border-transparent opacity-60';
      }
    });
  }

  function updatePricing() {
    const crossed = currentCurrency === 'EUR' ? '75 €' : '1 890 Kč';
    const active = currentCurrency === 'EUR' ? '60 €' : '1 490 Kč';

    const heroReg = document.getElementById('hero-regular-price');
    if (heroReg) heroReg.innerText = crossed;
    const heroDisc = document.getElementById('hero-discount-price');
    if (heroDisc) heroDisc.innerText = active;

    const varCross = document.getElementById('variant-crossed-price');
    if (varCross) varCross.innerText = crossed;
    const varAct = document.getElementById('variant-active-price');
    if (varAct) varAct.innerText = active;
  }

  function updateLanguage(lang) {
    if (!I18N[lang]) lang = 'cz';
    currentLang = lang;
    setStoredItem(STORAGE_KEY_LANG, lang);
    document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
    const t = I18N[lang];

    // Announcement & Header
    const ann = document.getElementById('announcement-text');
    if (ann) ann.innerText = t.announcement;
    const navV = document.getElementById('nav-variants');
    if (navV) navV.innerText = t.navVariants;
    const navG = document.getElementById('nav-gallery');
    if (navG) navG.innerText = t.navGallery;
    document.querySelectorAll('.btn-order-label').forEach(el => (el.innerText = t.navCta));

    // Language indicator & button states synchronization
    const curCode = document.getElementById('current-lang-code');
    if (curCode) curCode.innerText = lang.toUpperCase();
    const curFlag = document.getElementById('current-lang-flag');
    if (curFlag) curFlag.innerText = lang === 'cz' ? '🇨🇿' : '🇬🇧';

    document.querySelectorAll('.lang-option-btn').forEach(b => {
      const isSelected = b.getAttribute('data-lang') === lang;
      const chk = b.querySelector('.check-icon');
      if (isSelected) {
        b.className = 'lang-option-btn w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-all cursor-pointer bg-[#A2B997]/25 text-[#5A734F] dark:text-[#A2B997] font-bold border border-[#A2B997]/30';
        if (chk) chk.classList.remove('hidden');
      } else {
        b.className = 'lang-option-btn w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-all cursor-pointer text-slate-700 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5';
        if (chk) chk.classList.add('hidden');
      }
    });

    document.querySelectorAll('.mobile-lang-btn').forEach(b => {
      const isSelected = b.getAttribute('data-lang') === lang;
      if (isSelected) {
        b.className = 'mobile-lang-btn py-2 px-2 rounded-xl text-xs flex items-center justify-center space-x-2 border cursor-pointer bg-[#A2B997]/25 border-[#7B9370] dark:border-[#A2B997] text-slate-900 dark:text-white font-bold';
      } else {
        b.className = 'mobile-lang-btn py-2 px-2 rounded-xl text-xs flex items-center justify-center space-x-2 border cursor-pointer bg-black/5 dark:bg-white/5 border-black/5 dark:border-white/5 text-slate-600 dark:text-slate-400';
      }
    });

    // Mobile drawer nav links
    document.querySelectorAll('.mobile-nav-link').forEach(link => {
      const href = link.getAttribute('href') || '';
      if (href.includes('variant')) {
        link.innerText = t.navVariants;
      } else if (href.includes('gallery')) {
        link.innerText = t.navGallery;
      }
    });

    // Hero
    const hBadge = document.getElementById('hero-badge-pill');
    if (hBadge) hBadge.innerText = t.heroBadge;
    const hTitle = document.getElementById('hero-title');
    if (hTitle) hTitle.innerText = t.heroTitle;
    const hSub = document.getElementById('hero-subtitle');
    if (hSub) hSub.innerText = t.heroSubtitle;
    const hChoose = document.getElementById('hero-choose-color-label');
    if (hChoose) hChoose.innerText = t.heroChooseColor;
    const hEmail = document.getElementById('hero-email-input');
    if (hEmail) hEmail.placeholder = t.heroEmailPlaceholder;
    const hSubBtn = document.getElementById('hero-submit-btn-text');
    if (hSubBtn) hSubBtn.innerText = t.heroSubmitBtn;

    // Variants
    const vTag = document.getElementById('variants-section-tag');
    if (vTag) vTag.innerText = t.variantsTag;
    const vHead = document.getElementById('variants-heading');
    if (vHead) vHead.innerText = t.variantsHeading;
    const vSub = document.getElementById('variants-subheading');
    if (vSub) vSub.innerText = t.variantsSubheading;
    const vSel = document.getElementById('variants-select-label');
    if (vSel) vSel.innerText = t.variantsSelectColor;
    const vRes = document.getElementById('variant-reserve-btn-label');
    if (vRes) vRes.innerText = t.variantsReserveBtn;

    // Flash Button
    const flBtnLbl = document.getElementById('flash-btn-label');
    if (flBtnLbl) flBtnLbl.innerText = t.flashBtnLabel;

    // Specs
    const sNoT = document.getElementById('spec-no-screen-title');
    if (sNoT) sNoT.innerText = t.specNoScreenTitle;
    const sNoD = document.getElementById('spec-no-screen-desc');
    if (sNoD) sNoD.innerText = t.specNoScreenDesc;
    const sFlT = document.getElementById('spec-flash-title');
    if (sFlT) sFlT.innerText = t.specFlashTitle;
    const sFlD = document.getElementById('spec-flash-desc');
    if (sFlD) sFlD.innerText = t.specFlashDesc;
    const sUsT = document.getElementById('spec-usb-title');
    if (sUsT) sUsT.innerText = t.specUsbTitle;
    const sUsD = document.getElementById('spec-usb-desc');
    if (sUsD) sUsD.innerText = t.specUsbDesc;

    // Box (Safe DOM creation)
    const bTit = document.getElementById('box-included-title');
    if (bTit) bTit.innerText = t.boxTitle;
    const bList = document.getElementById('box-items-list');
    if (bList && t.boxItems) {
      bList.replaceChildren(
          ...t.boxItems.map(item => {
            const li = document.createElement('li');
            li.className = 'flex items-start space-x-2';
            const check = document.createElement('span');
            check.className = 'text-emerald-500 flex-shrink-0 mt-0.5';
            check.textContent = '✓';
            const text = document.createElement('span');
            text.textContent = item;
            li.append(check, text);
            return li;
          })
      );
    }

    // Gallery
    const gTag = document.getElementById('gallery-tag');
    if (gTag) gTag.innerText = t.galleryTag;
    const gHead = document.getElementById('gallery-heading');
    if (gHead) gHead.innerText = t.galleryHeading;
    const gSub = document.getElementById('gallery-subheading');
    if (gSub) gSub.innerText = t.gallerySubheading;
    document.querySelectorAll('.gallery-card').forEach(card => {
      const title = card.getAttribute('data-title');
      card.setAttribute('aria-label', lang === 'en' ? `Open photo ${title}` : `Otevřít fotku ${title}`);
    });

    // Footer
    const fTag = document.getElementById('footer-tagline');
    if (fTag) fTag.innerText = t.footerTagline;
    const fNewsT = document.getElementById('footer-newsletter-title');
    if (fNewsT) fNewsT.innerText = t.footerNewsletterTitle;
    const fNewsD = document.getElementById('footer-newsletter-desc');
    if (fNewsD) fNewsD.innerText = t.footerNewsletterDesc;
    const fSubB = document.getElementById('footer-subscribe-btn-text');
    if (fSubB) fSubB.innerText = t.footerSubscribeBtn;
    const fCopy = document.getElementById('footer-copyright');
    if (fCopy) fCopy.innerText = t.footerCopyright;
    const fLinkVar = document.getElementById('footer-link-variants');
    if (fLinkVar) fLinkVar.innerText = t.navVariants;
    const fLinkGal = document.getElementById('footer-link-gallery');
    if (fLinkGal) fLinkGal.innerText = t.navGallery;
    const fPriv = document.getElementById('footer-privacy');
    if (fPriv) fPriv.innerText = t.footerPrivacy;
    const fTerms = document.getElementById('footer-terms');
    if (fTerms) fTerms.innerText = t.footerTerms;

    // Modal Form & Texts
    const mTit = document.getElementById('modal-title-text');
    if (mTit) mTit.innerText = t.modalTitle;
    const mSub = document.getElementById('modal-subtitle-text');
    if (mSub) mSub.innerText = t.modalSubtitle;
    const mSel = document.getElementById('modal-select-variant-label');
    if (mSel) mSel.innerText = t.modalSelectVariant;
    const mPerkT = document.getElementById('modal-perks-title');
    if (mPerkT) mPerkT.innerText = t.modalPerksTitle;
    const mP1 = document.getElementById('modal-perk-1');
    if (mP1) mP1.innerText = t.modalPerk1;
    const mP2 = document.getElementById('modal-perk-2');
    if (mP2) mP2.innerText = t.modalPerk2;
    const mP3 = document.getElementById('modal-perk-3');
    if (mP3) mP3.innerText = t.modalPerk3;
    const mSubB = document.getElementById('modal-submit-btn-text');
    if (mSubB) mSubB.innerText = t.modalSubmitBtn;

    // Modal Input Placeholders & Error Msg
    const mNameInp = document.getElementById('modal-name-input');
    if (mNameInp) mNameInp.placeholder = t.modalNamePlaceholder;
    const mEmailInp = document.getElementById('modal-email-input');
    if (mEmailInp) mEmailInp.placeholder = t.modalEmailPlaceholder;
    const mPhoneInp = document.getElementById('modal-phone-input');
    if (mPhoneInp) mPhoneInp.placeholder = t.modalPhonePlaceholder;
    const mErrMsg = document.getElementById('modal-error-msg');
    if (mErrMsg) mErrMsg.innerText = t.modalErrorMsg;
    updateTurnstileStatus();

    // Modal Success View
    const pass = getUserVipPass();
    const mSuccTit = document.getElementById('modal-success-title');
    if (mSuccTit) mSuccTit.innerText = pass?.alreadyRegistered ? t.modalAlreadyRegisteredTitle : t.modalSuccessTitle;
    const mSuccSub = document.getElementById('modal-success-subtitle');
    if (mSuccSub) mSuccSub.innerText = pass?.alreadyRegistered ? t.modalAlreadyRegisteredSubtitle : t.modalSuccessSubtitle;
    const mNote = document.getElementById('modal-success-note');
    if (mNote) mNote.innerText = t.modalSuccessNote;

    // Copy button initial labels
    document.querySelectorAll('.copy-drop20-btn').forEach(b => {
      if (!b.classList.contains('bg-emerald-500')) {
        b.innerText = t.copyBtnText;
      }
    });

    // Dynamic VIP Pass & Drop Status Labels
    const hPassLbl = document.getElementById('hero-pass-number-label');
    if (hPassLbl) hPassLbl.innerText = t.passNumberLabel;
    const mPassLbl = document.getElementById('modal-pass-number-label');
    if (mPassLbl) mPassLbl.innerText = t.passNumberLabel;

    const hEdLbl = document.getElementById('hero-success-edition-label');
    if (hEdLbl) hEdLbl.innerText = t.editionLabel;
    const mEdLbl = document.getElementById('modal-confirmed-variant-label');
    if (mEdLbl) mEdLbl.innerText = t.editionLabel;

    const hDiscLbl = document.getElementById('hero-success-discount-label');
    if (hDiscLbl) hDiscLbl.innerText = t.vipDiscountLabel;
    const mDiscLbl = document.getElementById('modal-vip-discount-label');
    if (mDiscLbl) mDiscLbl.innerText = t.vipDiscountLabel;

    const hStatLbl = document.getElementById('hero-success-status-label');
    if (hStatLbl) hStatLbl.innerText = t.dropStatusLabel;
    const mStatLbl = document.getElementById('modal-remaining-label');
    if (mStatLbl) mStatLbl.innerText = t.dropStatusLabel;

    const mobRemLbl = document.getElementById('mobile-remaining-label');
    if (mobRemLbl) mobRemLbl.innerText = t.mobileRemainingLabel;

    const hNote = document.getElementById('hero-success-note');
    if (hNote) hNote.innerText = t.heroSuccessNote;

    updateRemainingUI();

    if (pass) {
      document.querySelectorAll('.btn-order-label').forEach(el => {
        el.innerText = t.myVipPass;
      });
      const vResLabel = document.getElementById('variant-reserve-btn-label');
      if (vResLabel) {
        vResLabel.innerText = currentLang === 'en' ? `VIP Pass #${pass.passNumber} Active ✓` : `VIP Pass #${pass.passNumber} aktivní ✓`;
      }
    }

    updateVariant(selectedVariant);
  }

  // --- 6. Flash Simulation Trigger ---
  function triggerFlash() {
    sound.playShutter();
    sound.playFlashCharge();

    const overlay = document.getElementById('flash-overlay');
    if (overlay) {
      overlay.classList.remove('hidden');
      overlay.classList.remove('animate-flash-burst');
      void overlay.offsetWidth;
      overlay.classList.add('animate-flash-burst');
      setTimeout(() => {
        overlay.classList.add('hidden');
        overlay.classList.remove('animate-flash-burst');
      }, 700);
    }

    const burstCircle = document.getElementById('camera-burst-circle');
    if (burstCircle) {
      burstCircle.style.opacity = '1';
      burstCircle.style.transform = 'scale(2.5)';
      setTimeout(() => {
        burstCircle.style.opacity = '0';
        burstCircle.style.transform = 'scale(1)';
      }, 450);
    }
  }

  // --- 7. Event Listeners & Wiring ---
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

    // Flash Trigger Button and Camera Click Target
    const flashBtn = document.getElementById('flash-trigger-btn');
    if (flashBtn) flashBtn.addEventListener('click', triggerFlash);
    const cameraTarget = document.getElementById('camera-click-target');
    if (cameraTarget) cameraTarget.addEventListener('click', triggerFlash);

    // Logo and Image Error Fallback Handlers
    document.querySelectorAll('img[data-fallback-target]').forEach(img => {
      function handleFallback() {
        img.style.display = 'none';
        const targetId = img.getAttribute('data-fallback-target');
        if (targetId) {
          const fallback = document.getElementById(targetId);
          if (fallback) fallback.classList.remove('hidden');
        }
      }
      img.addEventListener('error', handleFallback);
      if (img.complete && img.naturalWidth === 0 && img.src) {
        handleFallback();
      }
    });

    // Waitlist & Lightbox Modal Elements & Scroll Locking
    const waitlistModal = document.getElementById('waitlist-modal');
    const modalCloseBtn = document.getElementById('modal-close-btn');
    const modalForm = document.getElementById('modal-waitlist-form');
    const modalSuccess = document.getElementById('modal-success-view');
    const modalSuccessCloseBtn = document.getElementById('modal-success-close-btn');

    const lightboxModal = document.getElementById('lightbox-modal');
    const lightboxCloseBtn = document.getElementById('lightbox-close-btn');
    const lightboxImg = document.getElementById('lightbox-img');
    const lightboxTimestamp = document.getElementById('lightbox-timestamp');
    const lightboxTitle = document.getElementById('lightbox-title');

    let activeDialog = null;
    let dialogOpener = null;
    let inertBackground = [];
    const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function getDialogFocusables(dialog) {
      return Array.from(dialog.querySelectorAll(focusableSelector)).filter(el =>
        el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert]')
      );
    }

    function updateBodyScroll() {
      const isWaitlistOpen = waitlistModal && !waitlistModal.classList.contains('hidden');
      const isLightboxOpen = lightboxModal && !lightboxModal.classList.contains('hidden');
      document.body.classList.toggle('overflow-hidden', Boolean(isWaitlistOpen || isLightboxOpen));
    }

    function showDialog(dialog, initialFocus, opener) {
      if (activeDialog === dialog) return;
      if (activeDialog) hideDialog(activeDialog, false);

      dialogOpener = opener || document.activeElement;
      activeDialog = dialog;
      dialog.classList.remove('hidden');
      inertBackground = Array.from(document.body.children)
        .filter(el => el !== dialog)
        .map(el => {
          const wasInert = el.inert;
          el.inert = true;
          return { el, wasInert };
        });
      updateBodyScroll();

      const target = initialFocus && initialFocus.getClientRects().length > 0
        ? initialFocus
        : (getDialogFocusables(dialog)[0] || dialog);
      target.focus({ preventScroll: true });
    }

    function hideDialog(dialog, restoreFocus = true) {
      if (activeDialog !== dialog) return;

      dialog.classList.add('hidden');
      inertBackground.forEach(({ el, wasInert }) => { el.inert = wasInert; });
      inertBackground = [];
      activeDialog = null;
      updateBodyScroll();

      const opener = dialogOpener;
      dialogOpener = null;
      if (restoreFocus) {
        const target = opener && opener.isConnected && opener.getClientRects().length > 0
          ? opener
          : document.querySelector('.open-waitlist-modal-btn');
        if (target) target.focus({ preventScroll: true });
      }
    }

    function openModal(prefillEmail, opener) {
      sound.playClick();
      if (waitlistModal) {
        const pass = getUserVipPass();
        let initialFocus = modalSuccessCloseBtn;
        if (pass) {
          applyUserVipPass(pass);
          if (modalForm) modalForm.classList.add('hidden');
          if (modalSuccess) modalSuccess.classList.remove('hidden');
        } else {
          const hEmail = document.getElementById('hero-email-input');
          const mEmail = document.getElementById('modal-email-input');
          const emailToPrefill = (typeof prefillEmail === 'string' && prefillEmail.trim())
              ? prefillEmail.trim()
              : (hEmail && hEmail.value ? hEmail.value.trim() : '');

          if (mEmail && emailToPrefill) {
            mEmail.value = emailToPrefill;
          }
          const errorMsg = document.getElementById('modal-error-msg');
          if (errorMsg) errorMsg.classList.add('hidden');
          if (modalForm) modalForm.classList.remove('hidden');
          if (modalSuccess) modalSuccess.classList.add('hidden');
          updateVariant(selectedVariant);
          const mName = document.getElementById('modal-name-input');
          initialFocus = mName && !mName.value ? mName : mEmail;
        }
        showDialog(waitlistModal, initialFocus, opener);
        if (!pass) {
          if (turnstileWidgetId !== null && !waitlistSubmitting) resetTurnstile();
          void ensureTurnstile();
        }
      }
    }

    function closeModal() {
      sound.playClick();
      if (waitlistModal) {
        hideDialog(waitlistModal);
      }
    }

    function closeLightbox() {
      if (lightboxModal) {
        hideDialog(lightboxModal);
      }
    }

    // Hero Waitlist Form Submit & Button Click -> Opens waitlist modal with email prefilled
    const heroForm = document.getElementById('hero-waitlist-form');
    const heroSubmitBtn = document.getElementById('hero-submit-btn');

    if (heroForm) {
      heroForm.addEventListener('submit', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        openModal(emailVal, e.submitter || hEmail || heroSubmitBtn);
      });
    }
    if (heroSubmitBtn) {
      heroSubmitBtn.addEventListener('click', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        openModal(emailVal, this);
      });
    }

    // Copy DROP20 Discount Code Button Handlers
    document.querySelectorAll('.copy-drop20-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        sound.playClick();
        const originalText = I18N[currentLang]?.copyBtnText || (currentLang === 'en' ? 'Copy' : 'Kopírovat');
        const successText = I18N[currentLang]?.copyBtnSuccess || (currentLang === 'en' ? '✓ Copied' : '✓ Zkopírováno');
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText('DROP20');
          } else {
            const ta = document.createElement('textarea');
            ta.value = 'DROP20';
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          this.innerText = successText;
          this.classList.add('bg-emerald-500', 'text-black', 'border-emerald-600');
          setTimeout(() => {
            this.innerText = I18N[currentLang]?.copyBtnText || originalText;
            this.classList.remove('bg-emerald-500', 'text-black', 'border-emerald-600');
          }, 2000);
        } catch (err) {
          console.warn('Clipboard write failed:', err);
        }
      });
    });

    document.querySelectorAll('.open-waitlist-modal-btn').forEach(btn => {
      btn.addEventListener('click', () => openModal(undefined, btn));
    });
    if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeModal);
    if (modalSuccessCloseBtn) modalSuccessCloseBtn.addEventListener('click', closeModal);
    if (waitlistModal) {
      waitlistModal.addEventListener('click', function(e) {
        if (e.target === waitlistModal) closeModal();
      });
    }
    const turnstileRetry = document.getElementById('modal-turnstile-retry');
    if (turnstileRetry) turnstileRetry.addEventListener('click', () => {
      if (waitlistSubmitting) return;
      resetTurnstile();
      void ensureTurnstile();
    });

    // Modal Form Submit (Sequential VIP pass number & LocalStorage persistence)
    if (modalForm) {
      modalForm.addEventListener('submit', async function(e) {
        e.preventDefault();
        if (waitlistSubmitting) return;
        const name = document.getElementById('modal-name-input').value.trim();
        const email = document.getElementById('modal-email-input').value.trim();
        const phone = document.getElementById('modal-phone-input').value.trim();
        const subText = document.getElementById('modal-submit-btn-text');
        const errorMsg = document.getElementById('modal-error-msg');

        if (errorMsg) errorMsg.classList.add('hidden');
        waitlistSubmitting = true;
        updateTurnstileStatus();
        if (subText) subText.innerText = currentLang === 'en' ? 'Submitting...' : 'Odesílám...';

        let receivedPassNumber = null;
        let receivedTotalSignups = null;
        let returnedVariant = selectedVariant;
        let returnedDiscount = 'DROP20';
        let alreadyRegistered = false;

        try {
          if (!turnstileToken) throw new Error(I18N[currentLang].turnstileRequired);
          const res = await fetch('/api/waitlist', {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: name,
              email: email,
              phone: phone,
              variant: selectedVariant,
              source: 'modal',
              'cf-turnstile-response': turnstileToken
            })
          });

          const data = await res.json().catch(() => ({}));

          if (!res.ok) {
            const verificationError = {
              TURNSTILE_REQUIRED: 'turnstileRequired',
              TURNSTILE_INVALID: 'turnstileInvalid',
              TURNSTILE_EXPIRED: 'turnstileExpired',
              TURNSTILE_UNAVAILABLE: 'turnstileValidationUnavailable'
            }[data?.code];
            const serverError = (verificationError && I18N[currentLang][verificationError]) || data?.error || (res.status === 429
                ? (currentLang === 'en' ? 'Too many attempts. Please try again in a minute.' : 'Příliš mnoho pokusů. Zkus to prosím za minutu.')
                : null);
            throw new Error(serverError || 'API_ERROR');
          }

          receivedPassNumber = Number(data?.data?.vip_number || data?.vip_number || data?.pass_number || data?.data?.vipNumber);
          receivedTotalSignups = data?.stats?.totalSignups;
          alreadyRegistered = data?.alreadyRegistered === true;
          if (data?.data?.variant && VARIANTS[data.data.variant]) {
            returnedVariant = data.data.variant;
          }
          if (data?.discount_code) {
            returnedDiscount = data.discount_code;
          }

          if (!receivedPassNumber || Number.isNaN(receivedPassNumber) ||
              !Number.isSafeInteger(receivedTotalSignups) || receivedTotalSignups < 0) {
            throw new Error('API_ERROR');
          }
        } catch (err) {
          if (errorMsg) {
            const defaultErr = I18N[currentLang]?.modalErrorMsg || (currentLang === 'en' ? 'Submission error. Please try again.' : 'Chyba při odesílání. Zkuste to prosím znovu.');
            errorMsg.innerText = (err instanceof Error && err.message !== 'API_ERROR') ? err.message : defaultErr;
            errorMsg.classList.remove('hidden');
          }
          return;
        } finally {
          waitlistSubmitting = false;
          resetTurnstile();
          if (subText) subText.innerText = I18N[currentLang].modalSubmitBtn;
        }

        numberOfSignups = receivedTotalSignups;
        setStoredItem(STORAGE_KEY_COUNT, numberOfSignups.toString());

        const passData = {
          passNumber: receivedPassNumber,
          variant: returnedVariant,
          variantName: VARIANTS[returnedVariant]?.name || 'DigiShot Blush',
          discountCode: returnedDiscount,
          alreadyRegistered,
          timestamp: Date.now()
        };

        setUserVipPass(passData);
        applyUserVipPass(passData);
        updateRemainingUI();

        if (activeDialog === waitlistModal && modalSuccessCloseBtn) {
          modalSuccessCloseBtn.focus({ preventScroll: true });
        }
        sound.playShutter();
        fireConfetti();
      });
    }

    // Gallery Lightbox Modal
    document.querySelectorAll('.gallery-card').forEach(card => {
      card.addEventListener('click', function() {
        sound.playClick();
        const img = this.getAttribute('data-img');
        const time = this.getAttribute('data-time');
        const title = this.getAttribute('data-title');

        setResponsiveImage(lightboxImg, img);
        if (lightboxTimestamp) lightboxTimestamp.innerText = time;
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

    // Keep keyboard focus inside an open dialog and restore it when closing.
    document.addEventListener('focusin', function(e) {
      if (activeDialog && !activeDialog.contains(e.target)) {
        const target = getDialogFocusables(activeDialog)[0] || activeDialog;
        target.focus({ preventScroll: true });
      }
    });

    document.addEventListener('keydown', function(e) {
      if (activeDialog && e.key === 'Tab') {
        const focusables = getDialogFocusables(activeDialog);
        const first = focusables[0] || activeDialog;
        const last = focusables[focusables.length - 1] || activeDialog;
        const focused = document.activeElement;
        if (!focusables.includes(focused) || (e.shiftKey ? focused === first : focused === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus({ preventScroll: true });
        }
        return;
      }

      if (e.key === 'Escape') {
        if (activeDialog) {
          e.preventDefault();
          if (activeDialog === waitlistModal) closeModal();
          else closeLightbox();
        }
        if (langMenu && !langMenu.classList.contains('hidden')) {
          langMenu.classList.add('hidden');
          if (langArrow) langArrow.classList.remove('rotate-180');
        }
      }
    });

    // The footer uses the same protected signup flow as the hero.
    const footerForm = document.getElementById('footer-newsletter-form');
    if (footerForm) {
      footerForm.addEventListener('submit', function(e) {
        e.preventDefault();
        const emailInput = document.getElementById('footer-email-input');
        openModal(emailInput ? emailInput.value.trim() : '', e.submitter || emailInput);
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

    // Check existing VIP pass & restore preferences
    const existingPass = getUserVipPass();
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

    if (existingPass) {
      applyUserVipPass(existingPass);
    }

    // Fetch genuine signups count & update remaining spots
    loadInitialCount();
  }

  // Safe DOMContentLoaded wrapper (supports non-blocking defer/async execution)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
