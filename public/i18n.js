export const I18N = {
  cz: {
    navVariants: 'Barevné edice',
    navGallery: 'Galerie fotek',
    navCta: 'Objednat foťák →',
    heroTitle: 'DigiShot',
    heroSubtitle: 'Digitální foťák bez displeje.',
    payMethodCard: 'Karta',
    variantsHeading: 'Vyber si barvu',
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
    galleryHeading: 'Vyfoceno na DigiShot',
    galleryScenes: {
      'shot1-lightbox': 'Dívka s kabelkou v noční ulici',
      'shot2-lightbox': 'Parta přátel v noční ulici',
      'shot3-lightbox': 'Kamarádky na promenádě mezi palmami',
      'shot4-lightbox': 'Selfie v zrcadle s bleskem',
    },
    footerSupportTitle: 'Zákaznická podpora',
    footerCopyright: '© 2026 DigiShot. Všechna práva vyhrazena.',
    footerPrivacy: 'Zásady ochrany osobních údajů',
    footerTerms: 'Obchodní podmínky',
  },
  en: {
    navVariants: 'Color Editions',
    navGallery: 'Photo Gallery',
    navCta: 'Order camera →',
    heroTitle: 'DigiShot',
    heroSubtitle: 'A digital camera with no screen.',
    payMethodCard: 'Card',
    variantsHeading: 'Choose your color',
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
    galleryHeading: 'Shot on DigiShot',
    galleryScenes: {
      'shot1-lightbox': 'Girl with a handbag on a street at night',
      'shot2-lightbox': 'Friends on a street at night',
      'shot3-lightbox': 'Friends on a palm-lined promenade',
      'shot4-lightbox': 'Mirror selfie with flash',
    },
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
  const hTitle = document.getElementById('hero-title');
  if (hTitle) hTitle.innerText = t.heroTitle;
  const hSub = document.getElementById('hero-subtitle');
  if (hSub) hSub.innerText = t.heroSubtitle;
  const hSubBtn = document.getElementById('hero-submit-btn-text');
  if (hSubBtn) hSubBtn.innerText = t.navCta;
  const payMethodCard = document.getElementById('pay-method-card');
  if (payMethodCard) payMethodCard.textContent = t.payMethodCard;

  // Variants
  const vHead = document.getElementById('variants-heading');
  if (vHead) vHead.innerText = t.variantsHeading;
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
  const gHead = document.getElementById('gallery-heading');
  if (gHead) gHead.innerText = t.galleryHeading;
  document.querySelectorAll('.gallery-card').forEach(card => {
    const title = t.galleryScenes[card.dataset.img];
    card.dataset.title = title;
    card.setAttribute('aria-label', lang === 'en' ? `Open photo: ${title}` : `Otevřít fotku: ${title}`);
    card.querySelector('img').alt = title;
  });

  // Footer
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
