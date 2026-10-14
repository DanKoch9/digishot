# DigiShot — Waitlist Confirmation Email

## Template metadata

```yaml
template_id: digishot_waitlist_confirmation
locale: cs-CZ
email_type: transactional
trigger: waitlist_signup_success
from_name: DigiShot
from_email: welcome@trydigishot.com
reply_to: support@trydigishot.com
subject: Díky za zápis na DigiShot waitlist! 📸
content_type: text/html
plain_text_fallback: true
```

## Email body (canonical content)

Ahoj,

díky moc za zápis na waitlist pro DigiShot! 📸 Tvůj slot pro první limitovaný drop máme bezpečně uložený.

**Jak to proběhne:** Až budou foťáky fyzicky připravené k expedici, pošleme ti přímo sem do e-mailu odkaz na platbu společně s tvým VIP slevovým kódem na 20 %. Foťák tak bude tvůj za 1 490 Kč / 60 € místo běžných 1 890 Kč.

Nemusíš teď nic platit ani řešit, všechno ti pošleme, jakmile bude vše nachystané.

**Kdyby tě cokoliv zajímalo:** Pokud máš jakoukoliv otázku k foťáku, barvám nebo doručení, klidně odpověz přímo na tento e-mail, nebo mi rovnou zavolej či napiš na **+420 608 395 674**. Rád ti se vším pomůžu.

Mezitím můžeš mrknout na fotky a novinky na našem IG/TikToku **@trydigishot**.

Díky, že jsi u toho od začátku!

Honza z DigiShot  
[trydigishot.com](https://trydigishot.com/)

## Rendering instructions for the agent

- Treat the **Email body** section as the source of truth for user-facing wording; keep Czech diacritics, punctuation, numbers, pricing and paragraphs unchanged.
- Render each separate paragraph with visible spacing in both HTML and plain-text variants.
- Convert `**bold**` spans to `<strong>` in the HTML version; do not print Markdown asterisks in the delivered email.
- Render `📸` as a Unicode emoji, **not** as a hotlinked image from Google Fonts.
- Render `[trydigishot.com](https://trydigishot.com/)` as a clickable link in HTML and as `https://trydigishot.com/` in plain text.
- Use a restrained, mobile-friendly single-column layout, max-width approximately 600px, legible system font, and inline CSS for email-client compatibility.
- Set `Reply-To: support@trydigishot.com` so recipients can respond naturally.
- Generate a matching `text/plain` fallback without Markdown formatting.
- Encode as UTF-8 so Czech characters and the euro symbol display correctly.
- Trigger only after a successful, validated waitlist registration. Do not send on failed or duplicate registration; do not trust arbitrary addresses supplied to a standalone public send endpoint.
- Do not invent personalization placeholders or insert order/payment links at signup. This is a waitlist acknowledgement; the payment link and VIP discount code are promised for a later email.

## Expected outcome

On a successfully saved waitlist registration, Cloudflare Worker queues a confirmation email from `welcome@trydigishot.com` to the newly registered address, with the above subject, HTML body, and plain-text fallback. Replies should go to `support@trydigishot.com`. Provider acceptance is recorded separately from inbox delivery; ambiguous outcomes require private investigation.
