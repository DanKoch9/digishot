// Landing page script
import { sound } from '../effects.js';

function initLanding() {
  // 1. Sync theme from localStorage
  const savedTheme = localStorage.getItem('digishot_theme');
  if (savedTheme === 'dark') {
    document.documentElement.classList.add('dark');
  } else if (savedTheme === 'light') {
    document.documentElement.classList.remove('dark');
  }
  syncThemeIcons();

  const themeBtn = document.getElementById('landing-theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      sound.playClick();
      const isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem('digishot_theme', isDark ? 'dark' : 'light');
      syncThemeIcons();
    });
  }

  function syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    const moon = document.getElementById('landing-theme-moon');
    const sun = document.getElementById('landing-theme-sun');
    if (moon) moon.classList.toggle('hidden', !isDark);
    if (sun) sun.classList.toggle('hidden', isDark);
  }

  // 2. Form submission -> navigates to /order?email=...
  const form = document.getElementById('landing-form');
  const emailInput = document.getElementById('landing-email-input');
  const errorMsg = document.getElementById('landing-error-msg');

  if (form) {
    form.addEventListener('submit', e => {
      e.preventDefault();
      const email = (emailInput?.value || '').trim();

      if (!email || !email.includes('@') || !email.includes('.')) {
        if (errorMsg) {
          errorMsg.innerText = 'Zadejte prosím platnou e-mailovou adresu.';
          errorMsg.classList.remove('hidden');
        }
        if (emailInput) emailInput.focus();
        return;
      }

      if (errorMsg) errorMsg.classList.add('hidden');
      sound.playClick();

      // Navigate to /order with email prefilled
      window.location.href = `/order?email=${encodeURIComponent(email)}`;
    });
  }
}

document.addEventListener('DOMContentLoaded', initLanding);
