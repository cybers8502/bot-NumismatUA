'use strict';

const admin = require('firebase-admin');

// Best-effort event logging to Firestore. Never throws — a stats outage
// must not break the bot's actual functionality.

// A block this soon after /start, with nothing done in between, is counted as
// a "quick block": most likely an automated account, not a disappointed user.
const QUICK_BLOCK_SECONDS = 10;

let db = null;

function getDb() {
  if (db) return db;
  if (!admin.apps.length) {
    admin.initializeApp();
  }
  db = admin.firestore();
  return db;
}

function isAdminId(userId) {
  return (process.env.BOT_ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(String(userId));
}

/**
 * Events from users listed in BOT_ADMIN_IDS are not recorded.
 * @param {string} type e.g. 'start', 'search', 'register_success', 'login_fail'
 * @param {number|string} userId Telegram user id
 * @param {object} [meta] extra fields to store on the event doc (e.g. { query: '...' })
 * @param {object} [userFields] extra fields to merge into the bot_users doc
 */
async function logEvent(type, userId, meta = {}, userFields = {}) {
  if (isAdminId(userId)) return;
  try {
    const firestore = getDb();
    const batch = firestore.batch();

    batch.set(firestore.collection('bot_events').doc(), {
      type,
      userId: String(userId),
      meta,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    batch.set(
      firestore.collection('bot_stats').doc('counters'),
      {
        // Nested map, not a dotted key: set() treats `byType.x` literally.
        byType: { [type]: admin.firestore.FieldValue.increment(1) },
        total: admin.firestore.FieldValue.increment(1),
      },
      { merge: true },
    );

    batch.set(
      firestore.collection('bot_users').doc(String(userId)),
      {
        lastSeen: admin.firestore.FieldValue.serverTimestamp(),
        eventCount: admin.firestore.FieldValue.increment(1),
        ...userFields,
      },
      { merge: true },
    );

    await batch.commit();
  } catch (err) {
    console.error('[analytics] logEvent failed:', type, err.message);
  }
}

/**
 * @param {object|undefined} user bot_users doc data
 * @param {number} blockedDate unix time of the block
 */
function isQuickBlock(user, blockedDate) {
  if (!user?.lastStartAt || user.eventCount !== 1) return false;
  const seconds = blockedDate - user.lastStartAt.toMillis() / 1000;
  return seconds >= 0 && seconds <= QUICK_BLOCK_SECONDS;
}

/**
 * Records that a user blocked or unblocked the bot (Telegram `my_chat_member`).
 * Unlike logEvent this does not touch lastSeen/eventCount — blocking is not
 * user activity. Admins are skipped, same as logEvent.
 * @param {number|string} userId Telegram user id
 * @param {boolean} blocked true = user blocked the bot, false = unblocked it
 * @param {number} date unix time of the change, as sent by Telegram
 */
async function setBlockedStatus(userId, blocked, date) {
  if (isAdminId(userId)) return;
  const type = blocked ? 'blocked' : 'unblocked';
  try {
    const firestore = getDb();
    const userRef = firestore.collection('bot_users').doc(String(userId));
    const quickBlock =
      blocked && isQuickBlock((await userRef.get()).data(), date);
    const batch = firestore.batch();
    const now = admin.firestore.FieldValue.serverTimestamp();

    batch.set(firestore.collection('bot_events').doc(), {
      type,
      userId: String(userId),
      meta: blocked ? { quickBlock } : {},
      createdAt: now,
    });

    batch.set(
      firestore.collection('bot_stats').doc('counters'),
      {
        // Nested map, not a dotted key: set() treats `byType.x` literally.
        byType: { [type]: admin.firestore.FieldValue.increment(1) },
        total: admin.firestore.FieldValue.increment(1),
      },
      { merge: true },
    );

    batch.set(
      userRef,
      { blocked, quickBlock, blockedStatusAt: now },
      { merge: true },
    );

    await batch.commit();
  } catch (err) {
    console.error('[analytics] setBlockedStatus failed:', type, err.message);
  }
}

/**
 * Groups users by the source of their first recorded /start and counts how
 * many of them ever searched. Starts logged before sources were tracked are
 * 'unknown'.
 * @param {{ type: string, userId: string, meta?: object }[]} events oldest first
 * @returns {{ source: string, users: number, searched: number }[]} largest first
 */
function summarizeSources(events) {
  const sourceByUser = new Map();
  const searchers = new Set();
  for (const { type, userId, meta } of events) {
    if (type === 'search') searchers.add(userId);
    else if (!sourceByUser.has(userId)) {
      sourceByUser.set(userId, meta?.source ?? 'unknown');
    }
  }

  const bySource = new Map();
  for (const [userId, source] of sourceByUser) {
    const row = bySource.get(source) ?? { source, users: 0, searched: 0 };
    row.users += 1;
    if (searchers.has(userId)) row.searched += 1;
    bySource.set(source, row);
  }
  return [...bySource.values()].sort((a, b) => b.users - a.users);
}

/**
 * @returns {Promise<{ byType: Record<string, number>, total: number, uniqueUsers: number, blockedUsers: number, quickBlockedUsers: number, sources: { source: string, users: number, searched: number }[] }>}
 */
async function getStatsSummary() {
  const firestore = getDb();

  const [
    countersSnap,
    usersCountSnap,
    blockedCountSnap,
    quickBlockedCountSnap,
    eventsSnap,
  ] = await Promise.all([
    firestore.collection('bot_stats').doc('counters').get(),
    firestore.collection('bot_users').count().get(),
    firestore
      .collection('bot_users')
      .where('blocked', '==', true)
      .count()
      .get(),
    firestore
      .collection('bot_users')
      .where('quickBlock', '==', true)
      .count()
      .get(),
    // Sorted below rather than with orderBy, which would need a composite index.
    firestore
      .collection('bot_events')
      .where('type', 'in', ['start', 'search'])
      .select('type', 'userId', 'meta.source', 'createdAt')
      .get(),
  ]);

  const counters = countersSnap.exists ? countersSnap.data() : {};

  const events = eventsSnap.docs
    .map((doc) => doc.data())
    .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());

  return {
    byType: counters.byType || {},
    total: counters.total || 0,
    uniqueUsers: usersCountSnap.data().count,
    blockedUsers: blockedCountSnap.data().count,
    quickBlockedUsers: quickBlockedCountSnap.data().count,
    sources: summarizeSources(events),
  };
}

module.exports = {
  logEvent,
  setBlockedStatus,
  getStatsSummary,
  isQuickBlock,
  summarizeSources,
};
