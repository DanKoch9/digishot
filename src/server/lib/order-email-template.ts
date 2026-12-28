import { ORDER_NOTIFICATION_TO, orderNumber, paymentDetails, type ShopOrder } from './shop.ts';
import type { OrderEmailAttachment, OrderEmailMessage } from './order-email-message.ts';
import { invoicePdf, invoiceFilename, type InvoiceKind } from './invoice.ts';
import type { ServerEnv } from '../env.ts';

export async function customerOrderMessage(env: ServerEnv, order: ShopOrder, step: string): Promise<OrderEmailMessage> {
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
    const cod = order.payment_method === 'cod';
    if (cod) {
        subjects.awaiting_payment = en ? 'Order received — cash on delivery' : 'Objednávka přijata — dobírka';
        updates.awaiting_payment = en ? 'Thank you for your order.' : 'Děkujeme za objednávku.';
        updates.shipped = en ? 'Your DigiShot has shipped.' : 'Tvůj DigiShot jsme odeslali.';
    }
    const lateInvoice = step === 'paid' && (order.status !== 'paid' || !!order.credit_note_number);
    if (lateInvoice) {
        updates.paid = en ? 'Here is the invoice for your original payment.' : 'Posíláme fakturu za původní platbu.';
    }
    if (order.packeta_packet_id?.startsWith('TEST-')) {
        subjects.shipped = en ? 'Simulated shipment' : 'Simulace odeslání';
        updates.shipped = en ? 'This is a test. No parcel was sent to Packeta.'
            : 'Toto je test. Zásilka nebyla předána Zásilkovně.';
    }
    const test = order.environment !== 'production' ? '[TEST] ' : '';
    const lines = [
        `${test}DigiShot / ${orderNumber(order)}`, '',
        ...(test ? [en ? 'TEST ORDER — Do not send money.' : 'TESTOVACÍ OBJEDNÁVKA — Neposílej peníze.', ''] : []),
        updates[step], '',
        ...(cod ? [en ? 'Cash on delivery. Pay Packeta at pickup. For Z-BOX, pay online before opening the locker.'
            : 'Dobírka. Zaplať Zásilkovně při vyzvednutí. U Z-BOXu zaplať online před otevřením schránky.', ''] : []),
        ...(cod && order.country === 'SK' ? [en ? 'Packeta converts the total to euros at its exchange rate.'
            : 'Packeta přepočte celkovou částku na eura podle svého kurzu.', ''] : []),
        ...(lateInvoice ? [] : step !== 'shipped'
            ? [cod ? (en ? 'Estimated delivery: 3–4 working days after confirmation.' : 'Odhad doručení: 3–4 pracovní dny od potvrzení objednávky.')
                : en ? 'Estimated delivery: 3–5 working days after payment.' : 'Odhad doručení: 3–5 pracovních dnů od přijetí platby.', '']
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
        `${order.postal_code} ${order.city}`, order.country === 'SK' ? (en ? 'Slovakia' : 'Slovensko') : (en ? 'Czech Republic' : 'Česká republika'), order.phone,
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
    const attachments: OrderEmailAttachment[] = [];
    if (step === 'paid' && order.invoice_number) {
        attachments.push({ filename: invoiceFilename(order, 'invoice'), contentType: 'application/pdf',
            content: await invoicePdf(env.DB, order, 'invoice') });
        lines.push('', en
            ? `Invoice No. ${order.invoice_number} is attached as a PDF.`
            : `Faktura č. ${order.invoice_number} je přiložena v PDF.`);
    }
    const terms = await env.ASSETS.fetch(`https://trydigishot.com/terms/${order.terms_version}-${order.language}.pdf`);
    if (!terms.ok) throw new Error('Terms unavailable');
    const content = new Uint8Array(await terms.arrayBuffer());
    if (new TextDecoder().decode(content.subarray(0, 5)) !== '%PDF-') throw new Error('Invalid terms PDF');
    attachments.push({ filename: `${en ? 'terms-and-conditions' : 'obchodni-podminky'}-${order.terms_version}.pdf`,
        contentType: 'application/pdf', content });
    lines.push('', en ? 'The terms and conditions, including the withdrawal form, are attached as a PDF.'
        : 'V příloze najdete obchodní podmínky včetně formuláře pro odstoupení od smlouvy v PDF.');
    lines.push('', `${en ? 'Questions about your order? Reply to this email.' : 'Dotazy k objednávce? Odpověz na tento e-mail.'}`);
    const text = lines.join('\n');
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return { from: { email: ORDER_NOTIFICATION_TO, name: 'DigiShot' }, to: order.email, language: en ? 'en' : 'cs',
        replyTo: ORDER_NOTIFICATION_TO, subject: `${test}DigiShot ${orderNumber(order)} — ${subjects[step]}`,
        text, html: `<div style="max-width:600px;margin:auto;padding:32px;background:#eef2eb;color:#17211a;font:15px/1.7 Arial,sans-serif;white-space:pre-wrap">${escaped}</div>`,
        attachments };
}

export async function customerDocumentMessage(env: ServerEnv, order: ShopOrder, kind: InvoiceKind): Promise<OrderEmailMessage> {
    const en = order.language === 'en';
    const number = kind === 'credit_note' ? order.credit_note_number : order.invoice_number;
    if (!number) throw new Error('Order document has not been issued');
    const title = kind === 'proof' ? (en ? 'Proof of purchase' : 'Doklad o zakoupení')
        : kind === 'invoice' ? (en ? 'Invoice' : 'Faktura') : (en ? 'Credit note' : 'Dobropis');
    const money = (cents: number) => new Intl.NumberFormat(en ? 'en-GB' : 'cs-CZ', {
        style: 'currency', currency: 'CZK',
    }).format(cents / 100);
    const total = order.price_cents + order.shipping_cents;
    const test = order.environment !== 'production' ? '[TEST] ' : '';
    const details = kind === 'proof' ? [
        en ? `Attached is your proof of purchase for invoice No. ${number}, including the sale and delivery dates.`
            : `V příloze posíláme doklad o zakoupení k faktuře č. ${number} včetně data prodeje a dodávky.`,
    ] : kind === 'invoice' ? [
        en ? `Invoice No. ${number} for your original payment is attached as a PDF. No further payment is needed.`
            : `V příloze posíláme fakturu č. ${number} v PDF za původní platbu. Nic dalšího už neplať.`,
    ] : [
        en
            ? `We have issued credit note No. ${order.credit_note_number} for your refunded order ${orderNumber(order)}.`
            : `K vrácené objednávce ${orderNumber(order)} jsme vystavili opravný doklad (dobropis) č. ${order.credit_note_number}.`,
        '',
        ...(order.invoice_number ? [
            en ? `Original invoice: ${order.invoice_number}` : `K původní faktuře č.: ${order.invoice_number}`,
        ] : []),
        `${en ? 'Refunded amount' : 'Vrácená částka'}: ${money(total)}`,
        '',
        en
            ? `Credit note No. ${order.credit_note_number} is attached as a PDF.`
            : `Dobropis č. ${order.credit_note_number} je přiložen v PDF.`,
    ];
    const lines = [
        `${test}DigiShot / ${orderNumber(order)}`, '',
        ...(test ? [en ? 'TEST ORDER — Do not send money.' : 'TESTOVACÍ OBJEDNÁVKA — Neposílej peníze.', ''] : []),
        ...details, '',
        en ? 'Questions about your order? Reply to this email.' : 'Dotazy k objednávce? Odpověz na tento e-mail.',
    ];
    const text = lines.join('\n');
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return {
        from: { email: ORDER_NOTIFICATION_TO, name: 'DigiShot' },
        to: order.email,
        language: en ? 'en' : 'cs',
        replyTo: ORDER_NOTIFICATION_TO,
        subject: `${test}DigiShot ${orderNumber(order)} — ${title} ${number}`,
        text,
        html: `<div style="max-width:600px;margin:auto;padding:32px;background:#eef2eb;color:#17211a;font:15px/1.7 Arial,sans-serif;white-space:pre-wrap">${escaped}</div>`,
        attachments: [{
            filename: invoiceFilename(order, kind),
            contentType: 'application/pdf',
            content: await invoicePdf(env.DB, order, kind),
        }],
    };
}
