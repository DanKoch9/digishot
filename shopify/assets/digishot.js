// Keep Shopify's native form posts as the fallback. Ajax lets the customer
// correct add/update errors without losing their current selection.
async function postCart(action, data) {
  const response = await fetch(action + '.js', {
    method: 'POST', body: data, headers: { Accept: 'application/json' }
  });
  const result = await response.json();
  if (!response.ok || result.status >= 400) {
    throw new Error(typeof result.description === 'string' ? result.description : 'Košík se nepodařilo upravit.');
  }
  return result;
}

for (const camera of document.querySelectorAll('[data-camera]')) {
  const form = camera.querySelector('[data-product-form]');
  const submit = form.querySelector('button[type=submit]');
  const error = form.querySelector('[data-error]');
  const image = camera.querySelector('[data-camera-image]');
  const orderable = form.dataset.orderable === 'true';
  let adding = false;

  function selectEdition() {
    const option = form.querySelector('input[type=radio]:checked');
    if (!option) return;
    image.src = option.dataset.image;
    image.alt = 'DigiShot ' + option.dataset.name;
    camera.querySelector('[data-caption]').textContent = option.dataset.name;
    error.textContent = '';
    if (!orderable) return;
    const available = option.dataset.available === 'true';
    form.querySelector('[data-price]').textContent = option.dataset.price;
    form.querySelector('[data-stock]').textContent = available ? 'K dispozici' : 'Vyprodáno';
    submit.textContent = available ? 'Přidat do košíku' : 'Vyprodáno';
    submit.disabled = adding || !available;
  }

  form.addEventListener('change', event => {
    if (event.target.matches('input[type=radio]')) selectEdition();
  });
  selectEdition();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!orderable || submit.disabled || adding) return;
    adding = true;
    submit.disabled = true;
    error.textContent = '';
    try {
      await postCart(form.action, new FormData(form));
      location.assign(form.dataset.cart);
    } catch (cause) {
      adding = false;
      selectEdition();
      error.textContent = cause.message || 'Přidání do košíku se nezdařilo.';
    }
  });
}

for (const form of document.querySelectorAll('[data-cart-form]')) {
  let updating = false;
  form.addEventListener('submit', async event => {
    if (updating) { event.preventDefault(); return; }
    if (event.submitter?.name === 'checkout') return;
    event.preventDefault();
    updating = true;
    const error = form.querySelector('[data-error]');
    error.textContent = '';
    try {
      await postCart(form.action.replace(/\/$/, '') + '/update', new FormData(form));
      location.reload();
    } catch (cause) {
      updating = false;
      error.textContent = cause.message || 'Aktualizace košíku se nezdařila.';
    }
  });
}
