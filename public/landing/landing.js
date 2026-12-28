import { getPreference, initPreferences } from '../preferences.js';
import { renderPricing, setShopPrice, stockAnnouncement } from '../product.js';
let settings;
const copy = {
  cz: { 'landing-title': 'Cvak. Blesk. Hotovo.', 'landing-subtitle': 'Foťák bez displeje. Fotky jako z roku 2005. Tvůj příští příběh začíná tady.',
    'landing-cta-text': 'Objednat foťák →', 'landing-microcopy': 'Vybereš barvu, vyplníš adresu a zaplatíš pohodlně kartou.' },
  en: { 'landing-title': 'Snap. Flash. Done.', 'landing-subtitle': 'A screenless camera. Photos like it’s 2005. Your next story starts here.',
    'landing-cta-text': 'Order camera →', 'landing-microcopy': 'Choose your colour, add your address and pay by card.' },
};
function render(lang) {
  document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
  document.title = 'DigiShot | ' + (lang === 'en' ? 'Your next story' : 'Tvůj další příběh');
  for (const [id, text] of Object.entries(copy[lang] || copy.cz)) { const el = document.getElementById(id); if (el) el.textContent = text; }
  const availability = document.getElementById('landing-availability');
  availability.textContent = stockAnnouncement(settings, lang);
  availability.hidden = !availability.textContent;
}
if (getPreference('digishot_theme') === 'light') document.documentElement.classList.remove('dark');
initPreferences({ onLanguage: render, onCurrency() {} });
document.querySelectorAll('#site-preferences select')[1]?.remove();
render(getPreference('digishot_lang') === 'en' ? 'en' : 'cz');
fetch('/api/shop/config', { cache: 'no-store' }).then(async response => {
  if (!response.ok) return;
  settings = await response.json();
  setShopPrice(settings.price_cents);
  renderPricing('CZK');
  render(document.documentElement.lang === 'en' ? 'en' : 'cz');
}).catch(() => {});
