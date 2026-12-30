'use strict';

// Entry point for Firebase Cloud Functions (2nd gen) — webhook mode.
// Local development still uses index.js (long-polling).

const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret, defineString } = require('firebase-functions/params');
const { Api, Bot, webhookCallback } = require('grammy');
const { checkMail, checkNews, sendApprovedNews } = require('./app/news/jobs');
const { setupBot } = require('./app/setupBot');

const botToken = defineSecret('BOT_TOKEN');
const newsMailPassword = defineSecret('NEWS_MAIL_PASSWORD');
const apiBaseUrl = defineString('API_BASE_URL');
const webAppUrl = defineString('WEBAPP_URL', { default: '' });
const newsMailUser = defineString('NEWS_MAIL_USER', { default: '' });
const botAdminIds = defineString('BOT_ADMIN_IDS', { default: '' });

// Lazy init: bot is created on first request so Firebase CLI can analyze
// the codebase without env vars being present.
let handler = null;

function getHandler() {
  if (!handler) {
    const bot = new Bot(botToken.value());
    setupBot(bot);
    handler = webhookCallback(bot, 'express');
  }
  return handler;
}

// Expose plain env vars so app/ can read process.env as usual
function exposeParams() {
  process.env.API_BASE_URL = apiBaseUrl.value();
  process.env.WEBAPP_URL = webAppUrl.value();
  process.env.BOT_ADMIN_IDS = botAdminIds.value();
}

exports.numismatWebhook = onRequest(
  {
    region: 'europe-west3',
    secrets: [botToken],
  },
  (req, res) => {
    exposeParams();
    return getHandler()(req, res);
  },
);

const scheduleOptions = {
  region: 'europe-west3',
  timeZone: 'Europe/Kyiv',
  secrets: [botToken],
  maxInstances: 1,
};

// Drafts coin news from the NBU channel for the admins to review.
exports.newsCheck = onSchedule(
  { ...scheduleOptions, schedule: 'every 15 minutes', timeoutSeconds: 120 },
  () => {
    exposeParams();
    return checkNews(new Api(botToken.value()));
  },
);

// Drafts sale starts from the NBU shop emails.
exports.newsMail = onSchedule(
  {
    ...scheduleOptions,
    secrets: [botToken, newsMailPassword],
    schedule: 'every 5 minutes',
    timeoutSeconds: 120,
  },
  () => {
    exposeParams();
    const user = newsMailUser.value();
    if (!user) return undefined;
    return checkMail(new Api(botToken.value()), {
      user,
      password: newsMailPassword.value().trim(),
    });
  },
);

// Sends approved news. Stops well before the next run starts, so that two
// runs never send at the same time.
exports.newsSend = onSchedule(
  { ...scheduleOptions, schedule: 'every 5 minutes', timeoutSeconds: 280 },
  () => {
    exposeParams();
    return sendApprovedNews(new Api(botToken.value()), 200_000);
  },
);
