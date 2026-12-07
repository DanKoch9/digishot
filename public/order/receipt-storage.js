const key = 'digishot.current-order.v2';
const legacyKey = 'digishot.current-order.v1';
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[0-9a-f]{64}$/i;

function credentials(value) {
  if (!value || typeof value !== 'object'
    || typeof value.request_id !== 'string' || typeof value.receipt_token !== 'string'
    || !requestIdPattern.test(value.request_id) || !tokenPattern.test(value.receipt_token)) return null;
  // Store only the receipt capability, never contact fields or API responses.
  return { request_id: value.request_id, receipt_token: value.receipt_token };
}

export function saveReceiptCredentials(value, browser = globalThis) {
  const safe = credentials(value);
  if (!safe) return false;
  try { browser.sessionStorage.setItem(key, JSON.stringify(safe)); return true; } catch { return false; }
}

export function restoreReceiptCredentials(browser = globalThis) {
  // Older versions retained this capability indefinitely across browser sessions.
  try { browser.localStorage.removeItem(legacyKey); } catch {}
  try {
    const safe = credentials(JSON.parse(browser.sessionStorage.getItem(key)));
    if (!safe) browser.sessionStorage.removeItem(key);
    return safe;
  } catch { return null; }
}

export function forgetReceiptCredentials(browser = globalThis) {
  try { browser.sessionStorage.removeItem(key); } catch {}
  try { browser.localStorage.removeItem(legacyKey); } catch {}
}
