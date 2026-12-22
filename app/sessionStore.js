'use strict';

const admin = require('firebase-admin');
const { getDb } = require('./firestore');
const { getSession, setSession, clearSession } = require('./session');

const COLLECTION = 'bot_sessions';

// An abandoned login/registration step is dropped after this long. Otherwise a
// coin name typed days later would be taken as a username or password.
const STATE_TTL_MS = 60 * 60 * 1000;

const isEmpty = (session) => !session.state && !session.authToken;

/** Reads the stored session into memory. Returns it as stored, serialized. */
async function loadSession(userId) {
  const ref = getDb().collection(COLLECTION).doc(String(userId));
  const snap = await ref.get();
  if (!snap.exists) {
    clearSession(userId);
    return JSON.stringify(getSession(userId));
  }

  const { updatedAt, ...session } = snap.data();
  const stale =
    session.state && Date.now() - updatedAt.toMillis() > STATE_TTL_MS;
  if (stale) clearSession(userId);
  else setSession(userId, session);
  return JSON.stringify(session);
}

async function saveSession(userId) {
  const ref = getDb().collection(COLLECTION).doc(String(userId));
  const session = getSession(userId);
  if (isEmpty(session)) {
    await ref.delete();
    return;
  }
  await ref.set({
    // Firestore rejects undefined values; the JSON round trip drops them.
    ...JSON.parse(JSON.stringify(session)),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function withStoredSession(userId, next) {
  let before;
  try {
    before = await loadSession(userId);
  } catch (err) {
    // Carry on with whatever this instance has in memory.
    console.error('[session] load failed:', err.message);
    before = JSON.stringify(getSession(userId));
  }

  try {
    await next();
  } finally {
    if (JSON.stringify(getSession(userId)) !== before) {
      try {
        await saveSession(userId);
      } catch (err) {
        console.error('[session] save failed:', err.message);
      }
    }
  }
}

// userId -> promise of that user's last queued update
const queues = new Map();

/**
 * grammY middleware: loads the user's session from Firestore before the
 * handlers run and saves it afterwards if they changed it. Handlers keep using
 * the synchronous app/session.js. Updates of one user run one at a time, so
 * that loading for one can't overwrite changes another is still making.
 */
async function persistSession(ctx, next) {
  const userId = ctx.from?.id;
  if (!userId || !(ctx.message || ctx.callbackQuery)) return next();

  const previous = queues.get(userId) ?? Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(() => withStoredSession(userId, next));
  queues.set(userId, current);
  try {
    await current;
  } finally {
    if (queues.get(userId) === current) queues.delete(userId);
  }
}

/** Set by Cloud Run. Local polling stays in memory, away from real sessions. */
function isPersistenceEnabled() {
  return Boolean(process.env.K_SERVICE);
}

module.exports = { persistSession, isPersistenceEnabled };
