export function createDialogManager({ onEscape } = {}) {
  let activeDialog = null;
  let dialogOpener = null;
  let inertBackground = [];
  const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function getDialogFocusables(dialog) {
    return Array.from(dialog.querySelectorAll(focusableSelector)).filter(el =>
      el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert]')
    );
  }

  function updateBodyScroll() {
    document.body.classList.toggle('overflow-hidden', Boolean(activeDialog));
  }

  function showDialog(dialog, initialFocus, opener) {
    if (activeDialog === dialog) return;
    if (activeDialog) hideDialog(activeDialog, false);

    dialogOpener = opener || document.activeElement;
    activeDialog = dialog;
    dialog.classList.remove('hidden');
    inertBackground = Array.from(document.body.children)
      .filter(el => el !== dialog)
      .map(el => {
        const wasInert = el.inert;
        el.inert = true;
        return { el, wasInert };
      });
    updateBodyScroll();

    const target = initialFocus && initialFocus.getClientRects().length > 0
      ? initialFocus
      : (getDialogFocusables(dialog)[0] || dialog);
    target.focus({ preventScroll: true });
  }

  function hideDialog(dialog, restoreFocus = true) {
    if (activeDialog !== dialog) return;

    dialog.classList.add('hidden');
    inertBackground.forEach(({ el, wasInert }) => { el.inert = wasInert; });
    inertBackground = [];
    activeDialog = null;
    updateBodyScroll();

    const opener = dialogOpener;
    dialogOpener = null;
    if (restoreFocus) {
      const target = opener && opener.isConnected && opener.getClientRects().length > 0
        ? opener
        : document.querySelector('.open-waitlist-modal-btn');
      if (target) target.focus({ preventScroll: true });
    }
  }

  // Keep keyboard focus inside an open dialog and restore it when closing.
  document.addEventListener('focusin', function(e) {
    if (activeDialog && !activeDialog.contains(e.target)) {
      const target = getDialogFocusables(activeDialog)[0] || activeDialog;
      target.focus({ preventScroll: true });
    }
  });

  document.addEventListener('keydown', function(e) {
    if (activeDialog && e.key === 'Tab') {
      const focusables = getDialogFocusables(activeDialog);
      const first = focusables[0] || activeDialog;
      const last = focusables[focusables.length - 1] || activeDialog;
      const focused = document.activeElement;
      if (!focusables.includes(focused) || (e.shiftKey ? focused === first : focused === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus({ preventScroll: true });
      }
      return;
    }

    if (e.key === 'Escape') {
      if (activeDialog) {
        e.preventDefault();
        const dialog = activeDialog;
        hideDialog(dialog);
        if (onEscape) onEscape(dialog);
      }
    }
  });

  return { showDialog, hideDialog, isActive: dialog => activeDialog === dialog };
}
