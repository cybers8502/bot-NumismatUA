'use strict';

const { createHash } = require('node:crypto');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

// Reads the mailbox that NBU shop emails are forwarded to. Read-only: nothing
// is deleted or marked as read.

const IMAP_HOST = 'mail.ukraine.com.ua';
const SALE_SUBJECT = /початку продажу/iu;
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** Stable id of a message, safe for a Firestore document. */
function getMessageKey({ messageId, date, subject }) {
  const source = messageId || `${date?.toISOString()} ${subject}`;
  return `msg${createHash('sha256').update(source).digest('hex').slice(0, 24)}`;
}

/**
 * @param {{ user: string, password: string }} auth
 * @returns {Promise<{ key: string, html: string }[]>} recent sale emails, oldest first
 */
async function fetchSaleMails({ user, password }) {
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: 993,
    secure: true,
    auth: { user, pass: password },
    logger: false,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  // Without a listener a dropped connection would crash the function.
  client.on('error', (err) =>
    console.error('[news] imap connection:', err.message),
  );

  await client.connect();
  try {
    await client.mailboxOpen('INBOX', { readOnly: true });
    const uids = await client.search(
      { since: new Date(Date.now() - MAX_AGE_MS) },
      { uid: true },
    );
    if (!uids || !uids.length) return [];

    const recent = await client.fetchAll(
      uids,
      { envelope: true },
      { uid: true },
    );
    const mails = [];
    for (const { uid, envelope } of recent) {
      if (!SALE_SUBJECT.test(envelope.subject ?? '')) continue;
      const message = await client.fetchOne(
        String(uid),
        { source: true },
        { uid: true },
      );
      const { html } = await simpleParser(message.source, {
        skipImageLinks: true,
      });
      mails.push({ key: getMessageKey(envelope), html: html || '' });
    }
    return mails;
  } finally {
    await client.logout().catch(() => client.close());
  }
}

module.exports = { fetchSaleMails };
