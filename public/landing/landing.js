import { getPreference, initPreferences } from '../preferences.js';
import { renderPricing, setShopPrice } from '../product.js';

const copy = {
  cz: {
    subtitle: 'Digitální foťák bez displeje',
    order: 'Objednat foťák →',
    proof: 'Vyfoceno na DigiShot',
    photo: 'Parta přátel v noční ulici',
  },
  en: {
    subtitle: 'A digital camera with no screen',
    order: 'Order camera →',
    proof: 'Shot on DigiShot',
    photo: 'Friends on a street at night',
  },
};

function render(lang) {
  document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
  const { subtitle, order, proof, photo } = copy[lang];
  document.title = `DigiShot | ${subtitle}`;
  document.getElementById('landing-subtitle').textContent = subtitle;
  document.getElementById('landing-cta-text').textContent = order;
  document.getElementById('landing-proof-heading').textContent = proof;
  document.getElementById('landing-proof-photo').alt = photo;
}

if (getPreference('digishot_theme') === 'light') document.documentElement.classList.remove('dark');
initPreferences({ onLanguage: render, onCurrency() {} });
document.querySelectorAll('#site-preferences select')[1]?.remove();
render(getPreference('digishot_lang') === 'en' ? 'en' : 'cz');

fetch('/api/shop/config', { cache: 'no-store' }).then(async response => {
  if (!response.ok) return;
  const { price_cents } = await response.json();
  if (!Number.isSafeInteger(price_cents) || price_cents <= 0) return;
  setShopPrice(price_cents);
  renderPricing('CZK');
  document.getElementById('hero-discount-price').hidden = false;
}).catch(() => {});
