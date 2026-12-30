'use strict';

// Turns the NBU shop's "sale starts" email into news. An admin sends the bot
// the link to the email's web version. That link, and every link inside the
// email, is tied to the admin's own subscription (it can even unsubscribe
// them), so none of them may end up in the news or in the logs.

const { htmlToText } = require('./channel');
const { MAX_NEWS_LENGTH } = require('./draft');

const SHOP_URL = 'https://coins.bank.gov.ua';
const IMAGE_URL = /^https?:\/\/app\.sendexpert\.com\//;
const FETCH_TIMEOUT_MS = 20_000;
const LINK = /https:\/\/app\.sendexpert\.com\/\w+\/view\/\d+-(\d+)-[\da-f]+/g;

/** @returns {{ url: string, id: string }[]} one per email, without repeats */
function findMailLinks(text) {
  const links = new Map();
  for (const [url, mailingId] of text.matchAll(LINK)) {
    links.set(mailingId, { url, id: `mail${mailingId}` });
  }
  return [...links.values()];
}

const toLine = (html) => htmlToText(html).replace(/\s+/g, ' ').trim();

/**
 * @param {string} html
 * @returns {{ start: string|null, photo: string|null, items: { title: string, denomination: string|null, quantity: string, limit: string|null }[] }}
 */
function parseMail(html) {
  const items = [];
  let start = null;
  let photo = null;
  let title = null;
  let image = null;

  for (const [tag, src, body] of html.matchAll(
    /<img[^>]*\ssrc="([^"]+)"[^>]*>|<p\b[^>]*>([\s\S]*?)<\/p>/gi,
  )) {
    if (src) {
      image = src;
      continue;
    }
    if (!tag.startsWith('<p')) continue;
    const text = toLine(body);
    start ??=
      text.match(
        /(\d{1,2} \p{L}+ \d{4} року з \d{1,2}:\d{2}) починається/u,
      )?.[1] ?? null;

    const quantity = text.match(/у кількості\s*(\d[\d ]*)\s*шт/u)?.[1];
    if (quantity && title) {
      items.push({
        title,
        denomination: text.match(/номіналом (\d+ грив\p{L}+)/u)?.[1] ?? null,
        quantity: quantity.trim(),
        limit: text.match(/клієнтом по\s*(\d+)\s*шт/u)?.[1] ?? null,
      });
      photo ??= image;
      title = null;
    } else if (/^\s*<strong>[\s\S]*<\/strong>\s*$/i.test(body)) {
      // A paragraph that is bold throughout is the heading of an item.
      title = text;
    }
  }
  return { start, photo: photo && encodeURI(decodeURI(photo)), items };
}

function buildSaleText({ start, items }) {
  const lines = [`🔔 Старт продажу: ${start}`];
  for (const [i, item] of items.entries()) {
    const details = [
      item.denomination,
      `${item.quantity} шт.`,
      item.limit && `до ${item.limit} шт. на клієнта`,
    ].filter(Boolean);
    const next = ['', `▪️ ${item.title}`, details.join(', ')];
    const more = `\n\n…і ще ${items.length - i}`;
    if ([...lines, ...next].join('\n').length + more.length > MAX_NEWS_LENGTH) {
      return lines.join('\n') + more;
    }
    lines.push(...next);
  }
  return lines.join('\n');
}

/** The id shared by all copies of one mailing, taken from the email's links. */
function findMailingId(html) {
  return (
    html.match(/app\.sendexpert\.com\/\w+\/\w+\/\d+-(\d+)-[\da-f]+/)?.[1] ??
    null
  );
}

/** @returns {object|null} a draft for store.createDraft(), null if not a sale */
function draftFromMail(html) {
  const mail = parseMail(html);
  if (!mail.start || !mail.items.length) return null;
  return {
    text: buildSaleText(mail),
    sourceUrl: SHOP_URL,
    sourceLabel: 'Купити в інтернет-магазині НБУ',
    // Anyone can write to the mailbox, so don't fetch pictures from anywhere.
    photo: IMAGE_URL.test(mail.photo ?? '') ? mail.photo : null,
    coinId: null,
  };
}

async function fetchMailDraft(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const draft = draftFromMail(await res.text());
  if (!draft) throw new Error('No sale date or items found in the email');
  return draft;
}

module.exports = {
  findMailLinks,
  findMailingId,
  parseMail,
  buildSaleText,
  draftFromMail,
  fetchMailDraft,
};
