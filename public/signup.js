// Keep validation aligned with the waitlist API.
const EMAIL_PATTERN = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export function isValidEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  return email.length <= 254 && EMAIL_PATTERN.test(email);
}

export function getPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function setPreference(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

export function showEmailError(input, message, error) {
  input?.setAttribute('aria-invalid', String(Boolean(message)));
  if (error) {
    error.innerText = message;
    error.classList.toggle('hidden', !message);
  }
  if (message) input?.focus();
}

export function hasAcknowledgement() {
  if (getPreference('digishot_waitlist_acknowledgement') === 'true') return true;
  try { return Boolean(JSON.parse(getPreference('digishot_vip_pass'))); } catch { return false; }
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
