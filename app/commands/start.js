'use strict';

const { InlineKeyboard } = require('grammy');
const { logEvent } = require('../analytics');
const { getMainKeyboard } = require('../keyboard');
const { getSession, setSession } = require('../session');
const { getWebAppUrl } = require('../webapp');
const { runSearch } = require('./search');

// One-tap searches offered on /start. Each must return coins in the catalogue.
// Buttons carry the index, so append new ones instead of reordering: messages
// already sent keep their old callback data.
const EXAMPLE_QUERIES = ['Скіфське золото', 'Архістратиг', 'Лелека', 'Борщ'];

/** Deep-link payload of t.me/<bot>?start=<source>; 'direct' when absent. */
function getStartSource(ctx) {
  const payload = String(ctx.match ?? '').trim();
  if (!payload) return 'direct';
  return /^[\w-]{1,64}$/.test(payload) ? payload : 'invalid';
}

function getStartKeyboard(ctx) {
  const keyboard = new InlineKeyboard();
  EXAMPLE_QUERIES.forEach((query, i) => {
    keyboard.text(`🔍 ${query}`, `example_${i}`);
    if (i % 2 === 1) keyboard.row();
  });

  keyboard.row().text('🔔 Новини про нові монети', 'news_sub');

  // Telegram rejects web_app inline buttons outside private chats.
  const webAppUrl = getWebAppUrl();
  if (webAppUrl && ctx.chat?.type === 'private') {
    keyboard.row().webApp('📱 Відкрити каталог у додатку', webAppUrl);
  }
  return keyboard;
}

async function handleStart(ctx) {
  // Leave any unfinished login/registration, otherwise the coin name we ask
  // for below would be taken as a username or password.
  if (getSession(ctx.from.id).state) {
    setSession(ctx.from.id, { state: null });
  }

  // Awaited (below) so the write isn't cut off when the function goes idle.
  const logged = logEvent(
    'start',
    ctx.from.id,
    {
      source: getStartSource(ctx),
      language: ctx.from.language_code ?? null,
      hasUsername: Boolean(ctx.from.username),
      isPremium: Boolean(ctx.from.is_premium),
    },
    // Telegram's own time: a server timestamp would include the cold start.
    { lastStartAt: new Date(ctx.message.date * 1000) },
  );

  // Two messages, as one can't carry both the bottom and the inline keyboard.
  await ctx.reply(
    '<b>Вітаю! Це каталог монет України 🪙</b>\n\n' +
      'Тут можна дізнатися ціну монети, подивитися фото й графік ціни та вести свою колекцію.',
    { parse_mode: 'HTML', reply_markup: getMainKeyboard() },
  );
  await ctx.reply(
    'Просто напишіть назву монети або спробуйте один із прикладів:',
    { reply_markup: getStartKeyboard(ctx) },
  );

  await logged;
}

async function handleExampleCallback(ctx) {
  await ctx.answerCallbackQuery();
  const query = EXAMPLE_QUERIES[Number(ctx.match[1])];
  if (query) await runSearch(ctx, query, 'example');
}

module.exports = { handleStart, handleExampleCallback, EXAMPLE_QUERIES };
