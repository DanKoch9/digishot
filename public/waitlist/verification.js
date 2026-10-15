import { I18N } from '../i18n.js';

export function createVerification({ getLanguage, isSubmitting, onTokenChange }) {
  // The token is single use. Only the modal can submit a committed waitlist signup.
  let turnstileToken = '';
  let turnstileWidgetId = null;
  let turnstileLoading = null;
  let turnstileScriptPromise = null;
  let turnstileStatusKey = 'turnstileLoading';

  function updateTurnstileStatus(key = turnstileStatusKey) {
    turnstileStatusKey = key;
    const container = document.getElementById('modal-turnstile');
    if (container) container.classList.toggle('hidden', key === 'turnstileReady');
    const status = document.getElementById('modal-turnstile-status');
    if (status) status.innerText = I18N[getLanguage()][key];
    const retry = document.getElementById('modal-turnstile-retry');
    if (retry) {
      retry.innerText = I18N[getLanguage()].turnstileRetry;
      retry.disabled = isSubmitting();
      retry.classList.toggle('hidden', ['turnstileLoading', 'turnstileWaiting', 'turnstileReady'].includes(key));
    }
    onTokenChange();
  }

  function resetTurnstile(key = 'turnstileWaiting') {
    turnstileToken = '';
    updateTurnstileStatus(key);
    if (turnstileWidgetId !== null && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch (e) {
        turnstileWidgetId = null;
        updateTurnstileStatus('turnstileUnavailable');
      }
    }
  }

  function loadTurnstileScript() {
    if (window.turnstile) return Promise.resolve();
    if (turnstileScriptPromise) return turnstileScriptPromise;
    turnstileScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      const timeout = setTimeout(fail, 15000);
      function fail() {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        script.remove();
        reject(new Error('TURNSTILE_UNAVAILABLE'));
      }
      script.onerror = fail;
      script.onload = () => {
        if (!window.turnstile) return fail();
        // The load event signals readiness; ready() rejects async/defer scripts.
        clearTimeout(timeout);
        resolve();
      };
      document.head.appendChild(script);
    }).catch(error => {
      turnstileScriptPromise = null;
      throw error;
    });
    return turnstileScriptPromise;
  }

  async function prepare({ reset = false } = {}) {
    if (turnstileWidgetId !== null) {
      if (reset && !isSubmitting()) resetTurnstile();
      return;
    }
    if (turnstileLoading) return turnstileLoading;
    turnstileToken = '';
    updateTurnstileStatus('turnstileLoading');
    turnstileLoading = (async () => {
      try {
        const response = await fetch('/api/waitlist/config', {
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error('TURNSTILE_UNAVAILABLE');
        const config = await response.json();
        if (typeof config.sitekey !== 'string' || !config.sitekey.trim()) throw new Error('TURNSTILE_UNAVAILABLE');
        await loadTurnstileScript();
        const container = document.getElementById('modal-turnstile');
        if (!container) throw new Error('TURNSTILE_UNAVAILABLE');
        updateTurnstileStatus('turnstileWaiting');
        turnstileWidgetId = window.turnstile.render(container, {
          sitekey: config.sitekey,
          action: 'waitlist_signup',
          language: getLanguage() === 'cz' ? 'cs' : 'en',
          theme: 'auto',
          size: 'flexible',
          'response-field': false,
          'refresh-expired': 'manual',
          callback: token => {
            turnstileToken = typeof token === 'string' && token.length <= 2048 ? token : '';
            updateTurnstileStatus(turnstileToken ? 'turnstileReady' : 'turnstileInvalid');
          },
          'expired-callback': () => resetTurnstile('turnstileExpired'),
          'timeout-callback': () => resetTurnstile('turnstileExpired'),
          'error-callback': () => {
            turnstileToken = '';
            updateTurnstileStatus('turnstileError');
            return true;
          }
        });
      } catch (e) {
        turnstileToken = '';
        updateTurnstileStatus('turnstileUnavailable');
      } finally {
        turnstileLoading = null;
      }
    })();
    return turnstileLoading;
  }

  return { prepare, getToken: () => turnstileToken, reset: resetTurnstile, render: updateTurnstileStatus };
}
