export const I18N = {
  cz: {
    navVariants: 'Barevné edice',
    navGallery: 'Galerie fotek',
    navCta: 'Objednat foťák →',
    heroBadge: 'DIGICAM COMEBACK JE TADY',
    heroTitle: 'DigiShot',
    heroSubtitle: 'Digitální foťák bez displeje.',
    payMethodCard: 'Karta',
    heroChooseColor: 'Vyber si svůj styl:',
    heroChip1: 'Bez displeje',
    heroChip2: 'Xenonový blesk',
    heroChip3: 'Do mobilu za 5 s přes USB‑C',
    heroChip4: 'Karta na ~500 fotek v balení',
    variantsTag: '5 IKONICKÝCH EDIC',
    variantsHeading: 'Vyber si barvu',
    variantsSubheading: 'Všechny varianty mají drsný retro blesk a okamžité USB-C propojení s mobilem.',
    variantsSelectColor: 'Zvolit barvu:',
    specNoScreenTitle: 'Bez displeje',
    specNoScreenDesc: 'Fotky si prohlédneš až po přenosu.',
    specFlashTitle: 'Xenonový blesk',
    specFlashDesc: 'Přímý blesk pro focení ve tmě.',
    specUsbTitle: 'USB-C',
    specUsbDesc: 'Přenos fotek do mobilu a nabíjení.',
    boxTitle: 'V balení',
    boxItems: [
      'Fotoaparát DigiShot',
      'MicroSD karta (až 500 fotek)',
      'USB-C kabel',
      'Nastavitelný řemínek na zápěstí'
    ],
    galleryTag: 'SHOT ON DIGISHOT',
    galleryHeading: 'Vyfoceno na DigiShot',
    galleryScenes: {
      'shot1-lightbox': 'Dívka s kabelkou v noční ulici',
      'shot2-lightbox': 'Parta přátel v noční ulici',
      'shot3-lightbox': 'Kamarádky na promenádě mezi palmami',
      'shot4-lightbox': 'Selfie v zrcadle s bleskem',
    },
    gallerySubheading: 'Reálné momenty pořízené přímo fotoaparátem DigiShot.',
    footerTagline: 'Tajemství noci zachycené v retro stylu. Žádné displeje, žádné přetvářky.',
    footerSupportTitle: 'Zákaznická podpora',
    footerCopyright: '© 2026 DigiShot. Všechna práva vyhrazena.',
    footerPrivacy: 'Zásady ochrany osobních údajů',
    footerTerms: 'Obchodní podmínky',
  },
  en: {
    navVariants: 'Color Editions',
    navGallery: 'Photo Gallery',
    navCta: 'Order camera →',
    heroBadge: 'THE DIGICAM COMEBACK IS HERE',
    heroTitle: 'DigiShot',
    heroSubtitle: 'A digital camera with no screen.',
    payMethodCard: 'Card',
    heroChooseColor: 'Pick your style:',
    heroChip1: 'No screen',
    heroChip2: 'Xenon flash',
    heroChip3: 'To your phone in 5 s via USB‑C',
    heroChip4: 'Card for ~500 photos included',
    variantsTag: '5 ICONIC EDITIONS',
    variantsHeading: 'Choose your color',
    variantsSubheading: 'All variants feature a harsh retro flash and instant USB-C phone sync.',
    variantsSelectColor: 'Select Color:',
    specNoScreenTitle: 'No screen',
    specNoScreenDesc: 'See your photos after transferring them.',
    specFlashTitle: 'Xenon flash',
    specFlashDesc: 'Direct flash for shooting in the dark.',
    specUsbTitle: 'USB-C',
    specUsbDesc: 'Transfer photos to your phone and charge the camera.',
    boxTitle: 'In the box',
    boxItems: [
      'DigiShot camera',
      'MicroSD card (up to 500 photos)',
      'USB-C cable',
      'Adjustable wrist strap'
    ],
    galleryTag: 'SHOT ON DIGISHOT',
    galleryHeading: 'Shot on DigiShot',
    galleryScenes: {
      'shot1-lightbox': 'Girl with a handbag on a street at night',
      'shot2-lightbox': 'Friends on a street at night',
      'shot3-lightbox': 'Friends on a palm-lined promenade',
      'shot4-lightbox': 'Mirror selfie with flash',
    },
    gallerySubheading: 'Real chaotic moments captured directly with DigiShot.',
    footerTagline: 'The secret of the night captured in lo-fi retro style. No screens, no faking.',
    footerSupportTitle: 'Customer support',
    footerCopyright: '© 2026 DigiShot. All rights reserved.',
    footerPrivacy: 'Privacy Policy',
    footerTerms: 'Terms & Conditions',
  }
};

export function renderTranslations(lang) {
  if (!I18N[lang]) lang = 'cz';
  document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
  const t = I18N[lang];
  document.title = lang === 'en' ? 'DigiShot | Retro camera without a screen' : 'DigiShot | Retro foťák bez displeje';
  // Header
  const navV = document.getElementById('nav-variants');
  if (navV) navV.innerText = t.navVariants;
  const navG = document.getElementById('nav-gallery');
  if (navG) navG.innerText = t.navGallery;
  document.querySelectorAll('.btn-order-label').forEach(el => (el.innerText = t.navCta));

  // Language indicator & button states synchronization
  const curCode = document.getElementById('current-lang-code');
  if (curCode) curCode.innerText = lang.toUpperCase();

  document.querySelectorAll('.lang-option-btn').forEach(b => {
    const isSelected = b.getAttribute('data-lang') === lang;
    b.setAttribute('aria-pressed', String(isSelected));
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
    b.setAttribute('aria-pressed', String(isSelected));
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
  const hSubBtn = document.getElementById('hero-submit-btn-text');
  if (hSubBtn) hSubBtn.innerText = t.navCta;
  const payMethodCard = document.getElementById('pay-method-card');
  if (payMethodCard) payMethodCard.textContent = t.payMethodCard;
  for (let i = 1; i <= 4; i++) {
    const chip = document.getElementById(`hero-chip-${i}`);
    if (chip && t[`heroChip${i}`]) chip.innerText = t[`heroChip${i}`];
  }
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
  if (vRes) vRes.innerText = t.navCta;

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
          li.textContent = item;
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
    const title = t.galleryScenes[card.dataset.img];
    card.dataset.title = title;
    card.setAttribute('aria-label', lang === 'en' ? `Open photo: ${title}` : `Otevřít fotku: ${title}`);
    card.querySelector('img').alt = title;
  });

  // Footer
  const fTag = document.getElementById('footer-tagline');
  if (fTag) fTag.innerText = t.footerTagline;
  const fOrder = document.getElementById('footer-order-btn-text');
  if (fOrder) fOrder.innerText = t.navCta;
  const fSupport = document.getElementById('footer-support-title');
  if (fSupport) fSupport.innerText = t.footerSupportTitle;
  const fCopy = document.getElementById('footer-copyright');
  if (fCopy) fCopy.innerText = t.footerCopyright;
  const fLinkVar = document.getElementById('footer-link-variants');
  if (fLinkVar) fLinkVar.innerText = t.navVariants;
  const fLinkGal = document.getElementById('footer-link-gallery');
  if (fLinkGal) fLinkGal.innerText = t.navGallery;
  const fPriv = document.getElementById('footer-privacy');
  if (fPriv) {
    fPriv.innerText = t.footerPrivacy;
    fPriv.setAttribute('href', `/privacy.html?lang=${lang}`);
  }
  const fTerms = document.getElementById('footer-terms');
  if (fTerms) {
    fTerms.innerText = t.footerTerms;
    fTerms.setAttribute('href', `/terms.html?lang=${lang}`);
  }

}
