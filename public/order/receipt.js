import { VARIANTS } from '../product.js';
import { COPY } from './copy.js';

export function receiptView(order, lang, today = new Date().toISOString().slice(0, 10)) {
  const copy = COPY[lang];
  const money = cents => new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'cs-CZ', { style: 'currency', currency: 'CZK' }).format(cents / 100);
  const stripe = order.payment_method === 'stripe';
  const cod = order.payment_method === 'cod';
  const payable = !stripe && !cod && order.status === 'awaiting_payment' && order.due_date >= today;
  return {
    payable,
    title: copy[{
      awaiting_payment: cod ? 'codTitle' : stripe ? 'stripeTitle' : 'paymentTitle', claimed_payment: 'paymentReportedTitle', cancelled: 'cancelledTitle',
    }[order.status] || 'confirmedTitle'],
    status: copy[order.status === 'awaiting_payment' && !stripe && !payable ? (cod ? 'codNote' : 'expired') : order.status],
    details: [['product', VARIANTS[order.variant]?.name], ['camera', money(order.price_cents)],
      ['delivery', money(order.shipping_cents)], ['total', money(order.total_cents)],
      ...(stripe || cod ? [] : [['iban', order.iban], ['recipient', order.recipient], ['vs', order.variable_symbol],
        ['ks', order.constant_symbol], ['ss', order.specific_symbol], ['due', order.due_date], ['message', order.message]])],
  };
}
