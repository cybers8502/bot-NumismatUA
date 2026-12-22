'use strict';

// Reads the public web preview of the NBU Telegram channel. It is an HTML
// page, not an API: if its markup changes, fetchChannelPosts() throws and the
// admins get an alert (see jobs.js).

const CHANNEL_URL = 'https://t.me/s/nbu_ua';
const FETCH_TIMEOUT_MS = 20_000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? match;
    const hex = code[1].toLowerCase() === 'x';
    return String.fromCodePoint(
      Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10),
    );
  });
}

function htmlToText(html) {
  return decodeEntities(
    html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
  )
    .replace(/\u200b/g, '')
    .replace(/\u00a0/g, ' ')
    .trim();
}

/**
 * @param {string} html
 * @returns {{ id: number, date: Date, text: string, photo: string|null }[]} oldest first
 */
function parsePosts(html) {
  const posts = [];
  for (const chunk of html.split('data-post="').slice(1)) {
    const id = Number(chunk.match(/^[^/"]+\/(\d+)"/)?.[1]);
    const date = chunk.match(/<time[^>]*datetime="([^"]+)"/)?.[1];
    if (!id || !date) continue;

    const text = chunk.match(/js-message_text[^>]*>([\s\S]*?)<\/div>/)?.[1];
    // An attached photo, or the picture of the link preview.
    const photo = chunk.match(
      /(?:tgme_widget_message_photo_wrap|link_preview_image|link_preview_right_image)[^>]*background-image:url\('([^']+)'\)/,
    )?.[1];
    posts.push({
      id,
      date: new Date(date),
      text: text ? htmlToText(text) : '',
      photo: photo ? decodeEntities(photo) : null,
    });
  }

  // A photo is often posted right after its text, as a message of its own.
  return posts.map((post, i) => {
    const next = posts[i + 1];
    const borrow = post.text && !post.photo && next && !next.text;
    return borrow ? { ...post, photo: next.photo } : post;
  });
}

async function fetchChannelPosts() {
  const res = await fetch(CHANNEL_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const posts = parsePosts(await res.text());
  if (!posts.some((post) => post.text)) {
    throw new Error('No posts found, the page markup may have changed');
  }
  return posts;
}

module.exports = { fetchChannelPosts, parsePosts, htmlToText };
