const { setTimeout: delay } = require('node:timers/promises');

const segmentId = process.env.RESEND_NEWSLETTER_SEGMENT_ID?.trim();
const apiKey = process.env.RESEND_NEWSLETTER_API_KEY?.trim();
const enabled = Boolean(apiKey && /^[\da-f-]{36}$/i.test(segmentId || ''));
const unsubscribe = '<p>You’re receiving this because you subscribed to Snap &amp; Snacks. ' +
  '<a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>';

let requests = Promise.resolve();
function request(method, path, body, allowMissing = false) {
  const pending = requests.then(async () => {
    const response = await fetch('https://api.resend.com' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'User-Agent': 'Snap-and-Snacks'
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw new Error('Resend returned HTTP ' + response.status);
    return response.json();
  });
  requests = pending.catch(() => {}).then(() => delay(550));
  return pending;
}

async function list(path) {
  const entries = [];
  let after = '';
  do {
    const page = await request('GET', path + '?limit=100' + (after ? '&after=' + encodeURIComponent(after) : ''));
    entries.push(...page.data);
    if (!page.has_more) return entries;
    const next = page.data.at(-1)?.id;
    if (!next || next === after) throw new Error('Invalid Resend pagination');
    after = next;
  } while (after);
}

let syncQueue = Promise.resolve();
function syncSubscribers(loadSubscribers) {
  if (!enabled) return Promise.resolve();
  const pending = syncQueue.then(async () => {
    const emails = new Set((await loadSubscribers()).map(email => email.trim().toLowerCase()));
    const members = await list('/segments/' + segmentId + '/contacts');
    for (const member of members) {
    if (!emails.delete(member.email.toLowerCase())) {
        await request('DELETE', '/contacts/' + encodeURIComponent(member.id) + '/segments/' + segmentId, undefined, true);
      }
    }
    for (const email of emails) {
      const path = '/contacts/' + encodeURIComponent(email);
      const contact = await request('GET', path, undefined, true);
    if (contact) {
        if (!contact.unsubscribed) await request('POST', path + '/segments/' + segmentId);
      } else {
        await request('POST', '/contacts', { email, segments: [{ id: segmentId }] });
      }
    }
  });
  syncQueue = pending.catch(() => {});
  return pending;
}

let drafts = Promise.resolve();
function saveDraft({ postId, from, subject, html }) {
  const pending = drafts.then(async () => {
    const name = 'Snap & Snacks post ' + postId;
    const existing = (await list('/broadcasts')).find(broadcast => broadcast.name === name && broadcast.status === 'draft');
    if (existing) return existing.id;
    const draft = await request('POST', '/broadcasts', {
      name, from, subject, html: html + unsubscribe, segment_id: segmentId, send: false
    });
    if (!draft.id) throw new Error('Resend returned no draft ID');
    return draft.id;
  });
  drafts = pending.catch(() => {});
  return pending;
}

module.exports = { enabled, unsubscribe, syncSubscribers, saveDraft };
