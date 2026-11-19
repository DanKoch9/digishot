/** Canonical wording: .workfiles/digishot-waitlist-email.md. */
export const CONFIRMATION_SUBJECT = 'Díky za zápis na DigiShot waitlist! 📸';
export const CONFIRMATION_SENDER = { email: 'jan.michalek@trydigishot.com', name: 'DigiShot' };
export const CONFIRMATION_REPLY_TO = 'jan.michalek@trydigishot.com';

// Fixed server-side content. No names, codes, payment links or user HTML.
const HTML_PARAGRAPHS = [
    'Ahoj,',
    'díky moc za zápis na waitlist pro DigiShot! 📸 Tvůj slot pro první limitovaný drop máme bezpečně uložený.',
    '<strong>Jak to proběhne:</strong> Až budou foťáky fyzicky připravené k expedici, pošleme ti přímo sem do e-mailu odkaz na platbu společně s tvým VIP slevovým kódem na 20 %. Foťák tak bude tvůj za 1 490 Kč / 60 € místo běžných 1 890 Kč.',
    'Nemusíš teď nic platit ani řešit, všechno ti pošleme, jakmile bude vše nachystané.',
    '<strong>Kdyby tě cokoliv zajímalo:</strong> Pokud máš jakoukoliv otázku k foťáku, barvám nebo doručení, klidně odpověz přímo na tento e-mail, nebo mi rovnou zavolej či napiš na <strong>+420 608 395 674</strong>. Rád ti se vším pomůžu.',
    'Mezitím můžeš mrknout na fotky a novinky na našem IG/TikToku <strong>@trydigishot</strong>.',
    'Díky, že jsi u toho od začátku!',
    'Honza z DigiShot<br><a href="https://trydigishot.com/" style="color:#383838;text-decoration:underline">trydigishot.com</a>',
];

export const CONFIRMATION_TEXT = HTML_PARAGRAPHS.map(paragraph => paragraph
    .replace(/<strong>|<\/strong>/g, '')
    .replace(/<br>/g, '\n')
    .replace(/<a [^>]*>trydigishot\.com<\/a>/g, 'https://trydigishot.com/')
).join('\n\n');

export const CONFIRMATION_HTML = `<!doctype html>
<html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:#f7f6f3;color:#242424;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6">
<table role="presentation" style="border-collapse:collapse;width:100%;max-width:600px;margin:0 auto;background:#ffffff"><tr><td style="padding:28px 24px">
${HTML_PARAGRAPHS.map(paragraph => `<p style="margin:0 0 20px">${paragraph}</p>`).join('\n')}
</td></tr></table></body></html>`;

export interface ConfirmationEmailMessage {
    language?: 'cs' | 'en';
    unsubscribeUrl?: string;
    to: string;
    cc?: string[];
    from: { email: string; name: string };
    replyTo: string;
    subject: string;
    html: string;
    text: string;
}

export function buildConfirmationMessage(recipient: string): ConfirmationEmailMessage {
    return {
        to: recipient,
        from: { ...CONFIRMATION_SENDER },
        replyTo: CONFIRMATION_REPLY_TO,
        subject: CONFIRMATION_SUBJECT,
        html: CONFIRMATION_HTML,
        text: CONFIRMATION_TEXT,
    };
}
