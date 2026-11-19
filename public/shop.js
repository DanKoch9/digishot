import { I18N } from './i18n.js';
import { renderPricing, setShopPrice } from './product.js';

// The storefront now sells directly; historical waitlist records stay private.
Object.assign(I18N.cz, {
  navCta: 'Objednat foťák →', heroSubmitBtn: 'Objednat foťák →',
  heroMicrocopy: 'Vybereš barvu, vyplníš adresu a zaplatíš QR kódem.',
  heroStep1: 'Vyber si barvu svého DigiShot.', heroStep2: 'Vyplň adresu a potvrď objednávku.',
  heroStep3: 'Zaplať QR kódem. Po přijetí platby připravíme tvoji zásilku.',
  variantsReserveBtn: 'Objednat foťák →', mobileRemainingLabel: 'QR PLATBA · CZK',
  footerNewsletterTitle: 'Tvůj další příběh začíná tady.',
  footerNewsletterDesc: 'Vyber si svou edici DigiShot a objednej rovnou na webu.', footerSubscribeBtn: 'Objednat foťák →',
});
Object.assign(I18N.en, {
  navCta: 'Order camera →', heroSubmitBtn: 'Order camera →',
  heroMicrocopy: 'Choose your colour, add your address and pay by QR code.',
  heroStep1: 'Choose your DigiShot colour.', heroStep2: 'Add your address and place your order.',
  heroStep3: 'Pay by QR code. We prepare your shipment after receiving payment.',
  variantsReserveBtn: 'Order camera →', mobileRemainingLabel: 'QR PAYMENT · CZK',
  footerNewsletterTitle: 'Your next story starts here.',
  footerNewsletterDesc: 'Choose your DigiShot edition and order directly on the site.', footerSubscribeBtn: 'Order camera →',
});

export function createShop({ getLanguage, getVariant }) {
  function render() {
    document.querySelectorAll('[data-order-link]').forEach(link => {
      link.setAttribute('href', `/order?variant=${encodeURIComponent(getVariant())}`);
    });
    const en = getLanguage() === 'en';
    for (const [id, text] of [
      ['footer-newsletter-title', en ? 'Your next story starts here.' : 'Tvůj další příběh začíná tady.'],
      ['footer-newsletter-desc', en ? 'Choose your DigiShot edition and order directly on the site.' : 'Vyber si svou edici DigiShot a objednej rovnou na webu.'],
      ['footer-subscribe-btn-text', en ? 'Order camera →' : 'Objednat foťák →'],
      ['variant-payment-badge', en ? 'QR PAYMENT · DIRECTLY ON THE SITE' : 'QR PLATBA · PŘÍMO NA WEBU'],
    ]) { const element = document.getElementById(id); if (element) element.textContent = text; }
  }
  function init() {
    render();
    document.querySelectorAll('#site-preferences select')[1]?.remove();
    const euro = document.getElementById('currency-eur'); if (euro) euro.hidden = true;
    void fetch('/api/shop/config', { cache: 'no-store' }).then(async response => {
      if (!response.ok) return;
      const settings = await response.json(); setShopPrice(settings.price_cents); renderPricing('CZK');
    }).catch(() => {});
  }
  return { init, render };
}
