import type { OrderEmailMessage } from './order-email-message.ts';

const encoder = new TextEncoder();

function bytesBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

function utf8Base64(value: string): string {
    return bytesBase64(encoder.encode(value));
}

function safeFilename(value: string): string {
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(value)) {
        throw Object.assign(new Error('Invalid attachment filename'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}

function safeContentType(value: string): string {
    if (!/^[a-z]+\/[a-z0-9.+-]+$/i.test(value)) {
        throw Object.assign(new Error('Invalid attachment content type'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}

function wrapBase64(value: string): string {
    return value.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

function encodedHeader(value: string): string {
    // RFC 2047: keep each encoded word below 75 characters, without splitting
    // a UTF-8 character. 42 bytes also leaves room for the "Subject: " prefix.
    const words: string[] = [];
    let chunk = '';
    let size = 0;
    for (const character of value) {
        const bytes = encoder.encode(character).length;
        if (size + bytes > 42) {
            words.push(`=?UTF-8?B?${utf8Base64(chunk)}?=`);
            chunk = '';
            size = 0;
        }
        chunk += character;
        size += bytes;
    }
    if (chunk) words.push(`=?UTF-8?B?${utf8Base64(chunk)}?=`);
    return words.join('\r\n ');
}

function mailbox(value: string): string {
    // Raw address headers must never introduce extra recipients or headers.
    if (value.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/.test(value)) {
        throw Object.assign(new Error('Invalid order mailbox'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}

/** Serialize both alternatives as UTF-8 bytes with the same MIME transfer encoding. */
export function buildOrderMime(message: OrderEmailMessage): string {
    const altBoundary = `digishot-${crypto.randomUUID()}`;
    const part = (type: string, body: string): string => [
        `--${altBoundary}`,
        `Content-Type: ${type}; charset=UTF-8`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(utf8Base64(body.replace(/\r\n|\r|\n/g, '\r\n'))),
    ].join('\r\n');

    const headers = [
        `From: ${encodedHeader(message.from.name)}\r\n <${mailbox(message.from.email)}>`,
        `To: <${mailbox(message.to)}>`,
        `Reply-To: <${mailbox(message.replyTo)}>`,
        `Subject: ${encodedHeader(message.subject)}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${crypto.randomUUID()}@trydigishot.com>`,
        'MIME-Version: 1.0',
        `Content-Language: ${message.language === 'en' ? 'en' : 'cs'}`,
        'Auto-Submitted: auto-generated',
        ...(message.unsubscribeUrl ? [
            `List-Unsubscribe: <${validatedUnsubscribeUrl(message.unsubscribeUrl)}>`,
            'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
        ] : []),
    ];

    const attachments = message.attachments ?? [];
    if (!attachments.length) {
        return [
            ...headers,
            `Content-Type: multipart/alternative;\r\n boundary="${altBoundary}"`,
            '',
            part('text/plain', message.text),
            part('text/html', message.html),
            `--${altBoundary}--`,
            '',
        ].join('\r\n');
    }

    const mixedBoundary = `digishot-mix-${crypto.randomUUID()}`;
    const attachmentParts = attachments.map(att => {
        const name = safeFilename(att.filename);
        const type = safeContentType(att.contentType);
        return [
            `--${mixedBoundary}`,
            `Content-Type: ${type}; name="${name}"`,
            `Content-Disposition: attachment; filename="${name}"`,
            'Content-Transfer-Encoding: base64',
            '',
            wrapBase64(bytesBase64(att.content)),
        ].join('\r\n');
    });

    return [
        ...headers,
        `Content-Type: multipart/mixed;\r\n boundary="${mixedBoundary}"`,
        '',
        `--${mixedBoundary}`,
        `Content-Type: multipart/alternative;\r\n boundary="${altBoundary}"`,
        '',
        part('text/plain', message.text),
        part('text/html', message.html),
        `--${altBoundary}--`,
        ...attachmentParts,
        `--${mixedBoundary}--`,
        '',
    ].join('\r\n');
}

function validatedUnsubscribeUrl(value: string): string {
    if (!/^https:\/\/trydigishot\.com\/api\/email\/unsubscribe\?token=[a-f0-9-]{72}$/.test(value)) {
        throw Object.assign(new Error('Invalid unsubscribe URL'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}
