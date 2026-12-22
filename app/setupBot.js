'use strict';

const { handleStart, handleExampleCallback } = require('./commands/start');
const { handleSearch } = require('./commands/search');
const { handleCollection } = require('./commands/collection');
const {
  getMainKeyboard,
  BTN_SEARCH,
  BTN_COLLECTION,
  BTN_LOGIN,
  BTN_NEWS,
} = require('./keyboard');
const {
  handleNews,
  handleSubscribeCallback,
  handleUnsubscribeCallback,
  handleReviewCallback,
  handleNewsEditMessage,
  handleMailLinkMessage,
} = require('./commands/news');
const { handleApp } = require('./commands/app');
const { persistSession, isPersistenceEnabled } = require('./sessionStore');
const { getWebAppUrl } = require('./webapp');
const { handleStats } = require('./commands/stats');
const { handleMyChatMember } = require('./handlers/chatMember');
const {
  handleLogin,
  handleLoginCallback,
  handleRegisterCallback,
  handleForgotPasswordCallback,
  handleLogoutCallback,
  handleAuthMessage,
} = require('./commands/login');
const {
  handleCoinCallback,
  handleAddCallback,
  handleGalleryCallback,
  handleChartCallback,
} = require('./handlers/callbacks');

/**
 * Register all commands, callback queries, and message handlers on a bot instance.
 * Used by both index.js (long-polling) and functions.js (webhook).
 *
 * @param {import('grammy').Bot} bot
 */
function setupBot(bot) {
  // Must come first: every handler below reads the session.
  if (isPersistenceEnabled()) bot.use(persistSession);

  bot.command('start', handleStart);
  bot.command('search', handleSearch);
  bot.command('collection', handleCollection);
  bot.command('login', handleLogin);
  bot.command('news', handleNews);
  bot.command('app', handleApp);
  bot.command('stats', handleStats);

  // Bottom-keyboard buttons send their label as plain text; route them to the
  // matching command before the generic text handler treats them as a search.
  bot.hears(BTN_SEARCH, (ctx) =>
    ctx.reply('Введіть назву монети для пошуку.', {
      reply_markup: getMainKeyboard(),
    }),
  );
  bot.hears(BTN_COLLECTION, handleCollection);
  bot.hears(BTN_LOGIN, handleLogin);
  bot.hears(BTN_NEWS, handleNews);

  bot.callbackQuery(/^example_(\d+)$/, handleExampleCallback);
  bot.callbackQuery('auth_login', handleLoginCallback);
  bot.callbackQuery('auth_register', handleRegisterCallback);
  bot.callbackQuery('auth_forgot_password', handleForgotPasswordCallback);
  bot.callbackQuery('auth_logout', handleLogoutCallback);
  bot.callbackQuery(/^coin_(\d+)$/, handleCoinCallback);
  bot.callbackQuery(/^add_(\d+)$/, handleAddCallback);
  bot.callbackQuery(/^gallery_(\d+)$/, handleGalleryCallback);
  bot.callbackQuery(/^chart_(\d+)$/, handleChartCallback);

  bot.callbackQuery('news_sub', handleSubscribeCallback);
  bot.callbackQuery('news_unsub', handleUnsubscribeCallback);
  bot.callbackQuery(/^news_(send|edit|skip)_(\w+)$/, handleReviewCallback);

  // Fires when a user blocks/unblocks the bot; part of Telegram's default
  // allowed_updates, so no webhook change is needed.
  bot.on('my_chat_member', handleMyChatMember);

  bot.on('message:text', async (ctx) => {
    const handled =
      (await handleNewsEditMessage(ctx)) ||
      (await handleMailLinkMessage(ctx)) ||
      (await handleAuthMessage(ctx));
    if (!handled) {
      await handleSearch(ctx);
    }
  });

  bot.catch((err) => {
    console.error('Bot error:', err.message, err.ctx?.update);
  });

  // /stats is intentionally left out of the public menu — it's gated by
  // isAdmin() in handleStats, not something regular users need to see.
  bot.api
    .setMyCommands([
      { command: 'start', description: 'Почати роботу' },
      { command: 'search', description: 'Пошук монети за назвою' },
      { command: 'collection', description: 'Моя колекція' },
      { command: 'news', description: 'Новини про нові монети' },
      { command: 'login', description: 'Авторизація' },
      ...(getWebAppUrl()
        ? [{ command: 'app', description: 'Відкрити додаток' }]
        : []),
    ])
    .then(() => console.log('Commands set'))
    .catch(console.error);

  // Replaces the default "Menu" button with one that opens the Mini App.
  const webAppUrl = getWebAppUrl();
  if (webAppUrl) {
    bot.api
      .setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: 'Відкрити додаток',
          web_app: { url: webAppUrl },
        },
      })
      .then(() => console.log('Menu button set'))
      .catch(console.error);
  }
}

module.exports = { setupBot };
