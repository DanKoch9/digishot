export function shopOpeningMessage(opensAt, language) {
  const opening = new Date(opensAt);
  if (!Number.isFinite(opening.getTime())) return '';
  const time = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'cs-CZ', {
    timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(opening);
  return language === 'en' ? `Orders open ${time} (Prague time).` : `Objednávky spouštíme ${time} (čas v Praze).`;
}

// Use the server's clock so a customer's device clock cannot delay the launch.
export function shopOpeningDelay(config) {
  if (config.enabled || !config.opens_at) return null;
  const remaining = Date.parse(config.opens_at) - Date.parse(config.server_time);
  return Number.isFinite(remaining) ? Math.min(2_147_483_647, Math.max(250, remaining + 250)) : null;
}

export function formatShopCountdown(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

export function createShopCountdown(element, getLanguage) {
  if (!element) return { update() {}, render() {} };
  let remaining = 0, started = 0, interval;
  function render() {
    if (element.hidden) return;
    const en = getLanguage() === 'en';
    element.setAttribute('aria-label', en ? 'Time until orders open' : 'Čas do spuštění objednávek');
    element.querySelector('[data-countdown-label]').textContent = en ? 'Launching in' : 'Spouštíme za';
    element.querySelector('[data-countdown-value]').textContent = formatShopCountdown(remaining - (performance.now() - started));
  }
  function update(config) {
    clearInterval(interval);
    remaining = Date.parse(config.opens_at) - Date.parse(config.server_time);
    element.hidden = !!config.enabled || !config.opens_at || !Number.isFinite(remaining);
    if (element.hidden) return;
    started = performance.now(); render();
    interval = setInterval(render, 1000);
  }
  return { update, render };
}
