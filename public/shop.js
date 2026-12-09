import { I18N } from './i18n.js';
import { renderPricing, setShopPrice, stockLabel } from './product.js';
import { createShopCountdown, shopOpeningDelay, shopOpeningMessage } from './shop-opening.js';

// The storefront now sells directly; historical waitlist records stay private.
Object.assign(I18N.cz, {
  navCta: 'Objednat foťák →', heroSubmitBtn: 'Objednat foťák →',
  heroMicrocopy: '',
  heroStep1: 'Vyber si barvu svého DigiShot.', heroStep2: 'Vyplň adresu a potvrď objednávku.',
  heroStep3: 'Zaplať QR kódem. Po přijetí platby připravíme tvoji zásilku.',
  variantsReserveBtn: 'Objednat foťák →', mobileRemainingLabel: 'QR PLATBA · CZK',
  footerNewsletterTitle: 'Tvůj další příběh začíná tady.',
  footerNewsletterDesc: 'Vyber si svou edici DigiShot a objednej rovnou na webu.', footerSubscribeBtn: 'Objednat foťák →',
});
Object.assign(I18N.en, {
  navCta: 'Order camera →', heroSubmitBtn: 'Order camera →',
  heroMicrocopy: '',
  heroStep1: 'Choose your DigiShot colour.', heroStep2: 'Add your address and place your order.',
  heroStep3: 'Pay by QR code. We prepare your shipment after receiving payment.',
  variantsReserveBtn: 'Order camera →', mobileRemainingLabel: 'QR PAYMENT · CZK',
  footerNewsletterTitle: 'Your next story starts here.',
  footerNewsletterDesc: 'Choose your DigiShot edition and order directly on the site.', footerSubscribeBtn: 'Order camera →',
});

export function createShop({ getLanguage, getVariant }) {
  let settings, refreshTimer;
  const countdown = createShopCountdown(document.getElementById('shop-countdown'), getLanguage);
  function render() {
    document.querySelectorAll('[data-order-link]').forEach(link => {
      link.setAttribute('href', `/order?variant=${encodeURIComponent(getVariant())}`);
    });
    const en = getLanguage() === 'en';
    for (const [id, text] of [
      ['footer-newsletter-title', en ? 'Your next story starts here.' : 'Tvůj další příběh začíná tady.'],
      ['footer-newsletter-desc', en ? 'Choose your DigiShot edition and order directly on the site.' : 'Vyber si svou edici DigiShot a objednej rovnou na webu.'],
      ['footer-subscribe-btn-text', en ? 'Order camera →' : 'Objednat foťák →'],
      ['variant-payment-badge', en ? 'Apple Pay · Google Pay · card · bank transfer' : 'Apple Pay · Google Pay · karta · převod'],
      ['film-title', en ? 'Straight out of the camera' : 'Fotky přímo z foťáku'],
      ['pay-method-card', en ? 'Card' : 'Karta'],
      ['pay-method-bank', en ? 'Bank transfer' : 'Převod'],
    ]) { const element = document.getElementById(id); if (element) element.textContent = text; }
    const microcopy = document.getElementById('hero-microcopy');
    if (microcopy) microcopy.textContent = settings?.opens_at
      ? shopOpeningMessage(settings.opens_at, getLanguage()) : I18N[en ? 'en' : 'cz'].heroMicrocopy;
    const stockText = stockLabel(settings?.stock?.[getVariant()], getLanguage());
    document.querySelectorAll('[data-stock-status]').forEach(element => {
      element.hidden = !stockText;
      if (element.textContent !== stockText) element.textContent = stockText;
    });
    countdown.render();
  }
  async function refresh() {
    clearTimeout(refreshTimer);
    try {
      const response = await fetch('/api/shop/config', { cache: 'no-store' });
      if (!response.ok) throw new Error('Shop configuration unavailable');
      settings = await response.json(); countdown.update(settings);
      setShopPrice(settings.price_cents); renderPricing('CZK'); render();
      const delay = shopOpeningDelay(settings);
      if (delay !== null) refreshTimer = setTimeout(refresh, delay);
    } catch {
      if (settings?.opens_at) refreshTimer = setTimeout(refresh, 5000);
    }
  }
  function init() {
    render();
    document.querySelectorAll('#site-preferences select')[1]?.remove();
    const euro = document.getElementById('currency-eur'); if (euro) euro.hidden = true;
    void refresh();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void refresh();
    });
  }
  return { init, render };
}
