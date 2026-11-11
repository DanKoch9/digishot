const byId = id => document.getElementById(id);
const status = message => { byId('status').textContent = message; };
let busy = false;
let pendingDraft;

async function api(path = '', body) {
    const response = await fetch(`/api/admin/emails${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${byId('token').value}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed');
    return result;
}

function message() {
    const result = Object.fromEntries(['subject', 'html', 'text'].map(id => [id, byId(id).value]));
    if (Object.values(result).some(value => !value.trim())) throw new Error('Fill in subject, HTML and plain text first.');
    return result;
}

async function run(task) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try { await task(); } catch (error) { status(error.message); }
    finally {
        busy = false;
        document.querySelectorAll('button').forEach(button => { button.disabled = false; });
    }
}

async function prepare(id) {
    let result;
    do {
        status('Preparing audience… Keep this tab open. You can resume later from the campaign list.');
        result = await api(`/${id}/prepare`, {});
        await refresh();
    } while (result.status === 'preparing');
    status('Campaign ready. Review the subject and recipient count before sending.');
}

async function refresh() {
    const { audience, campaigns } = await api();
    byId('audience').textContent = `${audience.total} addresses in the waitlist database.`;
    const container = byId('campaigns');
    container.replaceChildren();
    for (const campaign of campaigns) {
        const article = document.createElement('article');
        const heading = document.createElement('h3');
        heading.textContent = campaign.subject;
        const details = document.createElement('p');
        details.textContent = `${campaign.status} · ${campaign.eligible} subscribed / ${campaign.total} total · ${campaign.skipped} unsubscribed skipped`;
        const reference = document.createElement('small');
        reference.textContent = `Campaign ${campaign.id}${campaign.broadcast_id ? ` · Resend ${campaign.broadcast_id}` : ''}`;
        article.append(heading, details, reference);
        if (campaign.status === 'preparing' || campaign.status === 'ready') {
            const button = document.createElement('button');
            button.type = 'button';
            button.disabled = busy;
            button.textContent = campaign.status === 'ready' ? 'Send to all subscribed recipients' : 'Resume preparation';
            button.addEventListener('click', () => run(async () => {
                if (campaign.status === 'preparing') return prepare(campaign.id);
                if (!window.confirm(`Send “${campaign.subject}” to ${campaign.eligible} subscribed recipients? This cannot be undone.`)) return;
                status('Submitting campaign…');
                await api(`/${campaign.id}/send`, { confirm: 'SEND' });
                await refresh();
                status('Campaign submitted to Resend. Check delivery progress in the Resend dashboard.');
            }));
            article.append(button);
        }
        if (['sending', 'uncertain'].includes(campaign.status)) {
            const warning = document.createElement('p');
            warning.textContent = 'Check this broadcast in Resend. Do not create a replacement until you know whether it was sent.';
            article.append(warning);
        }
        container.append(article);
    }
}

byId('connect').addEventListener('click', () => run(async () => { await refresh(); status('Connected.'); }));
byId('preview-button').addEventListener('click', () => {
    byId('preview').srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'">${byId('html').value}`;
});
byId('test').addEventListener('click', () => run(async () => {
    status('Submitting test email…');
    await api('/test', { ...message(), to: byId('test-address').value.trim() });
    status('Test submitted. Check your inbox.');
}));
byId('prepare').addEventListener('click', () => run(async () => {
    // Keep the same UUID if a creation response is lost. Content edits start a new draft.
    const content = message();
    const fingerprint = JSON.stringify(content);
    if (pendingDraft?.fingerprint !== fingerprint) pendingDraft = { id: crypto.randomUUID(), fingerprint };
    const { id } = await api('', { ...content, id: pendingDraft.id });
    pendingDraft = undefined;
    await prepare(id);
}));
