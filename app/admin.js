'use strict';

/** Telegram ids listed in BOT_ADMIN_IDS. */
function getAdminIds() {
  return (process.env.BOT_ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Strict: with no ids configured, nobody is an admin. */
function isAdminId(userId) {
  return getAdminIds().includes(String(userId));
}

module.exports = { getAdminIds, isAdminId };
