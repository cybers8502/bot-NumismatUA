'use strict';

const admin = require('firebase-admin');
const { getDb } = require('../firestore');

// bot_news/<id>: { status, text, sourceUrl, photo, coinId, cursor, sent, failed }
//   status: draft → approved → sent, or draft → skipped;
//   unrecognized (msg<hash>): an email the bot could not read
// bot_subscribers/<userId>: exists only while the user is subscribed
const newsRef = (id) => getDb().collection('bot_news').doc(id);
const subscribers = () => getDb().collection('bot_subscribers');
const alertRef = (name) => getDb().collection('bot_news_state').doc(name);
const now = () => admin.firestore.FieldValue.serverTimestamp();

async function isSubscribed(userId) {
  return (await subscribers().doc(String(userId)).get()).exists;
}

async function setSubscribed(userId, subscribed) {
  const ref = subscribers().doc(String(userId));
  if (subscribed) await ref.set({ subscribedAt: now() });
  else await ref.delete();
}

async function countSubscribers() {
  return (await subscribers().count().get()).data().count;
}

/** Next subscribers after `cursor`, in id order. */
async function getSubscribersAfter(cursor, limit) {
  let query = subscribers().orderBy(admin.firestore.FieldPath.documentId());
  if (cursor) query = query.startAfter(cursor);
  return (await query.limit(limit).get()).docs.map((doc) => doc.id);
}

async function getNews(id) {
  const snap = await newsRef(id).get();
  return snap.exists ? { id, ...snap.data() } : null;
}

async function createDraft(id, draft) {
  await newsRef(id).create({ ...draft, status: 'draft', createdAt: now() });
}

/** Remembers an email that made no news, so that it is reported only once. */
async function markUnrecognized(id) {
  await newsRef(id).set({ status: 'unrecognized', createdAt: now() });
}

async function updateNews(id, fields) {
  await newsRef(id).update({ ...fields, updatedAt: now() });
}

/**
 * Applies `fields` only if the item is still a draft, so that two taps (or two
 * admins) can't approve it twice or change it once it is going out.
 * @returns {Promise<boolean>} whether it was applied
 */
async function updateDraft(id, fields) {
  return getDb().runTransaction(async (tx) => {
    const snap = await tx.get(newsRef(id));
    if (snap.data()?.status !== 'draft') return false;
    tx.update(newsRef(id), { ...fields, updatedAt: now() });
    return true;
  });
}

async function getApprovedNews() {
  const snap = await getDb()
    .collection('bot_news')
    .where('status', '==', 'approved')
    .get();
  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

/** True at most once per `intervalMs`, to keep a lasting failure quiet. */
async function shouldAlert(name, intervalMs) {
  const last = (await alertRef(name).get()).data()?.lastAlertAt;
  if (last && Date.now() - last.toMillis() < intervalMs) return false;
  await alertRef(name).set({ lastAlertAt: now() });
  return true;
}

module.exports = {
  isSubscribed,
  setSubscribed,
  countSubscribers,
  getSubscribersAfter,
  getNews,
  createDraft,
  markUnrecognized,
  updateNews,
  updateDraft,
  getApprovedNews,
  shouldAlert,
};
