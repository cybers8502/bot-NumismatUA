'use strict';

// Scheduled work (see functions.js): find coin news and draft it for the
// admins, and send out what they approved.

const { GrammyError, InputFile } = require('grammy');
const { getAdminIds } = require('../admin');
const { searchCoins } = require('../api');
const { fetchChannelPosts } = require('./channel');
const { isCoinNews, extractFacts, buildDraftText } = require('./draft');
const { draftFromMail, findMailingId } = require('./email');
const { fetchSaleMails } = require('./mailbox');
const { sendNews, getReviewKeyboard } = require('./messages');
const store = require('./store');

const MINUTE = 60_000;
// A fresh post may still be edited or be waiting for its photo.
const MIN_POST_AGE_MS = 5 * MINUTE;
// Keeps the first run, or one after a long outage, from drafting old news.
const MAX_POST_AGE_MS = 3 * 24 * 60 * MINUTE;
const ALERT_INTERVAL_MS = 24 * 60 * MINUTE;

const PHOTO_TIMEOUT_MS = 20_000;

const BATCH_SIZE = 20;
const BATCH_INTERVAL_MS = 1000; // Telegram allows about 30 messages a second

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function notifyAdmins(api, text) {
  for (const adminId of getAdminIds()) {
    try {
      await api.sendMessage(adminId, text);
    } catch (err) {
      console.error('[news] admin message failed:', err.message);
    }
  }
}

/** Only an exact title match: a wrong coin is worse than no button. */
async function findCoinId(title) {
  if (!title) return null;
  const normalize = (s) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  try {
    const matches = (await searchCoins(title)).filter(
      (coin) => normalize(coin.title.rendered) === normalize(title),
    );
    return matches.length === 1 ? matches[0].id : null;
  } catch (err) {
    console.error('[news] coin lookup failed:', err.message);
    return null;
  }
}

/** Downloads the picture: Telegram often can't fetch these URLs by itself. */
async function downloadPhoto(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new InputFile(Buffer.from(await res.arrayBuffer()), 'photo.jpg');
  } catch (err) {
    console.error('[news] photo download failed:', err.message);
    return null;
  }
}

/** Shows the draft to every admin. Returns the photo's file_id, if any. */
async function sendForReview(api, news) {
  let fileId = null;
  let delivered = false;
  for (const adminId of getAdminIds()) {
    const send = (item) =>
      sendNews(api, adminId, item, getReviewKeyboard(news));
    try {
      let message;
      try {
        message = await send(news);
      } catch (err) {
        if (!news.photo) throw err;
        // Telegram did not accept the picture; the text still matters.
        console.error('[news] photo failed:', err.message);
        message = await send({ ...news, photo: null });
      }
      delivered = true;
      fileId = message.photo?.at(-1).file_id ?? fileId;
    } catch (err) {
      console.error('[news] review message failed:', err.message);
    }
  }
  if (!delivered) throw new Error('No admin received the draft');
  return fileId;
}

/** Sent before it is stored, so that a failure leaves it open to a retry. */
async function submitDraft(api, id, draft) {
  const file = await downloadPhoto(draft.photo);
  const photo = await sendForReview(api, { id, ...draft, photo: file });
  await store.createDraft(id, { ...draft, photo });
}

async function checkNews(api, nowMs = Date.now()) {
  let posts;
  try {
    posts = await fetchChannelPosts();
  } catch (err) {
    console.error('[news] channel check failed:', err.message);
    if (await store.shouldAlert('channel', ALERT_INTERVAL_MS)) {
      await notifyAdmins(
        api,
        `⚠️ Не вдалося прочитати канал НБУ: ${err.message}`,
      );
    }
    return;
  }

  for (const post of posts) {
    const age = nowMs - post.date.getTime();
    if (age < MIN_POST_AGE_MS || age > MAX_POST_AGE_MS) continue;
    if (!isCoinNews(post.text)) continue;

    const id = `tg${post.id}`;
    if (await store.getNews(id)) continue;

    const draft = {
      text: buildDraftText(post.text),
      sourceUrl: `https://t.me/nbu_ua/${post.id}`,
      photo: post.photo,
      coinId: await findCoinId(extractFacts(post.text).title),
    };
    try {
      await submitDraft(api, id, draft);
    } catch (err) {
      console.error('[news] draft failed:', id, err.message);
    }
  }
}

/** Drafts sale starts from the NBU shop emails in the mailbox. */
async function checkMail(api, auth) {
  let mails;
  try {
    mails = await fetchSaleMails(auth);
  } catch (err) {
    // For a refused login the useful part is in responseText.
    const reason = err.responseText || err.message;
    console.error('[news] mailbox check failed:', reason);
    if (await store.shouldAlert('mailbox', ALERT_INTERVAL_MS)) {
      await notifyAdmins(
        api,
        `⚠️ Не вдалося прочитати пошту з листами НБУ: ${reason}`,
      );
    }
    return;
  }

  for (const { key, html } of mails) {
    const mailingId = findMailingId(html);
    const draft = draftFromMail(html);
    try {
      if (mailingId && draft) {
        const id = `mail${mailingId}`;
        if (!(await store.getNews(id))) await submitDraft(api, id, draft);
      } else if (!(await store.getNews(key))) {
        await store.markUnrecognized(key);
        await notifyAdmins(
          api,
          '⚠️ Прийшов лист НБУ про початок продажу, але бот не зміг зробити з нього новину. Перегляньте його в пошті.',
        );
      }
    } catch (err) {
      console.error('[news] email draft failed:', err.message);
    }
  }
}

/** @returns {Promise<'sent'|'gone'|'failed'>} */
async function deliver(api, userId, news) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await sendNews(api, userId, news);
      return 'sent';
    } catch (err) {
      const isApiError = err instanceof GrammyError;
      if (isApiError && err.error_code === 429 && attempt < 2) {
        await sleep(((err.parameters.retry_after ?? 1) + 1) * 1000);
        continue;
      }
      if (isApiError && err.error_code === 403) return 'gone';
      console.error('[news] delivery failed:', err.message);
      return 'failed';
    }
  }
}

/**
 * Sends approved news until done or until `budgetMs` runs out; the next run
 * goes on from the saved cursor. The cursor is saved before each batch, so a
 * crash can cost a batch its message but never sends it twice.
 */
async function sendApprovedNews(api, budgetMs) {
  const deadline = Date.now() + budgetMs;
  for (const news of await store.getApprovedNews()) {
    let { cursor = null, sent = 0, failed = 0 } = news;
    for (;;) {
      if (Date.now() > deadline) return;
      const userIds = await store.getSubscribersAfter(cursor, BATCH_SIZE);
      if (!userIds.length) break;

      const startedAt = Date.now();
      cursor = userIds.at(-1);
      await store.updateNews(news.id, { cursor });
      const results = await Promise.all(
        userIds.map(async (userId) => {
          const result = await deliver(api, userId, news);
          if (result === 'gone') await store.setSubscribed(userId, false);
          return result;
        }),
      );
      sent += results.filter((r) => r === 'sent').length;
      failed += results.filter((r) => r !== 'sent').length;
      await store.updateNews(news.id, { sent, failed });
      await sleep(Math.max(0, BATCH_INTERVAL_MS - (Date.now() - startedAt)));
    }
    await store.updateNews(news.id, { status: 'sent' });
    const title = news.text.split('\n')[0];
    await notifyAdmins(
      api,
      `📬 Розіслано: ${title}\nОтримали: ${sent}, не доставлено: ${failed}`,
    );
  }
}

module.exports = { checkNews, checkMail, submitDraft, sendApprovedNews };
