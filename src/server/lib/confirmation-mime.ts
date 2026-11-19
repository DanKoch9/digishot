import type { ConfirmationEmailMessage } from './confirmation-template.ts';

const encoder = new TextEncoder();

function utf8Base64(value: string): string {
    let binary = '';
    for (const byte of encoder.encode(value)) binary += String.fromCharCode(byte);
    return btoa(binary);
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
        throw Object.assign(new Error('Invalid confirmation mailbox'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}

/** Serialize both alternatives as UTF-8 bytes with the same MIME transfer encoding. */
export function buildConfirmationMime(message: ConfirmationEmailMessage): string {
    const boundary = `digishot-${crypto.randomUUID()}`;
    const part = (type: string, body: string): string => [
        `--${boundary}`,
        `Content-Type: ${type}; charset=UTF-8`,
        'Content-Transfer-Encoding: base64',
        '',
        utf8Base64(body.replace(/\r\n|\r|\n/g, '\r\n')).match(/.{1,76}/g)?.join('\r\n') ?? '',
    ].join('\r\n');

    return [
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
        `Content-Type: multipart/alternative;\r\n boundary="${boundary}"`,
        '',
        part('text/plain', message.text),
        part('text/html', message.html),
        `--${boundary}--`,
        '',
    ].join('\r\n');
}

function validatedUnsubscribeUrl(value: string): string {
    if (!/^https:\/\/trydigishot\.com\/api\/email\/unsubscribe\?token=[a-f0-9-]{72}$/.test(value)) {
        throw Object.assign(new Error('Invalid unsubscribe URL'), { code: 'E_VALIDATION_ERROR' });
    }
    return value;
}
