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
