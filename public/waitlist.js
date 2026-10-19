import { I18N } from './i18n.js';
import { sound, fireConfetti } from './effects.js';
import { createVerification } from './waitlist/verification.js';
import { createVip } from './waitlist/vip.js';
import { isValidEmail, showEmailError } from './signup.js';

export function createWaitlist({ dialogs, getLanguage, getVariant, renderVariant }) {
  const { showDialog, hideDialog } = dialogs;
  let waitlistSubmitting = false;
  const vip = createVip({ getLanguage });
  const verification = createVerification({
    getLanguage,
    isSubmitting: () => waitlistSubmitting,
    onTokenChange: syncWaitlistSubmit
  });

  function syncWaitlistSubmit() {
    const button = document.getElementById('modal-submit-btn');
    if (button) button.disabled = waitlistSubmitting || !verification.getToken();
  }

  function render() {
    verification.render();
    vip.render();
  }

  function init() {
    vip.init();
    const waitlistModal = document.getElementById('waitlist-modal');
    const modalCloseBtn = document.getElementById('modal-close-btn');
    const modalForm = document.getElementById('modal-waitlist-form');
    const modalSuccess = document.getElementById('modal-success-view');
    const modalSuccessCloseBtn = document.getElementById('modal-success-close-btn');

    function openModal(prefillEmail, opener) {
      sound.playClick();
      if (waitlistModal) {
        const pass = vip.getPass();
        let initialFocus = modalSuccessCloseBtn;
        if (pass) {
          vip.render();
          if (modalForm) modalForm.classList.add('hidden');
          if (modalSuccess) modalSuccess.classList.remove('hidden');
        } else {
          const hEmail = document.getElementById('hero-email-input');
          const mEmail = document.getElementById('modal-email-input');
          const emailToPrefill = (typeof prefillEmail === 'string' && prefillEmail.trim())
              ? prefillEmail.trim()
              : (hEmail && hEmail.value ? hEmail.value.trim() : '');

          if (mEmail && emailToPrefill) {
            mEmail.value = emailToPrefill;
          }
          const errorMsg = document.getElementById('modal-error-msg');
          if (errorMsg) errorMsg.classList.add('hidden');
          if (modalForm) modalForm.classList.remove('hidden');
          if (modalSuccess) modalSuccess.classList.add('hidden');
          renderVariant();
          const mName = document.getElementById('modal-name-input');
          initialFocus = mName && !mName.value ? mName : mEmail;
        }
        showDialog(waitlistModal, initialFocus, opener);
        if (!pass) {
          void verification.prepare({ reset: true });
        }
      }
    }

    function closeModal() {
      sound.playClick();
      if (waitlistModal) {
        hideDialog(waitlistModal);
      }
    }

    function navigateToOrder(emailVal, opener) {
      if (vip.getPass()) {
        openModal('', opener);
        return;
      }
      sound.playClick();
      const trimmed = (emailVal || '').trim();
      const target = `/order?from=home&variant=${encodeURIComponent(getVariant())}${trimmed ? `&email=${encodeURIComponent(trimmed)}` : ''}`;
      if (typeof window !== 'undefined' && window.location && (typeof window.location.assign === 'function' || (typeof window.location.href === 'string' && window.location.href !== ''))) {
        if (typeof window.location.assign === 'function') {
          window.location.assign(target);
          return;
        }
        window.location.href = target;
        return;
      }
      openModal(emailVal, opener);
    }

    // Hero Waitlist Form Submit & Button Click -> Navigates to /order with email prefilled
    const heroForm = document.getElementById('hero-waitlist-form');
    const heroSubmitBtn = document.getElementById('hero-submit-btn');

    if (heroForm) {
      heroForm.addEventListener('submit', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        if (!isValidEmail(emailVal)) {
          showEmailError(hEmail, I18N[getLanguage()].landingErrInvalid, document.getElementById('hero-error-msg'));
          return;
        }
        navigateToOrder(emailVal, e.submitter || hEmail || heroSubmitBtn);
      });
    }
    if (heroSubmitBtn) {
      heroSubmitBtn.addEventListener('click', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        if (!isValidEmail(emailVal)) {
          showEmailError(hEmail, I18N[getLanguage()].landingErrInvalid, document.getElementById('hero-error-msg'));
          return;
        }
        navigateToOrder(emailVal, this);
      });
    }

    document.querySelectorAll('.open-waitlist-modal-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail && isValidEmail(hEmail.value) ? hEmail.value.trim() : '';
        navigateToOrder(emailVal, btn);
      });
    });
    if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeModal);
    if (modalSuccessCloseBtn) modalSuccessCloseBtn.addEventListener('click', closeModal);
    if (waitlistModal) {
      waitlistModal.addEventListener('click', function(e) {
        if (e.target === waitlistModal) closeModal();
      });
    }
    const turnstileRetry = document.getElementById('modal-turnstile-retry');
    if (turnstileRetry) turnstileRetry.addEventListener('click', () => {
      if (waitlistSubmitting) return;
      verification.reset();
      void verification.prepare();
    });

    // Successful submissions receive the same acknowledgement for every email.
    if (modalForm) {
      modalForm.addEventListener('submit', async function(e) {
        e.preventDefault();
        if (waitlistSubmitting) return;
        const name = document.getElementById('modal-name-input').value.trim();
        const email = document.getElementById('modal-email-input').value.trim();
        const subText = document.getElementById('modal-submit-btn-text');
        const errorMsg = document.getElementById('modal-error-msg');

        if (!isValidEmail(email)) {
          showEmailError(document.getElementById('modal-email-input'), I18N[getLanguage()].landingErrInvalid, errorMsg);
          return;
        }
        if (errorMsg) errorMsg.classList.add('hidden');
        waitlistSubmitting = true;
        verification.render();
        if (subText) subText.innerText = getLanguage() === 'en' ? 'Submitting...' : 'Odesílám...';

        try {
          if (!verification.getToken()) throw new Error(I18N[getLanguage()].turnstileRequired);
          const res = await fetch('/api/waitlist', {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: name,
              email: email,
              phone: (document.getElementById('modal-phone-input')?.value || '').trim(),
              variant: getVariant(),
              source: 'modal',
              'cf-turnstile-response': verification.getToken()
            })
          });

          const data = await res.json().catch(() => ({}));

          if (!res.ok) {
            const verificationError = {
              TURNSTILE_REQUIRED: 'turnstileRequired',
              TURNSTILE_INVALID: 'turnstileInvalid',
              TURNSTILE_EXPIRED: 'turnstileExpired',
              TURNSTILE_UNAVAILABLE: 'turnstileValidationUnavailable'
            }[data?.code];
            const serverError = (verificationError && I18N[getLanguage()][verificationError]) || data?.error || (res.status === 429
                ? (getLanguage() === 'en' ? 'Too many attempts. Please try again in a minute.' : 'Příliš mnoho pokusů. Zkus to prosím za minutu.')
                : null);
            throw new Error(serverError || 'API_ERROR');
          }

          if (data?.success !== true) throw new Error('API_ERROR');
        } catch (err) {
          if (errorMsg) {
            const defaultErr = I18N[getLanguage()]?.modalErrorMsg || (getLanguage() === 'en' ? 'Submission error. Please try again.' : 'Chyba při odesílání. Zkuste to prosím znovu.');
            errorMsg.innerText = (err instanceof Error && err.message !== 'API_ERROR') ? err.message : defaultErr;
            errorMsg.classList.remove('hidden');
          }
          return;
        } finally {
          waitlistSubmitting = false;
          verification.reset();
          if (subText) subText.innerText = I18N[getLanguage()].modalSubmitBtn;
        }

        vip.applySignup();

        if (dialogs.isActive(waitlistModal) && modalSuccessCloseBtn) {
          modalSuccessCloseBtn.focus({ preventScroll: true });
        }
        sound.playShutter();
        fireConfetti();
      });
    }

    // The footer uses the same protected signup flow as the hero.
    const footerForm = document.getElementById('footer-newsletter-form');
    if (footerForm) {
      footerForm.addEventListener('submit', function(e) {
        e.preventDefault();
        const emailInput = document.getElementById('footer-email-input');
        if (!isValidEmail(emailInput?.value)) {
          showEmailError(emailInput, I18N[getLanguage()].landingErrInvalid, document.getElementById('footer-error-msg'));
          return;
        }
        navigateToOrder(emailInput ? emailInput.value.trim() : '', e.submitter || emailInput);
      });
    }

    // Refresh nonessential stats after page resources load and the browser is idle.
    function scheduleCountRefresh() {
      const refresh = () => { void vip.loadCount(); };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(refresh, { timeout: 2000 });
      } else {
        window.setTimeout(refresh, 0);
      }
    }
    if (document.readyState === 'complete') {
      scheduleCountRefresh();
    } else {
      window.addEventListener('load', scheduleCountRefresh, { once: true });
    }
  }

  return { init, render, getPass: vip.getPass };
}
