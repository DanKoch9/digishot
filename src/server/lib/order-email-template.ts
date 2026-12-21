import { ORDER_NOTIFICATION_TO, orderNumber, paymentDetails, type ShopOrder } from './shop.ts';
import type { OrderEmailMessage } from './order-email-message.ts';

export function customerOrderMessage(order: ShopOrder, step: string): OrderEmailMessage {
    const en = order.language === 'en';
    const pay = paymentDetails(order);
    const stripe = order.payment_method === 'stripe';
    const money = (cents: number) => new Intl.NumberFormat(en ? 'en-GB' : 'cs-CZ', {
        style: 'currency', currency: 'CZK',
    }).format(cents / 100);
    const colours: Record<string, string> = en
        ? { blush: 'Blush', white: 'White', brown: 'Brown', purple: 'Purple', black: 'Black' }
        : { blush: 'Růžová', white: 'Bílá', brown: 'Hnědá', purple: 'Fialová', black: 'Černá' };
    const subjects: Record<string, string> = en
        ? { awaiting_payment: 'Order received — awaiting payment', claimed_payment: 'Payment awaiting confirmation',
            paid: 'Payment received', shipped: 'Your camera has shipped' }
        : { awaiting_payment: 'Objednávka přijata — čekáme na platbu', claimed_payment: 'Platba čeká na potvrzení',
            paid: 'Platba přijata', shipped: 'Foťák je na cestě' };
    const updates: Record<string, string> = en
        ? { awaiting_payment: stripe ? 'Complete your Stripe payment in the tab where you placed your order.'
                : 'Thank you for your order. Please pay by bank transfer using the details below.',
            claimed_payment: 'Thanks for letting us know you’ve sent the payment. We’ll email you once we’ve confirmed it.',
            paid: stripe ? 'Stripe has confirmed your payment.'
                : 'We have received your payment. We are preparing your camera for shipping. You do not need to pay again.',
            shipped: stripe ? 'Your DigiShot has been shipped.'
                : 'Your DigiShot has been shipped to the address below. Thank you for your order.' }
        : { awaiting_payment: stripe ? 'Platbu přes Stripe dokonči na kartě, kde jsi vytvořil/a objednávku.'
                : 'Děkujeme za objednávku. Zaplať prosím převodem podle údajů níže.',
            claimed_payment: 'Díky, že jsi nám dal/a vědět o odeslání platby. Jakmile platbu ověříme, pošleme ti e-mail.',
            paid: stripe ? 'Stripe potvrdil platbu.'
                : 'Platbu jsme přijali. Připravujeme tvůj foťák k odeslání. Znovu už nic neplať.',
            shipped: stripe ? 'Tvůj DigiShot jsme odeslali.'
                : 'Tvůj DigiShot jsme odeslali na adresu níže. Děkujeme za objednávku.' };
    const test = order.environment !== 'production' ? '[TEST] ' : '';
    const lines = [
        `${test}DigiShot / ${orderNumber(order)}`, '',
        ...(test ? [en ? 'TEST ORDER — Do not send money.' : 'TESTOVACÍ OBJEDNÁVKA — Neposílej peníze.', ''] : []),
        updates[step], '',
        ...(step !== 'shipped'
            ? [en ? 'Estimated delivery: 3–4 working days after payment.' : 'Odhad doručení: 3–4 pracovní dny od přijetí platby.', '']
            : order.packeta_barcode
                ? [en
                    ? `Track your parcel: https://tracking.packeta.com/en/?id=${encodeURIComponent(order.packeta_barcode)}`
                    : `Sledování zásilky: https://tracking.packeta.com/cs/?id=${encodeURIComponent(order.packeta_barcode)}`, '']
                : []),
        `DigiShot · ${colours[order.variant]} · 1 ${en ? 'camera' : 'kus'}`,
        `${en ? 'Camera' : 'Foťák'}: ${money(order.price_cents)}`,
        `${en ? 'Shipping' : 'Doručení'}: ${money(order.shipping_cents)}`,
        `${en ? 'Total' : 'Celkem'}: ${money(pay.total_cents)}`, '',
        order.packeta_point_id
            ? (en ? 'Pickup point (Packeta):' : 'Výdejní místo (Zásilkovna):')
            : (en ? 'Shipping address:' : 'Doručovací adresa:'),
        order.name,
        ...(order.packeta_point_id ? [`${order.packeta_point_name} (ID ${order.packeta_point_id})`] : []),
        order.street,
        `${order.postal_code} ${order.city}`, en ? 'Czech Republic' : 'Česká republika', order.phone,
        ...(order.note ? [`${en ? 'Delivery note' : 'Poznámka k doručení'}: ${order.note}`] : []),
    ];
    if (step === 'awaiting_payment' && 'message' in pay) lines.push('',
        en ? 'Payment details:' : 'Platební údaje:', `IBAN: ${order.iban}`,
        `${en ? 'Recipient' : 'Příjemce'}: ${order.recipient}`,
        `${en ? 'Amount' : 'Částka'}: ${money(pay.total_cents)}`,
        `${en ? 'Variable symbol' : 'Variabilní symbol'}: ${order.variable_symbol}`,
        ...(order.constant_symbol ? [`${en ? 'Constant symbol' : 'Konstantní symbol'}: ${order.constant_symbol}`] : []),
        ...(order.specific_symbol ? [`${en ? 'Specific symbol' : 'Specifický symbol'}: ${order.specific_symbol}`] : []),
        `${en ? 'Pay by' : 'Zaplatit do'}: ${order.due_date}`,
        `${en ? 'Payment message' : 'Zpráva pro příjemce'}: ${pay.message}`);
    lines.push('', `${en ? 'Questions about your order? Reply to this email.' : 'Dotazy k objednávce? Odpověz na tento e-mail.'}`);
    const text = lines.join('\n');
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return { from: { email: ORDER_NOTIFICATION_TO, name: 'DigiShot' }, to: order.email, language: en ? 'en' : 'cs',
        replyTo: ORDER_NOTIFICATION_TO, subject: `${test}DigiShot ${orderNumber(order)} — ${subjects[step]}`,
        text, html: `<div style="max-width:600px;margin:auto;padding:32px;background:#eef2eb;color:#17211a;font:15px/1.7 Arial,sans-serif;white-space:pre-wrap">${escaped}</div>` };
}
