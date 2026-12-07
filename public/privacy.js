(() => {
  const supported = language => language === 'cz' || language === 'en';
  const requested = new URLSearchParams(window.location.search).get('lang');
  let savedLanguage;
  let savedTheme;
  try {
    savedLanguage = localStorage.getItem('digishot_lang');
    savedTheme = localStorage.getItem('digishot_theme');
  } catch {}

  const language = supported(requested) ? requested : supported(savedLanguage) ? savedLanguage : 'cz';
  document.documentElement.lang = language === 'en' ? 'en' : 'cs';
  document.documentElement.classList.toggle('dark', savedTheme === 'dark'
    || (savedTheme !== 'light' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)));
  const titles = document.documentElement.dataset || {};
  document.title = language === 'en'
    ? (titles.titleEn || 'Privacy Policy | DigiShot')
    : (titles.titleCz || 'Zásady ochrany osobních údajů | DigiShot');
  document.getElementById('privacy-back-link').textContent = language === 'en' ? '← Back to DigiShot' : '← Zpět na DigiShot';

  document.querySelectorAll('[data-policy-language]').forEach(article => {
    article.hidden = article.dataset.policyLanguage !== language;
  });
  document.querySelectorAll('[data-policy-locale]').forEach(link => {
    link.setAttribute('aria-current', String(link.dataset.policyLocale === language));
  });
  try {
    localStorage.setItem('digishot_lang', language);
  } catch {}
})();
