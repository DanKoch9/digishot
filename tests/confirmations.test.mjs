import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import {
    ACCEPT_CONFIRMATION_SQL, CLAIM_CONFIRMATION_SQL, DUE_CONFIRMATIONS_SQL,
    FINISH_CONFIRMATION_SQL, STALE_CONFIRMATIONS_SQL,
    processDueConfirmations, processSignupConfirmation, recoverStaleConfirmations,
} from '../src/server/lib/confirmations.ts';
import {
    buildConfirmationMessage, CONFIRMATION_TEXT, CONFIRMATION_HTML,
} from '../src/server/lib/confirmation-template.ts';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { buildConfirmationMime } from '../src/server/lib/confirmation-mime.ts';

function signup(sqlite, email = 'owned@example.com') {
    return Number(sqlite.prepare(`
        INSERT INTO waitlist_signups (email, vip_number)
        VALUES (?, (SELECT rows_added + 1 FROM waitlist_stats WHERE id = 1)) RETURNING id
    `).get(email).id);
}

function job(sqlite, id = 1) {
    return sqlite.prepare('SELECT * FROM waitlist_confirmation_outbox WHERE signup_id = ?').get(id);
}

function env(DB, send) {
    return { DB, EMAIL: { send }, ENVIRONMENT: 'production', CONFIRMATION_SENDING_ENABLED: 'true' };
}

function reject(code, message = 'provider explanation') {
    return Object.assign(new Error(message), { code });
}

test('two processors on independent connections claim once and make one provider call', { timeout: 5000 }, async t => {
    const file = join(mkdtempSync(join(tmpdir(), 'digishot-confirmations-')), 'db.sqlite');
    const one = createDatabase({ path: file });
    const two = createDatabase({ path: file, bootstrap: false });
    t.after(() => { one.close(); two.close(); });
    const id = signup(one.sqlite);
    let calls = 0;
    let release;
    const accepted = new Promise(resolve => { release = resolve; });
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const send = async () => { calls++; signalStarted(); return accepted; };
    const first = processSignupConfirmation(env(one.DB, send), id);
    const second = processSignupConfirmation(env(two.DB, send), id);
    await started;
    assert.equal(calls, 1);
    assert.equal(job(one.sqlite, id).attempts, 1);
    release({ messageId: 'provider-accepted' });
    await Promise.all([first, second]);
    assert.equal(job(one.sqlite, id).status, 'sent');
    assert.equal(one.sqlite.prepare('SELECT confirm_sent FROM waitlist_signups WHERE id = ?').get(id).confirm_sent, 1);
});

test('retryable rejections reuse a single job with exact delays and five-attempt cap', async t => {
    for (const [code, delay] of [['E_RATE_LIMIT_EXCEEDED', 60_000], ['E_DAILY_LIMIT_EXCEEDED', 86_400_000]]) {
        const db = createDatabase();
        t.after(db.close);
        const id = signup(db.sqlite);
        let calls = 0;
        const environment = env(db.DB, async () => { calls++; throw reject(code); });
        const initialId = job(db.sqlite, id).id;
        for (let attempt = 1; attempt <= 5; attempt++) {
            const start = Date.now();
            await processSignupConfirmation(environment, id);
            const saved = job(db.sqlite, id);
            assert.equal(saved.id, initialId);
            assert.equal(saved.attempts, attempt);
            assert.equal(saved.status, attempt < 5 ? 'pending' : 'failed');
            assert.equal(saved.error_code, code);
            assert.ok(saved.next_attempt_at >= start + delay && saved.next_attempt_at <= Date.now() + delay);
            if (attempt < 5) {
                await processSignupConfirmation(environment, id);
                assert.equal(calls, attempt, 'future retries are not claimable');
                db.sqlite.prepare('UPDATE waitlist_confirmation_outbox SET next_attempt_at = 0 WHERE signup_id = ?').run(id);
            }
        }
        await processDueConfirmations(environment);
        assert.equal(calls, 5);
        assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM waitlist_confirmation_outbox').get().count, 1);
    }
});

test('unknown, delivery, internal, malformed-success and message-only rate-limit outcomes are uncertain', async t => {
    const outcomes = [
        async () => { throw reject('not-a-documented-code'); },
        async () => { throw reject('E_DELIVERY_FAILED'); },
        async () => { throw reject('E_INTERNAL_SERVER_ERROR'); },
        async () => { throw new Error('E_RATE_LIMIT_EXCEEDED: retry this'); },
        async () => ({}), async () => ({ messageId: '' }), async () => ({ messageId: '   ' }),
    ];
    for (const send of outcomes) {
        const db = createDatabase();
        t.after(db.close);
        const id = signup(db.sqlite);
        let calls = 0;
        const environment = env(db.DB, async message => { calls++; return send(message); });
        await processSignupConfirmation(environment, id);
        assert.equal(job(db.sqlite, id).status, 'uncertain');
        await processDueConfirmations(environment);
        assert.equal(calls, 1);
    }
});

test('documented payload, sender, recipient, suppression and header rejections fail permanently', async t => {
    for (const code of ['E_VALIDATION_ERROR', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_SUPPRESSED', 'E_HEADER_VALUE_INVALID']) {
        const db = createDatabase();
        t.after(db.close);
        const id = signup(db.sqlite);
        await processSignupConfirmation(env(db.DB, async () => { throw reject(code); }), id);
        assert.equal(job(db.sqlite, id).status, 'failed');
        assert.equal(job(db.sqlite, id).error_code, code);
    }
});

test('known acceptance retries only the database write', async t => {
    let writes = 0;
    const db = createDatabase({ beforeExecute: query => {
        if (query === ACCEPT_CONFIRMATION_SQL && ++writes < 3) throw new Error('DB temporarily unavailable');
    } });
    t.after(db.close);
    const id = signup(db.sqlite);
    let calls = 0;
    await processSignupConfirmation(env(db.DB, async () => { calls++; return { messageId: 'known-acceptance' }; }), id);
    assert.equal(calls, 1);
    assert.equal(writes, 3);
    assert.equal(job(db.sqlite, id).status, 'sent');
});

test('database failure after provider acceptance cannot automatically resend; stale claim becomes uncertain', async t => {
    const db = createDatabase({ beforeExecute: query => {
        if (query === ACCEPT_CONFIRMATION_SQL) throw new Error('DB offline after acceptance');
    } });
    t.after(db.close);
    const id = signup(db.sqlite);
    let calls = 0;
    const environment = env(db.DB, async () => { calls++; return { messageId: 'accepted-before-db-failure' }; });
    await processSignupConfirmation(environment, id);
    assert.equal(job(db.sqlite, id).status, 'sending');
    await processDueConfirmations(environment);
    assert.equal(calls, 1);
    db.sqlite.prepare('UPDATE waitlist_confirmation_outbox SET claimed_at = ? WHERE signup_id = ?').run(Date.now() - 600_001, id);
    await processDueConfirmations(environment);
    assert.equal(job(db.sqlite, id).status, 'uncertain');
    assert.equal(job(db.sqlite, id).error_code, 'CLAIM_EXPIRED');
    assert.equal(calls, 1);
});

test('lost database acknowledgement after acceptance finalization remains idempotent', async t => {
    let acknowledgements = 0;
    const db = createDatabase({ beforeExecute: (query, values) => {
        if (query === ACCEPT_CONFIRMATION_SQL && ++acknowledgements === 1) {
            db.sqlite.prepare(query).get(...values);
            throw new Error('commit succeeded but acknowledgement was lost');
        }
    } });
    t.after(db.close);
    const id = signup(db.sqlite);
    let calls = 0;
    await processSignupConfirmation(env(db.DB, async () => { calls++; return { messageId: 'known-accepted-id' }; }), id);
    assert.equal(calls, 1);
    assert.equal(acknowledgements, 2);
    assert.equal(job(db.sqlite, id).status, 'sent');
    assert.equal(job(db.sqlite, id).provider_message_id, 'known-accepted-id');
});

test('crash after accepted send leaves a protected claim and recovery excludes terminal jobs', async t => {
    const db = createDatabase();
    t.after(db.close);
    const id = signup(db.sqlite);
    db.sqlite.prepare(CLAIM_CONFIRMATION_SQL).get('crashed-claim', Date.now(), job(db.sqlite, id).id);
    db.sqlite.prepare('UPDATE waitlist_confirmation_outbox SET claimed_at = ? WHERE signup_id = ?').run(Date.now() - 600_001, id);
    await recoverStaleConfirmations({ DB: db.DB, CONFIRMATION_SENDING_ENABLED: 'false' });
    assert.equal(job(db.sqlite, id).status, 'uncertain');
    assert.equal(job(db.sqlite, id).claim_token, 'crashed-claim');
    let calls = 0;
    const environment = env(db.DB, async () => { calls++; return { messageId: 'must-not-send' }; });
    await processDueConfirmations(environment);
    assert.equal(calls, 0);
    assert.equal(db.sqlite.prepare(ACCEPT_CONFIRMATION_SQL).get('late-acceptance', job(db.sqlite, id).id, 'wrong-token'), undefined);
    db.sqlite.prepare(ACCEPT_CONFIRMATION_SQL).get('late-acceptance', job(db.sqlite, id).id, 'crashed-claim');
    assert.equal(job(db.sqlite, id).status, 'sent');
    await processDueConfirmations(environment);
    assert.equal(calls, 0);
});

test('completion updates must match the claim token', async t => {
    const db = createDatabase();
    t.after(db.close);
    const id = signup(db.sqlite);
    const claimed = db.sqlite.prepare(CLAIM_CONFIRMATION_SQL).get('real-claim', Date.now(), job(db.sqlite, id).id);
    assert.equal(db.sqlite.prepare(FINISH_CONFIRMATION_SQL).get('pending', 0, 'E_RATE_LIMIT_EXCEEDED', claimed.id, 'wrong-claim'), undefined);
    assert.equal(db.sqlite.prepare(ACCEPT_CONFIRMATION_SQL).get('provider-id', claimed.id, 'wrong-claim'), undefined);
    assert.equal(job(db.sqlite, id).status, 'sending');
});

test('provider timeout is uncertain; a late acceptance resolves only the same claim', async t => {
    const db = createDatabase();
    t.after(db.close);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const id = signup(db.sqlite);
    let release;
    let started;
    const providerStarted = new Promise(resolve => { started = resolve; });
    const provider = new Promise(resolve => { release = resolve; });
    let calls = 0;
    const environment = env(db.DB, async () => { calls++; started(); return provider; });
    const processing = processSignupConfirmation(environment, id);
    await providerStarted;
    t.mock.timers.tick(15_000);
    await setImmediate();
    assert.equal(job(db.sqlite, id).status, 'uncertain');
    assert.equal(job(db.sqlite, id).error_code, 'SEND_TIMEOUT');
    await processDueConfirmations(environment);
    assert.equal(calls, 1);
    release({ messageId: 'accepted-late' });
    await processing;
    assert.equal(job(db.sqlite, id).status, 'sent');
});

test('scheduled run processes at most ten due jobs', async t => {
    const db = createDatabase();
    t.after(db.close);
    for (let i = 0; i < 12; i++) signup(db.sqlite, `owned${i}@example.com`);
    let calls = 0;
    const recipients = [];
    await processDueConfirmations(env(db.DB, async message => {
        recipients.push(message.to);
        return { messageId: `accepted-${++calls}` };
    }));
    assert.equal(calls, 10);
    assert.deepEqual(recipients.slice().sort(), Array.from({ length: 10 }, (_, i) => `owned${i}@example.com`).sort());
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM waitlist_confirmation_outbox WHERE status = 'pending'").get().count, 2);
});

test('local, preview, missing binding and disabled production leave jobs unsent', async t => {
    for (const overrides of [{ ENVIRONMENT: 'local' }, { ENVIRONMENT: 'preview' }, { CONFIRMATION_SENDING_ENABLED: 'false' }, { EMAIL: undefined }]) {
        const db = createDatabase();
        t.after(db.close);
        const id = signup(db.sqlite);
        let calls = 0;
        const environment = { ...env(db.DB, async () => { calls++; return { messageId: 'must-not-send' }; }), ...overrides };
        await processSignupConfirmation(environment, id);
        await processDueConfirmations(environment);
        assert.equal(calls, 0);
        assert.equal(job(db.sqlite, id).status, 'pending');
        assert.equal(job(db.sqlite, id).attempts, 0);
    }
});

test('logs contain bounded correlation and sanitized code without addresses, body, raw claim or provider messages', async t => {
    const db = createDatabase();
    t.after(db.close);
    const id = signup(db.sqlite, 'private-owned@example.com');
    const messages = [];
    t.mock.method(console, 'info', message => messages.push(message));
    await processSignupConfirmation(env(db.DB, async () => { throw reject('secret=private-owned@example.com', 'private-body'); }), id);
    const saved = job(db.sqlite, id);
    const output = messages.join('\n');
    assert.equal(output.includes('private-owned@example.com'), false);
    assert.equal(output.includes('private-body'), false);
    assert.equal(output.includes(saved.claim_token), false);
    assert.match(output, /UNKNOWN_PROVIDER_ERROR/);
    assert.ok(messages.every(message => message.length < 256));
});

test('real SQLite query plans use due, stale and email indexes', t => {
    const db = createDatabase();
    t.after(db.close);
    const due = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${DUE_CONFIRMATIONS_SQL}`).all(Date.now());
    const stale = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${STALE_CONFIRMATIONS_SQL}`).all(Date.now());
    const email = db.sqlite.prepare('EXPLAIN QUERY PLAN SELECT id FROM waitlist_signups WHERE email = ?').all('owned@example.com');
    assert.match(due.map(row => row.detail).join(' '), /idx_confirmation_due/);
    assert.match(stale.map(row => row.detail).join(' '), /idx_confirmation_stale/);
    assert.match(email.map(row => row.detail).join(' '), /INDEX.*email/);
});

test('Czech template exactly preserves canonical text, paragraphs, metadata and plain-text fallback', () => {
    const source = readFileSync(new URL('./fixtures/confirmation.md', import.meta.url), 'utf8');
    const canonical = source.trimEnd()
        .replace(/\*\*/g, '').replace(/  \n/g, '\n')
        .replace('[trydigishot.com](https://trydigishot.com/)', 'https://trydigishot.com/');
    assert.equal(CONFIRMATION_TEXT, canonical);
    const message = buildConfirmationMessage('owned@example.com');
    assert.deepEqual(message.from, { email: 'jan.michalek@trydigishot.com', name: 'DigiShot' });
    assert.equal(message.replyTo, 'jan.michalek@trydigishot.com');
    assert.equal(message.subject, 'Díky za zápis na DigiShot waitlist! 📸');
    assert.equal((CONFIRMATION_HTML.match(/<p style=/g) ?? []).length, 8);
    assert.match(CONFIRMATION_HTML, /max-width:600px/);
    assert.match(CONFIRMATION_HTML, /<meta charset="utf-8">/);
    assert.match(CONFIRMATION_HTML, /<strong>Jak to proběhne:<\/strong>/);
    assert.match(CONFIRMATION_HTML, /1 490 Kč \/ 60 € místo běžných 1 890 Kč/);
    assert.match(CONFIRMATION_HTML, /href="https:\/\/trydigishot\.com\/"/);
    assert.equal(CONFIRMATION_HTML.includes('**'), false);
    assert.equal(CONFIRMATION_HTML.includes('<img'), false);
    assert.equal(CONFIRMATION_TEXT.includes('**'), false);
});

function parseMime(raw) {
    // Use an independent, standards-aware MIME parser rather than decoding
    // with the same code that generated the message.
    const parsed = spawnSync('python3', ['-c', `
import json, sys
from email import policy
from email.parser import BytesParser
from email.utils import getaddresses
message = BytesParser(policy=policy.default).parsebytes(sys.stdin.buffer.read())
parts = list(message.iter_parts())
print(json.dumps({
    'subject': str(message['Subject']),
    'from': getaddresses(message.get_all('From', [])),
    'to': getaddresses(message.get_all('To', [])),
    'replyTo': getaddresses(message.get_all('Reply-To', [])),
    'date': str(message['Date']),
    'messageId': str(message['Message-ID']),
    'type': message.get_content_type(),
    'boundary': message.get_boundary(),
    'defects': [str(defect) for part in message.walk() for defect in part.defects],
    'parts': [{
        'type': part.get_content_type(), 'charset': part.get_content_charset(),
        'encoding': part['Content-Transfer-Encoding'], 'body': part.get_content(),
    } for part in parts],
}))
`], { input: raw, encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
    return JSON.parse(parsed.stdout);
}

test('raw MIME round-trips the Czech subject, emoji and both UTF-8 alternatives', () => {
    const message = buildConfirmationMessage('owned+waitlist@example.com');
    const raw = buildConfirmationMime(message);
    const parsed = parseMime(raw);
    assert.equal(parsed.subject, message.subject);
    assert.deepEqual(parsed.from, [['DigiShot', 'jan.michalek@trydigishot.com']]);
    assert.deepEqual(parsed.to, [['', message.to]]);
    assert.deepEqual(parsed.replyTo, [['', 'jan.michalek@trydigishot.com']]);
    assert.equal(parsed.type, 'multipart/alternative');
    assert.deepEqual(parsed.defects, []);
    assert.ok(Number.isFinite(Date.parse(parsed.date)));
    assert.match(parsed.messageId, /^<[a-f0-9-]+@trydigishot\.com>$/);
    for (const [index, type, body] of [[0, 'text/plain', message.text], [1, 'text/html', message.html]]) {
        assert.equal(parsed.parts[index].type, type);
        assert.equal(parsed.parts[index].charset, 'utf-8');
        assert.equal(parsed.parts[index].encoding, 'base64');
        assert.equal(parsed.parts[index].body.replace(/\r\n/g, '\n'), body);
        assert.equal(parsed.parts[index].body.includes('\ufffd'), false);
    }
    assert.match(raw, /^[\x00-\x7f]*$/);
    assert.equal(raw.replace(/\r\n/g, '').includes('\n'), false);
    assert.equal(raw.replace(/\r\n/g, '').includes('\r'), false);
    const headerLines = raw.split('\r\n\r\n')[0].split('\r\n');
    assert.ok(headerLines.every(line => line.length <= 78));
    for (const line of raw.split('\r\n')) {
        if (/^[A-Za-z0-9+/=]+$/.test(line)) assert.ok(line.length <= 76);
    }
    const second = parseMime(buildConfirmationMime(message));
    assert.notEqual(second.messageId, parsed.messageId);
    assert.notEqual(second.boundary, parsed.boundary);
    const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    assert.match(config, /allowed_sender_addresses = \["jan\.michalek@trydigishot\.com"\]/);
});

test('long UTF-8 headers preserve every Czech character and emoji across folded words', () => {
    const message = buildConfirmationMessage('owned@example.com');
    message.subject = 'Příliš žluťoučký kůň úpěl ďábelské ódy. 📸 '.repeat(6);
    message.from.name = 'Jan Michálek – DigiShot';
    message.text = 'Příliš žluťoučký kůň úpěl ďábelské ódy. 1 490 Kč / 60 € 📸';
    message.html = `<p>${message.text}</p>`;
    const raw = buildConfirmationMime(message);
    const parsed = parseMime(raw);
    assert.equal(parsed.subject, message.subject);
    assert.equal(parsed.from[0][0], message.from.name);
    assert.equal(parsed.parts[0].body, message.text);
    assert.equal(parsed.parts[1].body, message.html);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const word of raw.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)) {
        assert.ok(word[0].length <= 75);
        assert.doesNotThrow(() => decoder.decode(Buffer.from(word[1], 'base64')));
    }
});

test('raw MIME refuses address header injection and extra recipients', () => {
    for (const address of ['owned@example.com\r\nBcc: other@example.com', 'one@example.com,two@example.com', 'one@example.com>']) {
        for (const field of ['to', 'replyTo', 'from']) {
            const message = buildConfirmationMessage('owned@example.com');
            if (field === 'from') message.from.email = address;
            else message[field] = address;
            assert.throws(() => buildConfirmationMime(message), { code: 'E_VALIDATION_ERROR' });
        }
    }
});
