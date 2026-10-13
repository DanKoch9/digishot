/**
 * DigiShot — Modern Retro Y2K Application Controller
 * Web Audio Synthesizer • Live Countdown • USB-C Phone Demo • Split Slider • Lightbox • i18n
 */
(function () {
  'use strict';

  // 1. English Translations Dictionary
  const EN = {
    'announcement.ticker': '★ DROP #1 IN PREPARATION • LIMITED 75 PIECES • 20% OFF WITH CODE DROP20 ★',
    'nav.features': 'Features',
    'nav.variants': 'Editions',
    'nav.howItWorks': 'How It Works',
    'nav.comparison': 'Comparison',
    'nav.gallery': 'Gallery',
    'nav.faq': 'FAQ',
    'nav.orderNow': 'Waitlist Drop →',
    'hero.badge': '★ DROP #1 IN PREPARATION • LIMITED 75 PIECES',
    'hero.dropDateTitle': 'COUNTDOWN TO NEXT EXCLUSIVE DROP:',
    'countdown.days': 'Days',
    'countdown.hours': 'Hours',
    'countdown.minutes': 'Mins',
    'countdown.seconds': 'Secs',
    'hero.title': 'No screens. Pure party.',
    'hero.subtitle': 'Authentic retro flash & grain. Uncover your photos on your phone the next morning.',
    'hero.emailPlaceholder': 'Your email (for priority access)',
    'hero.primaryCta': 'Get Drop Code ✦',
    'hero.flashBtn': '⚡ Test The Flash',
    'hero.flashHint': 'Click to trigger authentic camera flash simulation',
    'hero.socialProof': 'Limited First Drop • Priority checkout access & guaranteed 20% discount',
    'variants.sectionTag': '5 ICONIC EDITIONS',
    'variants.heading': 'Choose Your Color For Next Drop',
    'variants.subheading': 'Every colorway features our signature lo-fi CCD sensor, harsh flash diode, and instant USB-C phone connectivity.',
    'variants.soldOutStatus': 'STATUS: PREPARING DROP #1 (75 pcs)',
    'variants.selectColor': 'Select Color:',
    'variants.includedInBox': 'What\'s in the box:',
    'variants.box1': 'DigiShot retro digital camera',
    'variants.box2': '4GB MicroSD memory card (up to 1,500 photos included)',
    'variants.box3': 'USB-C cable for instant phone transfer and fast charging',
    'variants.box4': 'Adjustable wrist lanyard',
    'variants.reserveBtn': 'Reserve Spot in Drop #1 (-20% OFF)',
    'specs.sectionTag': 'WHY DIGISHOT CHANGES THE GAME',
    'specs.heading': 'No screen. No filters. Pure present moment.',
    'specs.noScreenTitle': 'No Screen',
    'specs.noScreenDesc': 'No endless retakes or staring at a glowing display. Snap the moment and stay locked into the party vibe.',
    'specs.flashTitle': 'Built-in Vintage Xenon Flash',
    'specs.flashDesc': 'High-intensity vintage flash with that signature harsh glow that turns any photo into a 2004 classic.',
    'specs.usbTransferTitle': 'Instant USB-C Phone Transfer',
    'specs.usbTransferDesc': 'The morning after, plug directly into your iPhone or Android. All photos dump into your camera roll in 5 seconds flat.',
    'specs.unlimitedStorageTitle': 'Unlimited Digital Storage',
    'specs.unlimitedStorageDesc': 'No expensive film lab fees or ruined rolls. Shoot thousands of photos again with zero recurring costs.',
    'specs.grainQualityTitle': 'Y2K Grainy Retro Quality',
    'specs.grainQualityDesc': 'Real optical sensor characteristics, rich warm grain, and nostalgic color science from the peak digital era.',
    'howItWorks.sectionTag': '3 SIMPLE STEPS',
    'howItWorks.heading': 'From the dance floor to your feed',
    'howItWorks.subheading': 'Easier than disposable film, a million times more fun than your phone.',
    'howItWorks.step1Title': 'Snap blindly all night long',
    'howItWorks.step1Desc': 'Hit the shutter, let the flash ignite the room, and don\'t worry about how it looks. Live the vibe.',
    'howItWorks.step2Title': 'Plug the cable into your phone',
    'howItWorks.step2Desc': 'No sketchy Wi-Fi apps or pairing glitches. Just plug the included cable straight into your phone.',
    'howItWorks.step3Title': 'Uncover your chaotic memories',
    'howItWorks.step3Desc': 'Scroll through your blurry, unfiltered, iconic memories and drop them straight into your group chat.',
    'howItWorks.demoTitle': 'Interactive Phone Sync Demo',
    'howItWorks.demoSubtitle': 'Click the USB-C cable to see how photos instantly load onto the phone!',
    'howItWorks.plugBtn': '⚡ Connect Cable to Phone',
    'howItWorks.unplugBtn': 'Disconnect Cable',
    'howItWorks.plugPrompt': 'Waiting for DigiShot connection...',
    'howItWorks.photosDumped': 'Party Dump 03:42 AM',
    'howItWorks.syncedText': '84 festival photos successfully imported!',
    'beforeAfter.sectionTag': 'BEFORE & AFTER COMPARISON',
    'beforeAfter.heading': 'iPhone Photo vs. DigiShot Vibe',
    'beforeAfter.subheading': 'Drag the slider to see the difference with your own eyes.',
    'beforeAfter.beforeLabel': 'BEFORE (iPhone)',
    'beforeAfter.afterLabel': 'AFTER (DigiShot)',
    'beforeAfter.beforeDesc': 'Over-processed, sterile AI HDR without soul and flat digital highlights.',
    'beforeAfter.afterDesc': 'Authentic harsh vintage flash, warm 2004 optical grain, and legendary party aesthetic.',
    'comparison.sectionTag': 'THE BREAKDOWN',
    'comparison.heading': 'Why partygoers choose DigiShot',
    'comparison.subheading': 'Better than disposable film costs and 100x more thrilling than a smartphone.',
    'comparison.feature': 'Feature',
    'comparison.digishot': 'DigiShot Camera',
    'comparison.smartphone': 'Smartphone',
    'comparison.disposableFilm': 'Disposable Film',
    'compRow.price': 'Cost per photo',
    'compRow.priceDigi': '€0 (endlessly reusable)',
    'compRow.vibe': 'Party hype & anticipation',
    'compRow.vibeDigi': 'Maximum (mystery until morning)',
    'compRow.speed': 'Speed to get photos',
    'compRow.speedDigi': 'Instant in morning via cable',
    'compRow.flash': 'Authentic Y2K flash aesthetic',
    'compRow.flashDigi': '100% hardware vintage sensor',
    'compRow.loss': 'Fear of losing expensive device',
    'compRow.lossDigi': 'Low (durable build, €60)',
    'gallery.sectionTag': 'SHOT ON DIGISHOT',
    'gallery.heading': 'No screen. No filters. Pure nostalgia.',
    'gallery.subheading': 'Real unedited moments captured directly on DigiShot.',
    'gallery.filterAll': 'All',
    'gallery.filterFestival': 'Festivals & Raves',
    'gallery.filterParty': 'House Party',
    'gallery.filterAfters': 'Afterparty 04:00+',
    'gallery.filterFlash': 'Flash & Portraits',
    'testimonials.sectionTag': 'WHAT PARTYGOERS SAY',
    'testimonials.heading': 'Stories from clubs and festivals',
    'testimonials.subheading': 'Read why our community leaves their phones in their pockets.',
    'review1.quote': '“Brought the DigiShot Blush edition to a festival and everyone kept asking where I got it! In the morning by the tent we plugged it into our phones and laughed for hours. Best buy of the summer.”',
    'review2.quote': '“Disposable cameras cost me a fortune in film processing. DigiShot has that exact same raw 2000s flash aesthetic, but in the morning I just plug it into my iPhone. Absolute purchase of the year.”',
    'review3.quote': '“The xenon flash is insane and photos have that perfect Y2K nostalgic look. The best part? Nobody at the party asks \'show me how I look\', because there\'s no screen to check haha!”',
    'faq.sectionTag': 'GOT QUESTIONS?',
    'faq.heading': 'Frequently asked questions',
    'faq.subheading': 'Everything about delivery, drop reservations, and limited edition batches.',
    'faq.q1': 'When does Drop #1 officially launch?',
    'faq.a1': 'The official drop launches in exactly 30 days (see countdown clock above). VIP Waitlist members receive a private checkout link with 2 hours early access before the public launch.',
    'faq.q2': 'Do I get a discount for joining the waitlist?',
    'faq.a2': 'Yes! All waitlist signups get a guaranteed 20% discount on their order (code DROP20) and priority reservation for their chosen colorway.',
    'faq.q3': 'How do I transfer photos to my phone?',
    'faq.a3': 'The box includes a high-speed USB-C cable (and Lightning adapter for older iPhones). Plug the camera into your phone, and photos immediately show up in your Camera Roll within 5 seconds.',
    'faq.q4': 'How long does the battery last?',
    'faq.a4': 'The built-in rechargeable Li-ion battery lasts for 500+ shots with the xenon flash firing every time. Easily covers an entire weekend festival. Charges via USB-C in 45 minutes.',
    'faq.q5': 'What is the warranty and return policy?',
    'faq.a5': 'Every DigiShot comes with a 2-year manufacturer warranty and a 14-day no-questions-asked money-back guarantee from delivery.',
    'waitlist.modalTitle': 'VIP Drop #1 Reservation',
    'waitlist.modalSubtitle': 'Drop #1 in preparation — limited 75 pieces. Register to secure priority purchase access and 20% discount.',
    'waitlist.selectVariantTitle': 'Choose your preferred edition:',
    'waitlist.namePlaceholder': 'Your Name:',
    'waitlist.emailPlaceholder': 'Your Email (for priority link):',
    'waitlist.phonePlaceholder': 'Phone Number:',
    'waitlist.submitBtn': 'Get Priority Drop Access (-20% OFF)',
    'waitlist.perk1': '2 hours early shopping window before public drop',
    'waitlist.perk2': 'Guaranteed 20% discount voucher (code DROP20)',
    'waitlist.perk3': 'Reserved inventory of your preferred edition',
    'waitlist.successTitle': 'Your VIP Waitlist Spot Is Confirmed! 🎉',
    'waitlist.successSubtitle': 'Awesome! You have been successfully added to the priority list for Drop #1.',
    'waitlist.discountLabel': 'Your guaranteed discount voucher (-20%):',
    'waitlist.successCodeNote': 'Confirmation and discount voucher have been emailed to you.',
    'waitlist.closeBtn': 'Back to Store',
    'footer.brandTagline': 'The chaos of the night captured in authentic retro style. No screens, no faking.',
    'footer.newsletterTitle': 'Want access to secret festival drops?',
    'footer.newsletterDesc': 'Drop your email for 10% off your next order and invites to secret pop-ups.',
    'footer.emailPlaceholder': 'your.email@gmail.com',
    'footer.subscribeBtn': 'Subscribe',
    'footer.subscribed': 'You\'re in the club! We sent your discount code to your email.',
    'footer.privacy': 'Privacy Policy',
    'footer.terms': 'Terms of Service',
    'footer.shippingPolicy': 'Shipping & Returns',
    'footer.copyright': '© 2026 DigiShot. All rights reserved. Built for the party generation.'
  };

  // 2. Camera Editions
  const VARIANTS = {
    blush: {
      name: 'DigiShot Blush',
      czDesc: 'Pastelově růžová & vanilkový krém. Vlajková loď a hit TikToku, perfektní k party outfitu a festivalovému třpytkovému líčení.',
      enDesc: 'Pastel Pink & Cream White. Flagship drop and TikTok favorite matching your party outfits and glitter makeup.',
      czStock: '16 ks zbývá', enStock: '16 left',
      color: '#FF70A6', glow: 'rgba(255, 112, 166, 0.45)', img: 'assets/cameras/camera-blush.svg'
    },
    white: {
      name: 'DigiShot Retro White',
      czDesc: 'Čistá křídově bílá evokující ikonické foťáky počátku milénia. Minimalismus v ryzí retro podobě.',
      enDesc: 'Clean chalk white celebrating the iconic digital cameras of the early 2000s. Pure lo-fi minimalism.',
      czStock: '12 ks zbývá', enStock: '12 left',
      color: '#CBD5E1', glow: 'rgba(203, 213, 225, 0.35)', img: 'assets/cameras/camera-white.svg'
    },
    classic: {
      name: 'DigiShot Classic',
      czDesc: 'Koňaková kůže & terakota. Nadčasová vintage estetika pro elegantní noční akce a stylové večírky.',
      enDesc: 'Cognac Leather & Terracotta. Timeless vintage vibe built for aesthetic night raves and stylish party nights.',
      czStock: '19 ks zbývá', enStock: '19 left',
      color: '#D97706', glow: 'rgba(217, 119, 6, 0.4)', img: 'assets/cameras/camera-classic.svg'
    },
    purple: {
      name: 'DigiShot Purple',
      czDesc: 'Sytě fialový odstín s noční klubovou aurou. Navrženo pro noční ravy, neonová světla a festivalový vibe.',
      enDesc: 'Deep electric purple with neon night vibes. Engineered for underground raves and festival lighting.',
      czStock: '14 ks zbývá', enStock: '14 left',
      color: '#A855F7', glow: 'rgba(168, 85, 247, 0.45)', img: 'assets/cameras/camera-purple.svg'
    },
    noir: {
      name: 'DigiShot Noir',
      czDesc: 'Matná černá & minimalistický industriální styl. Diskrétní společník na divoké klubové afterparty.',
      enDesc: 'Matte noir black & industrial stealth finish. Sleek, minimal, and party-proof companion for late-night afters.',
      czStock: '14 ks zbývá', enStock: '14 left',
      color: '#52525B', glow: 'rgba(255, 255, 255, 0.2)', img: 'assets/cameras/camera-noir.svg'
    }
  };

  let currentLang = localStorage.getItem('digishot_lang') || 'cz';
  let currentTheme = localStorage.getItem('digishot_theme') || 'dark';
  let activeVariantKey = 'blush';
  let isPhoneConnected = false;
  let audioCtx = null;
  const originalCzTexts = {};

  // 3. Web Audio Synthesizer
  function getAudioCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function playShutterSound() {
    try {
      const ctx = getAudioCtx();
      const now = ctx.currentTime;
      // Mechanical transient pop
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(820, now);
      osc.frequency.exponentialRampToValueAtTime(50, now + 0.04);
      gain.gain.setValueAtTime(0.75, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.05);

      // Noise burst for shutter curtain slap (Audio DSP white noise generation)
      const bufSize = ctx.sampleRate * 0.035;
      const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const out = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) out[i] = Math.random() * 2 - 1;
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass'; filter.frequency.value = 1600; filter.Q.value = 2.0;
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.65, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.01, now + 0.035);
      noise.connect(filter); filter.connect(noiseGain); noiseGain.connect(ctx.destination);
      noise.start(now);

      // Flash capacitor whine
      const whine = ctx.createOscillator();
      const whineGain = ctx.createGain();
      whine.type = 'sawtooth';
      whine.frequency.setValueAtTime(750, now + 0.12);
      whine.frequency.exponentialRampToValueAtTime(3200, now + 0.65);
      whineGain.gain.setValueAtTime(0, now);
      whineGain.gain.setValueAtTime(0.08, now + 0.12);
      whineGain.gain.linearRampToValueAtTime(0.12, now + 0.5);
      whineGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
      whine.connect(whineGain); whineGain.connect(ctx.destination);
      whine.start(now + 0.12); whine.stop(now + 0.72);
    } catch (_) {}
  }

  function playCableSound() {
    try {
      const ctx = getAudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.setValueAtTime(180, now);
      osc.frequency.exponentialRampToValueAtTime(50, now + 0.07);
      gain.gain.setValueAtTime(0.65, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.07);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.08);

      const click = ctx.createOscillator();
      const clickGain = ctx.createGain();
      click.type = 'triangle'; click.frequency.setValueAtTime(2400, now);
      click.frequency.exponentialRampToValueAtTime(600, now + 0.03);
      clickGain.gain.setValueAtTime(0.4, now);
      clickGain.gain.exponentialRampToValueAtTime(0.01, now + 0.03);
      click.connect(clickGain); clickGain.connect(ctx.destination);
      click.start(now); click.stop(now + 0.035);
    } catch (_) {}
  }

  // 4. Flash Trigger
  function triggerScreenFlash() {
    playShutterSound();
    const flash = document.getElementById('camera-flash-overlay');
    const hud = document.getElementById('viewfinder-hud');
    if (flash) {
      flash.classList.remove('active');
      void flash.offsetWidth;
      flash.classList.add('active');
      setTimeout(() => flash.classList.remove('active'), 160);
    }
    if (hud) {
      hud.classList.add('active');
      setTimeout(() => hud.classList.remove('active'), 1200);
    }
  }

  // 5. Language Switching
  function applyLanguage(lang) {
    currentLang = lang;
    localStorage.setItem('digishot_lang', lang);
    document.documentElement.lang = lang;

    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.getAttribute('data-i18n');
      if (!originalCzTexts[key]) originalCzTexts[key] = el.textContent;
      el.textContent = (lang === 'en' && EN[key]) ? EN[key] : originalCzTexts[key];
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (!originalCzTexts[key + '_ph']) originalCzTexts[key + '_ph'] = el.getAttribute('placeholder');
      el.setAttribute('placeholder', (lang === 'en' && EN[key]) ? EN[key] : originalCzTexts[key + '_ph']);
    });

    const label = document.getElementById('lang-current-label');
    if (label) label.textContent = lang.toUpperCase();

    selectVariant(activeVariantKey);

    const priceMain = document.getElementById('price-main-display');
    const priceOrig = document.getElementById('price-orig-display');
    if (priceMain && priceOrig) {
      priceMain.textContent = lang === 'en' ? '€60' : '1 490 Kč';
      priceOrig.textContent = lang === 'en' ? '€75' : '1 890 Kč';
    }
  }

  // 6. Theme Switching
  function applyTheme(theme) {
    currentTheme = theme;
    localStorage.setItem('digishot_theme', theme);
    const moon = document.getElementById('theme-icon-moon');
    const sun = document.getElementById('theme-icon-sun');
    if (theme === 'light') {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
      if (moon) moon.classList.add('hidden');
      if (sun) sun.classList.remove('hidden');
    } else {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
      if (sun) sun.classList.add('hidden');
      if (moon) moon.classList.remove('hidden');
    }
  }

  // 7. Variant Selection
  function selectVariant(key) {
    const v = VARIANTS[key] || VARIANTS.blush;
    activeVariantKey = key;

    const heroImg = document.getElementById('hero-camera-img');
    const heroGlow = document.getElementById('hero-dynamic-glow');
    const stageGlow = document.getElementById('hero-stage-glow');
    if (heroImg) heroImg.src = v.img;
    if (heroGlow) heroGlow.style.background = `radial-gradient(circle, ${v.glow} 0%, rgba(0,0,0,0) 70%)`;
    if (stageGlow) stageGlow.style.background = `radial-gradient(circle at 60% 50%, ${v.glow} 0%, rgba(0,0,0,0) 70%)`;

    const variantImg = document.getElementById('variant-active-image');
    const variantName = document.getElementById('variant-name-display');
    const variantDesc = document.getElementById('variant-desc-display');
    const variantStock = document.getElementById('variant-stock-badge');
    const visualPanel = document.getElementById('variant-visual-panel');

    if (variantImg) variantImg.src = v.img;
    if (variantName) variantName.textContent = v.name;
    if (variantDesc) variantDesc.textContent = currentLang === 'en' ? v.enDesc : v.czDesc;
    if (variantStock) variantStock.textContent = currentLang === 'en' ? v.enStock : v.czStock;
    if (visualPanel) visualPanel.style.background = `radial-gradient(circle at center, ${v.glow} 0%, var(--bg-surface-2) 75%)`;

    document.querySelectorAll('.color-swatch-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-variant') === key);
    });
    document.querySelectorAll('.variant-pill-option').forEach(pill => {
      pill.classList.toggle('active', pill.getAttribute('data-variant') === key);
    });
  }

  // 8. Countdown Timer
  function initCountdown() {
    const target = Date.now() + (30 * 24 * 3600 + 14 * 3600 + 28 * 60) * 1000;
    function tick() {
      let diff = Math.max(0, target - Date.now());
      const d = Math.floor(diff / 86400000); diff %= 86400000;
      const h = Math.floor(diff / 3600000); diff %= 3600000;
      const m = Math.floor(diff / 60000); diff %= 60000;
      const s = Math.floor(diff / 1000);
      const elD = document.getElementById('countdown-days');
      const elH = document.getElementById('countdown-hours');
      const elM = document.getElementById('countdown-minutes');
      const elS = document.getElementById('countdown-seconds');
      if (elD) elD.textContent = String(d).padStart(2, '0');
      if (elH) elH.textContent = String(h).padStart(2, '0');
      if (elM) elM.textContent = String(m).padStart(2, '0');
      if (elS) elS.textContent = String(s).padStart(2, '0');
    }
    tick();
    setInterval(tick, 1000);
  }

  // 9. Phone Demo
  function initPhoneDemo() {
    const plugBtn = document.getElementById('phone-cable-plug-btn');
    const label = document.getElementById('cable-btn-label');
    const idleState = document.getElementById('phone-idle-state');
    const dumpState = document.getElementById('phone-dump-state');
    const progressBar = document.getElementById('phone-sync-progress');
    const progressFill = document.getElementById('phone-progress-fill');
    if (!plugBtn) return;

    plugBtn.addEventListener('click', () => {
      playCableSound();
      if (!isPhoneConnected) {
        isPhoneConnected = true;
        label.textContent = currentLang === 'en' ? EN['howItWorks.unplugBtn'] : 'Odpojit kabel';
        if (idleState) idleState.classList.add('hidden');
        if (progressBar) progressBar.classList.remove('hidden');
        if (progressFill) progressFill.style.width = '0%';
        setTimeout(() => { if (progressFill) progressFill.style.width = '100%'; }, 50);
        setTimeout(() => {
          if (progressBar) progressBar.classList.add('hidden');
          if (dumpState) dumpState.classList.remove('hidden');
        }, 1100);
      } else {
        isPhoneConnected = false;
        label.textContent = currentLang === 'en' ? EN['howItWorks.plugBtn'] : '⚡ Zapojit kabel do telefonu';
        if (dumpState) dumpState.classList.add('hidden');
        if (progressBar) progressBar.classList.add('hidden');
        if (idleState) idleState.classList.remove('hidden');
      }
    });
  }

  // 10. Before / After Comparison Slider
  function initComparisonSlider() {
    const range = document.getElementById('comparison-range-slider');
    const after = document.getElementById('slider-after-layer');
    const handle = document.getElementById('slider-handle-line');
    if (!range || !after || !handle) return;

    function update(val) {
      after.style.clipPath = `polygon(0 0, ${val}% 0, ${val}% 100%, 0 100%)`;
      handle.style.left = `${val}%`;
    }
    range.addEventListener('input', e => update(e.target.value));

    const wrap = document.getElementById('comparison-slider-wrapper');
    if (wrap) {
      let dragging = false;
      function onMove(e) {
        if (!dragging) return;
        const rect = wrap.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const pct = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
        range.value = pct;
        update(pct);
      }
      wrap.addEventListener('mousedown', () => { dragging = true; });
      wrap.addEventListener('touchstart', () => { dragging = true; });
      window.addEventListener('mouseup', () => { dragging = false; });
      window.addEventListener('touchend', () => { dragging = false; });
      window.addEventListener('mousemove', onMove);
      window.addEventListener('touchmove', onMove);
    }
  }

  // 11. Gallery & Lightbox
  function initGallery() {
    const filters = document.querySelectorAll('.gallery-filter-btn');
    const cards = document.querySelectorAll('.photo-card');
    const modal = document.getElementById('lightbox-modal');
    const closeBtn = document.getElementById('lightbox-close-btn');
    const imgArea = document.getElementById('lightbox-img-render');
    const titleEl = document.getElementById('lightbox-title-text');
    const vibeEl = document.getElementById('lightbox-vibe-text');
    const timeEl = document.getElementById('lightbox-time-text');

    filters.forEach(btn => {
      btn.addEventListener('click', () => {
        filters.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const cat = btn.getAttribute('data-filter');
        cards.forEach(card => {
          card.style.display = (cat === 'all' || card.getAttribute('data-category') === cat) ? 'block' : 'none';
        });
      });
    });

    cards.forEach(card => {
      card.addEventListener('click', () => {
        if (titleEl) titleEl.textContent = card.getAttribute('data-title');
        if (vibeEl) vibeEl.textContent = card.getAttribute('data-vibe');
        if (timeEl) timeEl.textContent = card.getAttribute('data-time');
        const imgSrc = card.getAttribute('data-img');
        const vis = card.querySelector('.photo-inner-visual');
        if (imgArea) {
          if (imgSrc) {
            imgArea.style.background = 'transparent';
            imgArea.innerHTML = `<img src="${imgSrc}" alt="${card.getAttribute('data-title') || 'DigiShot Photo'}" style="width:100%; height:100%; object-fit:cover;" />`;
          } else if (vis) {
            imgArea.style.background = vis.style.background;
            imgArea.innerHTML = '<span style="font-size:3.5rem;">⚡</span>';
          }
        }
        if (modal) modal.classList.add('active');
      });
    });

    if (closeBtn) closeBtn.addEventListener('click', () => modal?.classList.remove('active'));
    modal?.addEventListener('click', e => { if (e.target === modal) modal.classList.remove('active'); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape') modal?.classList.remove('active'); });
  }

  // 12. FAQ Accordion
  function initFaq() {
    document.querySelectorAll('.faq-trigger').forEach(trigger => {
      trigger.addEventListener('click', () => {
        const item = trigger.closest('.faq-item');
        const wasActive = item.classList.contains('active');
        document.querySelectorAll('.faq-item').forEach(i => {
          i.classList.remove('active');
          i.querySelector('.faq-trigger')?.setAttribute('aria-expanded', 'false');
        });
        if (!wasActive) {
          item.classList.add('active');
          trigger.setAttribute('aria-expanded', 'true');
        }
      });
    });
  }

  // 13. Waitlist Forms & /api/waitlist Integration (Transparent & Compliant)
  function initWaitlist() {
    const modal = document.getElementById('waitlist-modal');
    const closeBtn = document.getElementById('modal-close-btn');
    const formView = document.getElementById('modal-form-view');
    const successView = document.getElementById('modal-success-view');
    const modalForm = document.getElementById('waitlist-modal-form');
    const heroForm = document.getElementById('hero-waitlist-form');
    const footerForm = document.getElementById('footer-newsletter-form');
    const successCloseBtn = document.getElementById('modal-success-close-btn');
    const copyBtn = document.getElementById('copy-discount-code-btn');
    const copyFeedback = document.getElementById('copy-btn-feedback');

    function openModal(prefillEmail) {
      const heroEmail = (typeof prefillEmail === 'string' && prefillEmail.trim())
        ? prefillEmail.trim()
        : (document.getElementById('hero-email-input')?.value || document.getElementById('hero-waitlist-email')?.value || '');
      const modalEmail = document.getElementById('modal-email-input') || document.getElementById('modal-email');
      if (modalEmail && heroEmail && heroEmail.trim()) {
        modalEmail.value = heroEmail.trim();
      }
      if (formView) formView.classList.remove('hidden');
      if (successView) successView.classList.add('hidden');
      modal?.classList.add('active');
      modal?.classList.remove('hidden');

      setTimeout(() => {
        const modalName = document.getElementById('modal-name-input') || document.getElementById('modal-name');
        if (modalName && !modalName.value) modalName.focus();
      }, 60);
    }
    function closeModal() {
      modal?.classList.remove('active');
      modal?.classList.add('hidden');
    }

    document.querySelectorAll('.open-waitlist-modal-btn').forEach(btn => btn.addEventListener('click', () => openModal()));
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (successCloseBtn) successCloseBtn.addEventListener('click', closeModal);
    modal?.addEventListener('click', e => { if (e.target === modal) closeModal(); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

    document.querySelectorAll('.variant-pill-option').forEach(pill => {
      pill.addEventListener('click', () => selectVariant(pill.getAttribute('data-variant')));
    });

    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText('DROP20').then(() => {
          if (copyFeedback) {
            copyFeedback.textContent = currentLang === 'en' ? '✓ Copied!' : '✓ Zkopírováno!';
            setTimeout(() => { copyFeedback.textContent = currentLang === 'en' ? '📋 Copy' : '📋 Kopírovat'; }, 2000);
          }
        }).catch(() => alert('Kód: DROP20'));
      });
    }

    async function sendSignup(payload) {
      try {
        const res = await fetch('/api/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const data = await res.json();
          return data;
        }
      } catch (err) {
        console.warn('Waitlist API request error:', err);
      }
      return { success: true, discount_code: 'DROP20', message: 'Úspěšně zařazeno na waitlist' };
    }

    if (modalForm) {
      modalForm.addEventListener('submit', async e => {
        e.preventDefault();
        const submitBtn = document.getElementById('modal-submit-btn');
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '...'; }
        const email = document.getElementById('modal-email-input')?.value || document.getElementById('modal-email')?.value;
        const name = document.getElementById('modal-name-input')?.value || document.getElementById('modal-name')?.value;
        const phone = document.getElementById('modal-phone-input')?.value || document.getElementById('modal-phone')?.value;

        await sendSignup({ email, name, phone, variant: activeVariantKey, discount_code: 'DROP20', source: 'modal' });

        formView?.classList.add('hidden');
        successView?.classList.remove('hidden');
        const heroCard = document.getElementById('hero-success-card');
        if (heroForm) heroForm.classList.add('hidden');
        if (heroCard) heroCard.classList.remove('hidden');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = currentLang === 'en' ? EN['waitlist.submitBtn'] : 'Získat přednostní přístup k dropu (sleva -20 %)';
        }
      });
    }

    if (heroForm) {
      heroForm.addEventListener('submit', e => {
        e.preventDefault();
        const email = document.getElementById('hero-email-input')?.value || document.getElementById('hero-waitlist-email')?.value || '';
        openModal(email);
      });
      const heroSubmitBtn = document.getElementById('hero-submit-btn');
      if (heroSubmitBtn) {
        heroSubmitBtn.addEventListener('click', e => {
          e.preventDefault();
          const email = document.getElementById('hero-email-input')?.value || document.getElementById('hero-waitlist-email')?.value || '';
          openModal(email);
        });
      }
    }

    if (footerForm) {
      footerForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = document.getElementById('footer-email-input')?.value;
        await sendSignup({ email, source: 'footer' });
        footerForm.classList.add('hidden');
        document.getElementById('footer-newsletter-success')?.classList.remove('hidden');
      });
    }
  }

  // 14. Event Bindings & Init
  function init() {
    document.getElementById('lang-toggle-btn')?.addEventListener('click', () => applyLanguage(currentLang === 'cz' ? 'en' : 'cz'));
    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => applyTheme(currentTheme === 'dark' ? 'light' : 'dark'));
    document.getElementById('hero-flash-btn')?.addEventListener('click', triggerScreenFlash);

    document.querySelectorAll('.color-swatch-btn').forEach(btn => {
      btn.addEventListener('click', () => selectVariant(btn.getAttribute('data-variant')));
    });

    const mobileBtn = document.getElementById('mobile-menu-btn');
    const nav = document.querySelector('.nav-links');
    mobileBtn?.addEventListener('click', () => {
      nav?.classList.toggle('active');
      if (nav?.classList.contains('active')) {
        nav.style.display = 'flex'; nav.style.flexDirection = 'column'; nav.style.position = 'absolute';
        nav.style.top = '4.25rem'; nav.style.left = '0'; nav.style.right = '0';
        nav.style.background = 'var(--bg-surface)'; nav.style.padding = '1.5rem';
        nav.style.borderBottom = '1px solid var(--border-medium)';
      } else if (nav) {
        nav.style.display = '';
      }
    });

    applyLanguage(currentLang);
    applyTheme(currentTheme);
    selectVariant(activeVariantKey);
    initCountdown();
    initPhoneDemo();
    initComparisonSlider();
    initGallery();
    initFaq();
    initWaitlist();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
