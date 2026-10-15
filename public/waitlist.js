import { I18N } from './i18n.js';
import { VARIANTS } from './product.js';
import { sound, fireConfetti } from './effects.js';
import { createVerification } from './waitlist/verification.js';
import { createVip } from './waitlist/vip.js';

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

    // Hero Waitlist Form Submit & Button Click -> Opens waitlist modal with email prefilled
    const heroForm = document.getElementById('hero-waitlist-form');
    const heroSubmitBtn = document.getElementById('hero-submit-btn');

    if (heroForm) {
      heroForm.addEventListener('submit', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        openModal(emailVal, e.submitter || hEmail || heroSubmitBtn);
      });
    }
    if (heroSubmitBtn) {
      heroSubmitBtn.addEventListener('click', function(e) {
        e.preventDefault();
        const hEmail = document.getElementById('hero-email-input');
        const emailVal = hEmail ? hEmail.value.trim() : '';
        openModal(emailVal, this);
      });
    }

    document.querySelectorAll('.open-waitlist-modal-btn').forEach(btn => {
      btn.addEventListener('click', () => openModal(undefined, btn));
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

    // Modal Form Submit (Sequential VIP pass number & LocalStorage persistence)
    if (modalForm) {
      modalForm.addEventListener('submit', async function(e) {
        e.preventDefault();
        if (waitlistSubmitting) return;
        const name = document.getElementById('modal-name-input').value.trim();
        const email = document.getElementById('modal-email-input').value.trim();
        const phone = document.getElementById('modal-phone-input').value.trim();
        const subText = document.getElementById('modal-submit-btn-text');
        const errorMsg = document.getElementById('modal-error-msg');

        if (errorMsg) errorMsg.classList.add('hidden');
        waitlistSubmitting = true;
        verification.render();
        if (subText) subText.innerText = getLanguage() === 'en' ? 'Submitting...' : 'Odesílám...';

        let receivedPassNumber = null;
        let receivedTotalSignups = null;
        let returnedVariant = getVariant();
        let returnedDiscount = 'DROP20';
        let alreadyRegistered = false;

        try {
          if (!verification.getToken()) throw new Error(I18N[getLanguage()].turnstileRequired);
          const res = await fetch('/api/waitlist', {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: name,
              email: email,
              phone: phone,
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

          receivedPassNumber = Number(data?.data?.vip_number || data?.vip_number || data?.pass_number || data?.data?.vipNumber);
          receivedTotalSignups = data?.stats?.totalSignups;
          alreadyRegistered = data?.alreadyRegistered === true;
          if (data?.data?.variant && VARIANTS[data.data.variant]) {
            returnedVariant = data.data.variant;
          }
          if (data?.discount_code) {
            returnedDiscount = data.discount_code;
          }

          if (!receivedPassNumber || Number.isNaN(receivedPassNumber) ||
              !Number.isSafeInteger(receivedTotalSignups) || receivedTotalSignups < 0) {
            throw new Error('API_ERROR');
          }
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

        vip.applySignup({
          passNumber: receivedPassNumber,
          totalSignups: receivedTotalSignups,
          variant: returnedVariant,
          discountCode: returnedDiscount,
          alreadyRegistered
        });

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
        openModal(emailInput ? emailInput.value.trim() : '', e.submitter || emailInput);
      });
    }

    void vip.loadCount();
  }

  return { init, render, getPass: vip.getPass };
}
