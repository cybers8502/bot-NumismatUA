'use strict';

const { InlineKeyboard } = require('grammy');
const { renderNews } = require('./draft');

function getCoinKeyboard({ coinId }) {
  const keyboard = new InlineKeyboard();
  if (coinId) keyboard.text('🪙 Відкрити монету', `coin_${coinId}`);
  return keyboard;
}

function getNewsKeyboard(news) {
  return getCoinKeyboard(news)
    .row()
    .text('🔕 Відписатися від новин', 'news_unsub');
}

/** Includes the coin button, so that the admin can check it is the right one. */
function getReviewKeyboard(news) {
  const { id } = news;
  return getCoinKeyboard(news)
    .row()
    .text('✅ Розіслати', `news_send_${id}`)
    .row()
    .text('✏️ Змінити', `news_edit_${id}`)
    .text('❌ Пропустити', `news_skip_${id}`);
}

/** Sends the news as subscribers see it. `photo` is an InputFile or a file_id. */
async function sendNews(api, chatId, news, keyboard = getNewsKeyboard(news)) {
  const html = renderNews(news);
  if (news.photo) {
    return api.sendPhoto(chatId, news.photo, {
      caption: html,
      parse_mode: 'HTML',
      reply_markup: keyboard,
    });
  }
  return api.sendMessage(chatId, html, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: keyboard,
  });
}

module.exports = { sendNews, getReviewKeyboard };
