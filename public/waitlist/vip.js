import { I18N } from '../i18n.js';
import { VARIANTS } from '../product.js';
import { sound } from '../effects.js';

const DROP_CAPACITY = 75;
const STORAGE_KEY_PASS = 'digishot_vip_pass';
const STORAGE_KEY_COUNT = 'digishot_total_signups';

export function createVip({ getLanguage }) {
  let numberOfSignups = 0;

  function getStoredItem(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function setStoredItem(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch (e) {}
  }

  function getUserVipPass() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PASS);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function setUserVipPass(passData) {
    try {
      localStorage.setItem(STORAGE_KEY_PASS, JSON.stringify(passData));
    } catch (e) {}
  }

  function getRemainingSpots(count = numberOfSignups) {
    return Math.max(0, DROP_CAPACITY - (count || 0));
  }

  function formatRemainingText(count = numberOfSignups, lang = getLanguage()) {
    const x = getRemainingSpots(count);
    if (lang === 'en') {
      if (x === 0) return '0 spots remaining (Drop capacity reached)';
      if (x === 1) return '1 spot remaining until drop';
      return `${x} spots remaining until drop`;
    } else {
      if (x === 0) return '0 lidí (kapacita dropu naplněna)';
      return `zbývá ${x} lidí do dropu`;
    }
  }

  function formatMobileRemainingText(count = numberOfSignups, lang = getLanguage()) {
    const x = getRemainingSpots(count);
    if (lang === 'en') {
      return `${x} spots left`;
    } else {
      return `zbývá ${x} lidí`;
    }
  }

  function updateRemainingUI() {
    const remainingText = formatRemainingText(numberOfSignups, getLanguage());
    const mobileText = formatMobileRemainingText(numberOfSignups, getLanguage());

    const heroSpots = document.getElementById('hero-remaining-drop-spots');
    if (heroSpots) heroSpots.innerText = remainingText;

    const modalSpots = document.getElementById('modal-remaining-spots');
    if (modalSpots) modalSpots.innerText = remainingText;

    const heroSuccessSpots = document.getElementById('hero-success-remaining-spots');
    if (heroSuccessSpots) heroSuccessSpots.innerText = remainingText;

    const mobileSpots = document.getElementById('mobile-remaining-spots');
    if (mobileSpots) mobileSpots.innerText = mobileText;
  }

  function applyUserVipPass(pass) {
    if (!pass) return;

    const title = document.getElementById('modal-success-title');
    const subtitle = document.getElementById('modal-success-subtitle');
    const text = I18N[getLanguage()];
    if (title) title.innerText = pass.alreadyRegistered ? text.modalAlreadyRegisteredTitle : text.modalSuccessTitle;
    if (subtitle) subtitle.innerText = pass.alreadyRegistered ? text.modalAlreadyRegisteredSubtitle : text.modalSuccessSubtitle;

    const passNumStr = String(pass.passNumber || '--');
    const modalBadge = document.getElementById('modal-vip-badge-num');
    if (modalBadge) modalBadge.innerText = passNumStr;
    const modalNum = document.getElementById('modal-vip-number');
    if (modalNum) modalNum.innerText = passNumStr;

    const heroBadge = document.getElementById('hero-vip-badge-num');
    if (heroBadge) heroBadge.innerText = passNumStr;
    const heroNum = document.getElementById('hero-vip-pass-num');
    if (heroNum) heroNum.innerText = passNumStr;

    const variantTitle = pass.variantName || (VARIANTS[pass.variant] ? VARIANTS[pass.variant].name : 'DigiShot Blush');
    const modalVar = document.getElementById('modal-confirmed-variant');
    if (modalVar) modalVar.innerText = variantTitle;
    const heroVar = document.getElementById('hero-success-edition-name');
    if (heroVar) heroVar.innerText = variantTitle;

    // On main page: hide signup form, display user's VIP access card
    const heroForm = document.getElementById('hero-waitlist-form');
    const heroSuccess = document.getElementById('hero-success-card');
    if (heroForm) heroForm.classList.add('hidden');
    if (heroSuccess) heroSuccess.classList.remove('hidden');

    // In modal: hide signup form, show VIP card
    const modalForm = document.getElementById('modal-waitlist-form');
    const modalSuccess = document.getElementById('modal-success-view');
    if (modalForm) modalForm.classList.add('hidden');
    if (modalSuccess) modalSuccess.classList.remove('hidden');

    // Update CTA buttons
    document.querySelectorAll('.btn-order-label').forEach(el => {
      el.innerText = getLanguage() === 'en' ? 'My VIP Pass ★' : 'Můj VIP Pass ★';
    });
    const vResLabel = document.getElementById('variant-reserve-btn-label');
    if (vResLabel) {
      vResLabel.innerText = getLanguage() === 'en' ? `VIP Pass #${passNumStr} Active ✓` : `VIP Pass #${passNumStr} aktivní ✓`;
    }
  }

  async function loadInitialCount() {
    try {
      const res = await fetch('/api/waitlist');
      if (!res.ok) throw new Error('API_ERROR');
      const data = await res.json();
      const total = data.stats?.totalSignups;
      if (!Number.isSafeInteger(total) || total < 0) throw new Error('API_ERROR');
      numberOfSignups = total;
      setStoredItem(STORAGE_KEY_COUNT, numberOfSignups.toString());
    } catch (e) {
      const savedCount = parseInt(getStoredItem(STORAGE_KEY_COUNT) || '0', 10);
      if (Number.isSafeInteger(savedCount) && savedCount >= 0) {
        numberOfSignups = savedCount;
      }
    }

    updateRemainingUI();
  }

  function applySignup({ passNumber, totalSignups, variant, discountCode, alreadyRegistered }) {
    numberOfSignups = totalSignups;
    setStoredItem(STORAGE_KEY_COUNT, numberOfSignups.toString());
    const pass = {
      passNumber,
      variant,
      variantName: VARIANTS[variant]?.name || 'DigiShot Blush',
      discountCode,
      alreadyRegistered,
      timestamp: Date.now()
    };
    setUserVipPass(pass);
    applyUserVipPass(pass);
    updateRemainingUI();
  }

  function render() {
    updateRemainingUI();
    applyUserVipPass(getUserVipPass());
  }

  function init() {
    // Copy DROP20 Discount Code Button Handlers
    document.querySelectorAll('.copy-drop20-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        sound.playClick();
        const originalText = I18N[getLanguage()]?.copyBtnText || (getLanguage() === 'en' ? 'Copy' : 'Kopírovat');
        const successText = I18N[getLanguage()]?.copyBtnSuccess || (getLanguage() === 'en' ? '✓ Copied' : '✓ Zkopírováno');
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText('DROP20');
          } else {
            const ta = document.createElement('textarea');
            ta.value = 'DROP20';
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          this.innerText = successText;
          this.classList.add('bg-emerald-500', 'text-black', 'border-emerald-600');
          setTimeout(() => {
            this.innerText = I18N[getLanguage()]?.copyBtnText || originalText;
            this.classList.remove('bg-emerald-500', 'text-black', 'border-emerald-600');
          }, 2000);
        } catch (err) {
          console.warn('Clipboard write failed:', err);
        }
      });
    });

  }

  return { getPass: getUserVipPass, loadCount: loadInitialCount, applySignup, render, init };
}
