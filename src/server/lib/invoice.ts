import { INVOICE_FONTS, type EmbeddedPdfFont } from './invoice-fonts.ts';
import { orderNumber, type ShopOrder } from './shop.ts';

export type InvoiceKind = 'invoice' | 'credit_note' | 'proof';

export type InvoiceOrder = Pick<ShopOrder,
    'id' | 'variant' | 'name' | 'email' | 'phone' | 'street' | 'city' | 'postal_code'
    | 'billing_street' | 'billing_city' | 'billing_postal_code' | 'billing_country'
    | 'price_cents' | 'shipping_cents' | 'variable_symbol' | 'payment_method' | 'environment'
    | 'language' | 'packeta_point_id' | 'packeta_point_name'
    | 'invoice_number' | 'invoice_issued_at' | 'credit_note_number' | 'credit_note_issued_at'
    | 'sale_date' | 'delivery_date' | 'proof_issued_at'
>;

function billingAddress(order: InvoiceOrder) {
    if (order.billing_street && order.billing_city && order.billing_postal_code && order.billing_country) {
        return { street: order.billing_street, city: order.billing_city, postal: order.billing_postal_code, country: order.billing_country };
    }
    // Older pickup orders only contain the collection point's address.
    if (order.packeta_point_id) return null;
    return { street: order.street, city: order.city, postal: order.postal_code, country: 'CZ' };
}

const SELLER = {
    name: 'Shortcat, s.r.o.',
    street: 'Jurkovičova 988/26, Háje',
    cityZip: '149 00 Praha 11',
    countryCz: 'Česká republika',
    countryEn: 'Czech Republic',
    ico: '25395459',
    registerCz: 'Zapsána v OR u Městského soudu v Praze, oddíl C, vložka 118738',
    registerEn: 'Commercial Register: Municipal Court in Prague, Section C, File 118738',
    email: 'jan.michalek@trydigishot.com',
    phone: '+420 608 395 674',
} as const;

const COLOURS_CZ: Record<string, string> = {
    blush: 'Blush (růžová)', white: 'Retro White (bílá)', brown: 'Classic (hnědá)',
    purple: 'Purple (fialová)', black: 'Noir (černá)',
};
const COLOURS_EN: Record<string, string> = {
    blush: 'Blush', white: 'Retro White', brown: 'Classic', purple: 'Purple', black: 'Noir',
};

interface PreparedFont {
    spec: EmbeddedPdfFont;
    cmap: Map<number, number>;
    ttfBytes: Uint8Array;
    widthsPdf: string;
    toUnicodeStream: string;
}

function base64ToBytes(b64: string): Uint8Array {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

function hex4(value: number): string {
    return value.toString(16).toUpperCase().padStart(4, '0');
}

function buildToUnicodeCmap(cmap: readonly (readonly [number, number])[]): string {
    // Map each embedded GID back to its exact Unicode codepoint for copy/paste & OCR.
    const gidToUni = new Map<number, number>();
    for (const [uni, gid] of cmap) {
        if (!gidToUni.has(gid)) gidToUni.set(gid, uni);
    }
    const entries = [...gidToUni.entries()].sort((a, b) => a[0] - b[0]);
    const chunks: string[] = [];
    for (let i = 0; i < entries.length; i += 100) {
        const slice = entries.slice(i, i + 100);
        chunks.push(`${slice.length} beginbfchar`);
        for (const [gid, uni] of slice) chunks.push(`<${hex4(gid)}> <${hex4(uni)}>`);
        chunks.push('endbfchar');
    }
    return [
        '/CIDInit /ProcSet findresource begin',
        '12 dict begin',
        'begincmap',
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
        '/CMapName /Adobe-Identity-UCS def',
        '/CMapType 2 def',
        '1 begincodespacerange',
        '<0000> <FFFF>',
        'endcodespacerange',
        ...chunks,
        'endcmap',
        'CMapName currentdict /CMap defineresource pop',
        'end',
        'end',
    ].join('\n');
}

function prepareFont(spec: EmbeddedPdfFont): PreparedFont {
    const cmap = new Map<number, number>(spec.cmap);
    const widthsPdf = `[0 [${spec.widths.join(' ')}]]`;
    return {
        spec,
        cmap,
        ttfBytes: base64ToBytes(spec.zlibBase64),
        widthsPdf,
        toUnicodeStream: buildToUnicodeCmap(spec.cmap),
    };
}

let cachedFonts: { regular: PreparedFont; bold: PreparedFont } | undefined;
function getFonts() {
    return cachedFonts ??= {
        regular: prepareFont(INVOICE_FONTS.regular),
        bold: prepareFont(INVOICE_FONTS.bold),
    };
}

function encodeGidHex(text: string, font: PreparedFont): string {
    const fallback = font.cmap.get(0x3f) ?? 0; // '?'
    let hex = '';
    for (const ch of text) {
        const cp = ch.codePointAt(0) ?? 0x20;
        let gid = font.cmap.get(cp);
        if (gid === undefined) {
            // Strip unsupported combining marks if a rare character appears outside Czech/EU Latin.
            const ascii = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').codePointAt(0);
            gid = (ascii !== undefined ? font.cmap.get(ascii) : undefined) ?? fallback;
        }
        hex += hex4(gid);
    }
    return `<${hex}>`;
}

function measureText(text: string, size: number, font: PreparedFont): number {
    const fallback = font.cmap.get(0x3f) ?? 0;
    let total = 0;
    for (const ch of text) {
        const cp = ch.codePointAt(0) ?? 0x20;
        let gid = font.cmap.get(cp);
        if (gid === undefined) {
            const ascii = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').codePointAt(0);
            gid = (ascii !== undefined ? font.cmap.get(ascii) : undefined) ?? fallback;
        }
        total += font.spec.widths[gid] ?? 500;
    }
    return (total * size) / 1000;
}

function wrapText(text: string, maxWidth: number, size: number, font: PreparedFont): string[] {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const words = clean.split(' ');
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (measureText(candidate, size, font) <= maxWidth) {
            current = candidate;
            continue;
        }
        if (current) lines.push(current);
        if (measureText(word, size, font) <= maxWidth) {
            current = word;
        } else {
            let chunk = '';
            for (const ch of word) {
                if (chunk && measureText(chunk + ch, size, font) > maxWidth) {
                    lines.push(chunk);
                    chunk = ch;
                } else {
                    chunk += ch;
                }
            }
            current = chunk;
        }
    }
    if (current) lines.push(current);
    return lines;
}

function formatCzk(cents: number, en: boolean): string {
    const negative = cents < 0;
    const abs = Math.abs(cents);
    const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    const frac = String(abs % 100).padStart(2, '0');
    const sign = negative ? '-' : '';
    return en ? `${sign}${whole}.${frac} CZK` : `${sign}${whole},${frac} Kč`;
}

function formatDate(iso: string | null | undefined, en: boolean): string {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '—';
    const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
    if (en) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${day} ${months[month - 1]} ${year}`;
    }
    return `${day}. ${month}. ${year}`;
}

function formatPostal(zip: string): string {
    const digits = zip.replace(/\s+/g, '');
    return /^\d{5}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3)}` : zip;
}

function assemblePdf(contentStream: string, fonts: { regular: PreparedFont; bold: PreparedFont }, size = '595.28 841.89'): Uint8Array {
    const encoder = new TextEncoder();
    const parts: Uint8Array[] = [];
    const offsets: number[] = [];
    let length = 0;

    const pushBytes = (bytes: Uint8Array) => {
        parts.push(bytes);
        length += bytes.length;
    };
    const pushStr = (text: string) => pushBytes(encoder.encode(text));

    // Binary comment after header marks this PDF as containing binary streams per ISO 32000-1.
    pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    const addObj = (body: string | { dict: string; stream: Uint8Array }) => {
        const id = offsets.length + 1;
        offsets.push(length);
        pushStr(`${id} 0 obj\n`);
        if (typeof body === 'string') {
            pushStr(body);
        } else {
            pushStr(`${body.dict}\nstream\n`);
            pushBytes(body.stream);
            pushStr('\nendstream');
        }
        pushStr('\nendobj\n');
        return id;
    };

    const addFont = (prepared: PreparedFont) => {
        const fontFileId = addObj({
            dict: `<< /Length ${prepared.ttfBytes.length} /Length1 ${prepared.spec.rawLength} /Filter /FlateDecode >>`,
            stream: prepared.ttfBytes,
        });
        const toUnicodeBytes = encoder.encode(prepared.toUnicodeStream);
        const toUnicodeId = addObj({
            dict: `<< /Length ${toUnicodeBytes.length} >>`,
            stream: toUnicodeBytes,
        });
        const [xMin, yMin, xMax, yMax] = prepared.spec.bbox;
        const descriptorId = addObj(
            `<< /Type /FontDescriptor /FontName /${prepared.spec.name} /Flags 32 `
            + `/FontBBox [${xMin} ${yMin} ${xMax} ${yMax}] /ItalicAngle 0 `
            + `/Ascent ${prepared.spec.ascent} /Descent ${prepared.spec.descent} `
            + `/CapHeight ${prepared.spec.capHeight} /StemV ${prepared.spec.name.includes('Bold') ? 140 : 80} `
            + `/FontFile2 ${fontFileId} 0 R >>`,
        );
        const cidFontId = addObj(
            `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${prepared.spec.name} `
            + `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> `
            + `/FontDescriptor ${descriptorId} 0 R /W ${prepared.widthsPdf} /CIDToGIDMap /Identity >>`,
        );
        return addObj(
            `<< /Type /Font /Subtype /Type0 /BaseFont /${prepared.spec.name} `
            + `/Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`,
        );
    };

    const regularFontId = addFont(fonts.regular);
    const boldFontId = addFont(fonts.bold);

    const streamBytes = encoder.encode(contentStream);
    const contentId = addObj({ dict: `<< /Length ${streamBytes.length} >>`, stream: streamBytes });
    const pagesId = offsets.length + 2;
    const pageId = addObj(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${size}] `
        + `/Resources << /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >> >> `
        + `/Contents ${contentId} 0 R >>`,
    );
    addObj(`<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

    const xrefOffset = length;
    pushStr(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
    for (const offset of offsets) pushStr(`${String(offset).padStart(10, '0')} 00000 n \n`);
    pushStr(`trailer\n<< /Size ${offsets.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const result = new Uint8Array(length);
    let cursor = 0;
    for (const part of parts) {
        result.set(part, cursor);
        cursor += part.length;
    }
    return result;
}

export function invoiceFilename(order: Pick<InvoiceOrder, 'id' | 'language' | 'invoice_number' | 'credit_note_number'>, kind: InvoiceKind): string {
    const en = order.language === 'en';
    const docNum = kind === 'credit_note'
        ? (order.credit_note_number || `D-${orderNumber(order)}`)
        : (order.invoice_number || orderNumber(order));
    const prefix = kind === 'proof' ? (en ? 'proof-of-purchase' : 'doklad-o-koupi')
        : kind === 'credit_note' ? (en ? 'credit-note' : 'dobropis') : (en ? 'invoice' : 'faktura');
    return `${prefix}-${docNum.replace(/[^A-Za-z0-9_-]/g, '')}.pdf`;
}

/** Archive the first rendition before returning or emailing it. Concurrent readers use the same winner. */
export async function invoicePdf(db: D1Database, order: InvoiceOrder, kind: InvoiceKind) {
    const select = db.prepare('SELECT pdf FROM shop_invoice_files WHERE order_id = ? AND kind = ?').bind(order.id, kind);
    const saved = await select.first<number[]>('pdf');
    if (saved) return new Uint8Array(saved);
    const bytes = buildInvoicePdf(order, kind);
    const inserted = await db.prepare(`INSERT INTO shop_invoice_files (order_id, kind, pdf) VALUES (?, ?, ?)
        ON CONFLICT(order_id, kind) DO NOTHING`).bind(order.id, kind, bytes).run();
    if (inserted.meta.changes) return bytes;
    const winner = await select.first<number[]>('pdf');
    if (!winner) throw new Error('Invoice archive unavailable');
    return new Uint8Array(winner);
}

export function buildInvoicePdf(order: InvoiceOrder, kind: InvoiceKind = 'invoice'): Uint8Array {
    const fonts = getFonts();
    const en = order.language === 'en';
    const isCredit = kind === 'credit_note';
    const isProof = kind === 'proof';
    if (isProof && (!order.invoice_number || !order.sale_date || !order.delivery_date || !order.proof_issued_at)) {
        throw new Error('Incomplete proof of purchase');
    }
    const sign = isCredit ? -1 : 1;
    const docNumber = isCredit
        ? (order.credit_note_number || `D-${orderNumber(order)}`)
        : (order.invoice_number || orderNumber(order));
    const issuedAt = formatDate(isProof ? order.proof_issued_at : isCredit ? order.credit_note_issued_at : order.invoice_issued_at, en);
    const totalCents = (order.price_cents + order.shipping_cents) * sign;

    const ops: string[] = [];
    const PAGE_H = 841.89;
    const LEFT = 48;
    const RIGHT = 595.28 - 48;
    const WIDTH = RIGHT - LEFT;
    const y = (top: number) => (PAGE_H - top).toFixed(2);

    const fillRect = (x: number, top: number, w: number, h: number, r: number, g: number, b: number) => {
        ops.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${y(top + h)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    };
    const strokeLine = (x1: number, top1: number, x2: number, top2: number, r = 0.85, g = 0.87, b = 0.85, lw = 0.75) => {
        ops.push(`${lw} w ${r} ${g} ${b} RG ${x1.toFixed(2)} ${y(top1)} m ${x2.toFixed(2)} ${y(top2)} l S`);
    };
    const drawText = (
        text: string, x: number, top: number, size: number,
        { bold = false, align = 'left', color = [0.09, 0.11, 0.10] as [number, number, number] } = {},
    ) => {
        const font = bold ? fonts.bold : fonts.regular;
        const fontTag = bold ? '/F2' : '/F1';
        let drawX = x;
        if (align === 'right') drawX = x - measureText(text, size, font);
        else if (align === 'center') drawX = x - measureText(text, size, font) / 2;
        const [r, g, b] = color;
        ops.push(`BT ${r} ${g} ${b} rg ${fontTag} ${size} Tf 1 0 0 1 ${drawX.toFixed(2)} ${y(top)} Tm ${encodeGidHex(text, font)} Tj ET`);
    };

    const muted: [number, number, number] = [0.36, 0.42, 0.39];
    const dark: [number, number, number] = [0.08, 0.10, 0.09];
    const accent: [number, number, number] = [0.06, 0.46, 0.32];
    const danger: [number, number, number] = [0.72, 0.15, 0.15];

    // Subtle top accent bar
    fillRect(0, 0, 595.28, 6, 0.06, 0.72, 0.51);

    let cursorY = 44;
    if (order.environment !== 'production') {
        fillRect(LEFT, cursorY - 12, WIDTH, 22, 0.99, 0.92, 0.92);
        drawText(
            en ? 'TEST DOCUMENT — NOT FOR ACCOUNTING PURPOSES' : 'TESTOVACÍ DOKLAD — NEPOUŽÍVEJTE PRO ÚČETNICTVÍ',
            LEFT + WIDTH / 2, cursorY + 3, 9, { bold: true, align: 'center', color: danger },
        );
        cursorY += 32;
    }

    // Header: brand + document title
    drawText('DigiShot', LEFT, cursorY + 6, 22, { bold: true, color: dark });
    drawText('trydigishot.com', LEFT, cursorY + 21, 9, { color: muted });

    const title = isProof ? (en ? 'PROOF OF PURCHASE' : 'DOKLAD O ZAKOUPENÍ') : isCredit
        ? (en ? `CREDIT NOTE No. ${docNumber}` : `OPRAVNÝ DOKLAD (DOBROPIS) č. ${docNumber}`)
        : (en ? `INVOICE No. ${docNumber}` : `FAKTURA č. ${docNumber}`);
    drawText(title, RIGHT, cursorY + 4, 15, { bold: true, align: 'right', color: isCredit ? danger : dark });

    const badge = isCredit
        ? (en ? 'REFUNDED · NOT A VAT PAYER' : 'VRÁCENO · NEPLÁTCE DPH')
        : (en ? 'PAID · NOT A VAT PAYER' : 'UHRAZENO · NEPLÁTCE DPH');
    drawText(badge, RIGHT, cursorY + 20, 8.5, { bold: true, align: 'right', color: isCredit ? danger : accent });

    cursorY += 38;
    strokeLine(LEFT, cursorY, RIGHT, cursorY, 0.82, 0.85, 0.83, 1);
    cursorY += 22;

    // Supplier & Customer columns
    const colGap = 28;
    const colW = (WIDTH - colGap) / 2;
    const rightColX = LEFT + colW + colGap;

    drawText(en ? 'SUPPLIER' : 'DODAVATEL', LEFT, cursorY, 8, { bold: true, color: muted });
    drawText(en ? 'CUSTOMER / DELIVERY DESTINATION' : 'ODBĚRATEL / MÍSTO URČENÍ', rightColX, cursorY, 8, { bold: true, color: muted });

    let leftY = cursorY + 16;
    drawText(SELLER.name, LEFT, leftY, 11, { bold: true, color: dark }); leftY += 15;
    drawText(SELLER.street, LEFT, leftY, 9.5, { color: dark }); leftY += 13.5;
    drawText(`${SELLER.cityZip}, ${en ? SELLER.countryEn : SELLER.countryCz}`, LEFT, leftY, 9.5, { color: dark }); leftY += 16;
    drawText(`IČO: ${SELLER.ico}`, LEFT, leftY, 9.5, { bold: true, color: dark }); leftY += 13.5;
    drawText(en ? 'Not a VAT payer' : 'Neplátce DPH', LEFT, leftY, 9.5, { bold: true, color: accent }); leftY += 14;
    for (const line of wrapText(en ? SELLER.registerEn : SELLER.registerCz, colW, 8.2, fonts.regular)) {
        drawText(line, LEFT, leftY, 8.2, { color: muted });
        leftY += 11.5;
    }
    leftY += 3;
    drawText(`${SELLER.email} · ${SELLER.phone}`, LEFT, leftY, 8.2, { color: muted });

    let rightY = cursorY + 16;
    for (const line of wrapText(order.name, colW, 11, fonts.bold)) {
        drawText(line, rightColX, rightY, 11, { bold: true, color: dark });
        rightY += 14.5;
    }
    const address = billingAddress(order);
    if (address) {
        const line1 = `${address.street}, ${formatPostal(address.postal)} ${address.city}, ${address.country}`;
        for (const line of wrapText(line1, colW, 9.5, fonts.regular)) {
            drawText(line, rightColX, rightY, 9.5, { color: dark });
            rightY += 13.5;
        }
    } else if (order.packeta_point_name) {
        for (const line of wrapText(
            `${en ? 'Packeta pickup' : 'Výdejní místo'}: ${order.packeta_point_name} (ID ${order.packeta_point_id})`,
            colW, 8.8, fonts.regular,
        )) {
            drawText(line, rightColX, rightY, 8.8, { color: muted });
            rightY += 12.5;
        }
    }
    for (const line of wrapText(`E-mail: ${order.email}`, colW, 8.5, fonts.regular)) {
        drawText(line, rightColX, rightY, 8.5, { color: muted });
        rightY += 12.5;
    }
    drawText(`${en ? 'Phone' : 'Tel.'}: ${order.phone}`, rightColX, rightY, 8.5, { color: muted });

    cursorY = Math.max(leftY, rightY) + 26;

    // Metadata box
    const showDates = isProof || (kind === 'invoice' && order.sale_date && !order.proof_issued_at);
    const metaH = showDates ? 84 : isCredit && order.invoice_number ? 68 : 48;
    fillRect(LEFT, cursorY, WIDTH, metaH, 0.94, 0.95, 0.93);
    const cols = [
        [en ? 'ORDER NUMBER' : 'ČÍSLO OBJEDNÁVKY', orderNumber(order)],
        [en ? 'VARIABLE SYMBOL' : 'VARIABILNÍ SYMBOL', order.variable_symbol || docNumber],
        [en ? 'ISSUE DATE' : 'DATUM VYSTAVENÍ', issuedAt],
        [en ? 'PAYMENT METHOD' : 'ZPŮSOB ÚHRADY', order.payment_method === 'stripe'
            ? (en ? 'Card (Stripe)' : 'Platební karta (Stripe)')
            : (en ? 'Bank transfer' : 'Bankovní převod')],
    ];
    if (showDates) {
        cols.push([en ? 'SALE DATE' : 'DATUM PRODEJE', formatDate(order.sale_date, en)]);
        if (order.delivery_date) cols.push([en ? 'DELIVERY DATE' : 'DATUM DODÁVKY', formatDate(order.delivery_date, en)]);
        if (isProof) cols.push([en ? 'ORIGINAL INVOICE' : 'PŮVODNÍ FAKTURA', docNumber]);
    }
    cols.forEach(([label, value], i) => {
        const cx = LEFT + 12 + (i % 4) * WIDTH / 4;
        const top = cursorY + Math.floor(i / 4) * 37;
        drawText(label, cx, top + 17, 7.2, { bold: true, color: muted });
        drawText(value, cx, top + 34, 9.5, { bold: true, color: dark });
    });
    if (isCredit && order.invoice_number) {
        const refText = en
            ? `Corrects original Invoice No. ${order.invoice_number} (issued ${formatDate(order.invoice_issued_at, true)}) — full refund.`
            : `Opravný doklad k faktuře č. ${order.invoice_number} (vystavené ${formatDate(order.invoice_issued_at, false)}) — vrácení kupní ceny.`;
        drawText(refText, LEFT + 12, cursorY + 56, 8.5, { color: muted });
    }

    cursorY += metaH + 28;

    // Line items table
    const colQtyX = LEFT + WIDTH * 0.57;
    const colUnitX = LEFT + WIDTH * 0.78;
    const colTotalX = RIGHT - 8;

    fillRect(LEFT, cursorY, WIDTH, 26, 0.11, 0.13, 0.12);
    drawText(en ? 'ITEM' : 'POLOŽKA', LEFT + 10, cursorY + 16.5, 8, { bold: true, color: [0.96, 0.97, 0.96] });
    drawText(en ? 'QTY' : 'MNOŽSTVÍ', colQtyX, cursorY + 16.5, 8, { bold: true, align: 'right', color: [0.96, 0.97, 0.96] });
    drawText(en ? 'UNIT PRICE' : 'CENA ZA KS', colUnitX, cursorY + 16.5, 8, { bold: true, align: 'right', color: [0.96, 0.97, 0.96] });
    drawText(en ? 'TOTAL' : 'CELKEM', colTotalX, cursorY + 16.5, 8, { bold: true, align: 'right', color: [0.96, 0.97, 0.96] });
    cursorY += 26;

    const colourLabel = (en ? COLOURS_EN : COLOURS_CZ)[order.variant] || order.variant;
    const items: Array<[string, string, number]> = [
        [
            en ? `DigiShot digital camera — ${colourLabel}` : `Digitální fotoaparát DigiShot – ${colourLabel}`,
            en ? '1 pc' : '1 ks',
            order.price_cents * sign,
        ],
        [
            order.packeta_point_id ? (en ? 'Delivery within Czechia (Packeta)' : 'Doprava po ČR (Zásilkovna)')
                : (en ? 'Delivery within Czechia' : 'Doprava po ČR'),
            en ? '1 pc' : '1 ks',
            order.shipping_cents * sign,
        ],
    ];

    for (const [desc, qty, cents] of items) {
        const descLines = wrapText(desc, WIDTH * 0.48, 9.8, fonts.regular);
        const rowH = Math.max(30, descLines.length * 14 + 16);
        let lineY = cursorY + 19;
        for (const line of descLines) {
            drawText(line, LEFT + 10, lineY, 9.8, { color: dark });
            lineY += 14;
        }
        drawText(qty, colQtyX, cursorY + 19, 9.5, { align: 'right', color: muted });
        drawText(formatCzk(cents, en), colUnitX, cursorY + 19, 9.5, { align: 'right', color: muted });
        drawText(formatCzk(cents, en), colTotalX, cursorY + 19, 9.8, { bold: true, align: 'right', color: dark });
        cursorY += rowH;
        strokeLine(LEFT, cursorY, RIGHT, cursorY, 0.88, 0.90, 0.88, 0.6);
    }

    // Total box
    cursorY += 18;
    const boxW = 240;
    const boxX = RIGHT - boxW;
    fillRect(boxX, cursorY, boxW, 58, 0.94, 0.96, 0.94);
    drawText(
        isCredit ? (en ? 'TOTAL REFUNDED' : 'CELKEM VRÁCENO') : (en ? 'TOTAL PAID' : 'CELKEM UHRAZENO'),
        boxX + 14, cursorY + 20, 8.5, { bold: true, color: muted },
    );
    drawText(formatCzk(totalCents, en), RIGHT - 14, cursorY + 42, 16, { bold: true, align: 'right', color: dark });

    const noteY = cursorY + 18;
    const vatNote = en
        ? 'The seller is not a VAT payer. All prices are final.'
        : 'Dodavatel není plátcem DPH. Ceny jsou konečné.';
    const payNote = isCredit
        ? (en ? 'Refund confirmed.' : 'Vrácení platby potvrzeno.')
        : (en ? 'Payment received. Do not pay again.' : 'Uhrazeno. Znovu neplaťte.');
    drawText(vatNote, LEFT, noteY, 9, { bold: true, color: dark });
    drawText(payNote, LEFT, noteY + 15, 9, { color: muted });

    // Footer
    const footerTop = 768;
    strokeLine(LEFT, footerTop - 12, RIGHT, footerTop - 12, 0.85, 0.87, 0.85, 0.6);
    const legalFooter = en
        ? 'Issued electronically by Shortcat, s.r.o. (IČO 25395459).'
        : 'Doklad byl vystaven elektronicky společností Shortcat, s.r.o. (IČO 25395459).';
    let fy = footerTop + 4;
    for (const line of wrapText(legalFooter, WIDTH, 7.8, fonts.regular)) {
        drawText(line, LEFT, fy, 7.8, { color: muted });
        fy += 11;
    }

    return assemblePdf(ops.join('\n'), fonts);
}

function csvCell(value: string | number): string {
    const raw = String(value);
    // Prefix spreadsheet formula triggers (except plain negative numbers) so exported CSV is safe in Excel/Calc.
    const safe = /^[=+\-@\t\r]/.test(raw) && !/^-\d+(?:\.\d+)?$/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replaceAll('"', '""')}"`;
}

/** Generate a UTF-8 BOM semicolon-delimited CSV for Czech accountants (Excel / Pohoda / Money S3). */
export function buildInvoicesCsv(orders: InvoiceOrder[], periodPrefix?: string): string {
    const header = [
        'Typ dokladu', 'Číslo dokladu', 'Datum vystavení', 'Původní faktura', 'Číslo objednávky',
        'Variabilní symbol', 'Způsob platby', 'Odběratel', 'E-mail', 'Ulice', 'PSČ', 'Město',
        'Země', 'Zboží (Kč)', 'Doprava (Kč)', 'Celkem (Kč)', 'Měna', 'Plátce DPH',
    ];
    const inPeriod = (issuedAt: string | null) => !periodPrefix || (issuedAt ?? '').startsWith(periodPrefix);
    const rows: string[][] = [];
    for (const order of orders) {
        const method = order.payment_method === 'stripe' ? 'Karta (Stripe)' : 'Bankovní převod';
        const billing = billingAddress(order);
        const address = billing ? [billing.street, billing.postal, billing.city, billing.country] : ['', '', '', ''];
        if (order.invoice_number && inPeriod(order.invoice_issued_at)) {
            const total = order.price_cents + order.shipping_cents;
            rows.push([
                'Faktura', order.invoice_number, order.invoice_issued_at || '', '', orderNumber(order),
                order.variable_symbol || order.invoice_number, method, order.name, order.email,
                ...address,
                (order.price_cents / 100).toFixed(2), (order.shipping_cents / 100).toFixed(2),
                (total / 100).toFixed(2), 'CZK', 'Ne',
            ]);
        }
        if (order.credit_note_number && inPeriod(order.credit_note_issued_at)) {
            const total = -(order.price_cents + order.shipping_cents);
            rows.push([
                'Dobropis', order.credit_note_number, order.credit_note_issued_at || '', order.invoice_number || '',
                orderNumber(order), order.variable_symbol || order.credit_note_number, method, order.name, order.email,
                ...address,
                (-order.price_cents / 100).toFixed(2), (-order.shipping_cents / 100).toFixed(2),
                (total / 100).toFixed(2), 'CZK', 'Ne',
            ]);
        }
    }
    return '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
