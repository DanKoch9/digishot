import { getPreference, setPreference } from './signup.js';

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
    theme.textContent = dark ? '☾' : '☀';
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
