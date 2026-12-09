import { renderPricing, setShopPrice, stockLabel } from './product.js';
import { createShopCountdown, shopOpeningDelay, shopOpeningMessage } from './shop-opening.js';

export function createShop({ getLanguage, getVariant }) {
  let settings, refreshTimer;
  const countdown = createShopCountdown(document.getElementById('shop-countdown'), getLanguage);
  function render() {
    document.querySelectorAll('[data-order-link]').forEach(link => {
      link.setAttribute('href', `/order?variant=${encodeURIComponent(getVariant())}`);
    });
    const en = getLanguage() === 'en';
    const filmTitle = document.getElementById('film-title');
    if (filmTitle) filmTitle.textContent = en ? 'Straight out of the camera' : 'Fotky přímo z foťáku';
    const microcopy = document.getElementById('hero-microcopy');
    if (microcopy) microcopy.textContent = settings?.opens_at
      ? shopOpeningMessage(settings.opens_at, getLanguage()) : '';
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
