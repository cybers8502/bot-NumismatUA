'use strict';

const { InlineKeyboard } = require('grammy');
const { isAdminId } = require('../admin');
const { logEvent } = require('../analytics');
const { MAX_NEWS_LENGTH } = require('../news/draft');
const { findMailLinks, fetchMailDraft } = require('../news/email');
const { submitDraft } = require('../news/jobs');
const { sendNews, getReviewKeyboard } = require('../news/messages');
const store = require('../news/store');
const { getSession, setSession } = require('../session');

const EDIT_STATE = 'awaiting_news_text';
const ERROR_TEXT = '⚠️ Щось пішло не так. Спробуйте пізніше.';

// --- Subscription ---

async function handleNews(ctx) {
  let subscribed;
  try {
    subscribed = await store.isSubscribed(ctx.from.id);
  } catch (err) {
    console.error('[news] isSubscribed failed:', err.message);
    return ctx.reply(ERROR_TEXT);
  }
  await ctx.reply(
    subscribed
      ? '🔔 Ви підписані на новини про нові монети НБУ.'
      : 'Повідомляти вас про нові монети НБУ? Лише новини про монети, кілька разів на місяць.',
    {
      reply_markup: subscribed
        ? new InlineKeyboard().text('🔕 Відписатися', 'news_unsub')
        : new InlineKeyboard().text('🔔 Підписатися', 'news_sub'),
    },
  );
}

async function changeSubscription(ctx, subscribed) {
  try {
    await store.setSubscribed(ctx.from.id, subscribed);
  } catch (err) {
    console.error('[news] setSubscribed failed:', err.message);
    return ctx.answerCallbackQuery({ text: ERROR_TEXT, show_alert: true });
  }
  await ctx.answerCallbackQuery();
  await ctx.reply(
    subscribed
      ? '🔔 Готово! Напишемо, коли НБУ випустить нову монету.'
      : '🔕 Ви відписалися від новин. Повернути їх можна командою /news.',
  );
  await logEvent(
    subscribed ? 'news_subscribe' : 'news_unsubscribe',
    ctx.from.id,
  );
}

const handleSubscribeCallback = (ctx) => changeSubscription(ctx, true);
const handleUnsubscribeCallback = (ctx) => changeSubscription(ctx, false);

// --- Admin review of drafts ---

async function handleReviewCallback(ctx) {
  if (!isAdminId(ctx.from.id)) return ctx.answerCallbackQuery();
  const [, action, id] = ctx.match;
  const alreadyHandled = () =>
    ctx.answerCallbackQuery({
      text: 'Цю новину вже опрацьовано.',
      show_alert: true,
    });

  if (action === 'edit') {
    const news = await store.getNews(id);
    if (news?.status !== 'draft') return alreadyHandled();
    setSession(ctx.from.id, { state: EDIT_STATE, newsId: id });
    await ctx.answerCallbackQuery();
    return ctx.reply(
      'Надішліть новий текст одним повідомленням (перший рядок буде жирним). Щоб скасувати, надішліть /start. Поточний текст:\n\n' +
        news.text,
    );
  }

  const status = action === 'send' ? 'approved' : 'skipped';
  if (!(await store.updateDraft(id, { status }))) return alreadyHandled();
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup();
  await ctx.reply(
    status === 'approved'
      ? `✅ Затверджено. Розсилка почнеться за кілька хвилин, підписників: ${await store.countSubscribers()}.`
      : '❌ Новину пропущено.',
  );
}

/** @returns {Promise<boolean>} whether the message was a new draft text */
async function handleNewsEditMessage(ctx) {
  const { state, newsId } = getSession(ctx.from.id);
  if (state !== EDIT_STATE || !isAdminId(ctx.from.id)) return false;

  const text = ctx.message.text.trim();
  if (text.length > MAX_NEWS_LENGTH) {
    await ctx.reply(
      `Задовгий текст: ${text.length} символів, а можна до ${MAX_NEWS_LENGTH}. Надішліть коротший.`,
    );
    return true;
  }

  setSession(ctx.from.id, { state: null, newsId: null });
  if (!(await store.updateDraft(newsId, { text }))) {
    await ctx.reply('Цю новину вже опрацьовано, текст не змінено.');
    return true;
  }
  const news = await store.getNews(newsId);
  await sendNews(ctx.api, ctx.chat.id, news, getReviewKeyboard(news));
  return true;
}

/**
 * Drafts news from links to NBU shop emails, see news/email.js.
 * @returns {Promise<boolean>} whether the message had such links from an admin
 */
async function handleMailLinkMessage(ctx) {
  if (!isAdminId(ctx.from.id)) return false;
  const links = findMailLinks(ctx.message.text);
  for (const { url, id } of links) {
    try {
      if (await store.getNews(id)) {
        await ctx.reply('Чернетку з цього листа вже створено раніше.');
        continue;
      }
      await submitDraft(ctx.api, id, await fetchMailDraft(url));
    } catch (err) {
      console.error('[news] email draft failed:', id, err.message);
      await ctx.reply(`⚠️ Не вдалося зробити новину з листа: ${err.message}`);
    }
  }
  return links.length > 0;
}

module.exports = {
  handleNews,
  handleSubscribeCallback,
  handleUnsubscribeCallback,
  handleReviewCallback,
  handleNewsEditMessage,
  handleMailLinkMessage,
};
