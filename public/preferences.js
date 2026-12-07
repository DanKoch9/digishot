export function getPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function setPreference(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

export function priceText(text, currency) {
  // Copy stays translated by language; amounts follow the currency preference.
  return text
    .replace(/1 490 Kč \/ 60 €|€60 \/ 1,490 CZK|1 490 Kč \(60 €\)|€60 \(1,490 CZK\)/g, '{price}')
    .replace(/1 890 Kč|1,890 CZK|€75|75 €/g, '{regular}')
    .replace(/1 490 Kč|1,490 CZK|€60|60 €/g, '{price}')
    .replaceAll('{price}', currency === 'EUR' ? '60 €' : '1 490 Kč')
    .replaceAll('{regular}', currency === 'EUR' ? '75 €' : '1 890 Kč');
}

function themeIcon(dark) {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) icon.setAttribute(name, value);
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', dark ? 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z'
    : 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5');
  icon.append(path);
  if (!dark) {
    const circle = document.createElementNS(namespace, 'circle');
    circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '4');
    icon.append(circle);
  }
  return icon;
}

export function initPreferences({ onLanguage, onCurrency }) {
  const root = document.getElementById('site-preferences');
  if (!root) return;
  root.className = 'site-preferences';
  const language = document.createElement('select');
  const currency = document.createElement('select');
  const theme = document.createElement('button');
  for (const [value, label] of [['cz', 'CZ'], ['en', 'EN']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    language.append(option);
  }
  for (const [value, label] of [['CZK', 'Kč'], ['EUR', '€']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    currency.append(option);
  }
  theme.type = 'button';
  function render() {
    const en = getPreference('digishot_lang') === 'en';
    language.value = en ? 'en' : 'cz';
    currency.value = getPreference('digishot_currency') === 'EUR' ? 'EUR' : 'CZK';
    language.setAttribute('aria-label', en ? 'Language' : 'Jazyk');
    currency.setAttribute('aria-label', en ? 'Currency' : 'Měna');
    const dark = document.documentElement.classList.contains('dark');
    theme.replaceChildren(themeIcon(dark));
    theme.setAttribute('aria-label', en ? 'Dark theme' : 'Tmavý režim');
    theme.setAttribute('aria-pressed', String(dark));
  }
  language.addEventListener('change', () => {
    setPreference('digishot_lang', language.value);
    onLanguage(language.value);
    render();
  });
  currency.addEventListener('change', () => {
    setPreference('digishot_currency', currency.value);
    onCurrency(currency.value);
    render();
  });
  theme.addEventListener('click', () => {
    const dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    setPreference('digishot_theme', dark ? 'dark' : 'light');
    render();
  });
  root.replaceChildren(language, currency, theme);
  render();
}
