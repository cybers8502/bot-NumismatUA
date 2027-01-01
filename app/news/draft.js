'use strict';

const { escapeHtml } = require('../utils');

// Telegram's caption limit is 1024; leaves room for the source link.
const MAX_NEWS_LENGTH = 900;

const COIN = /пам.ятн\p{L}*\s+монет/iu;
const BANKNOTE = /(?:пам.ятн|сувенірн|колекційн)\p{L}*\s+банкнот/iu;
const SET = /наб[іо]р\p{L}*[^.\n]{0,40}(монет|банкнот)/iu;
const HAS_DETAILS = /тираж|номінал/iu;

/**
 * New coins, collectible banknotes and sets of either. Loose on purpose: an
 * admin reviews every draft before it is sent.
 */
function isCoinNews(text) {
  return (
    [COIN, BANKNOTE, SET].some((regex) => regex.test(text)) &&
    HAS_DETAILS.test(text)
  );
}

function extractFacts(text) {
  const find = (regex) => text.match(regex)?.[1]?.trim() ?? null;
  const setOf = text.match(SET)?.[1].toLowerCase();
  const isSet = Boolean(setOf);
  const isBanknote = isSet ? setOf === 'банкнот' : !COIN.test(text);
  const noun = isSet ? 'наб[іо]р' : isBanknote ? 'банкнот' : 'монет';
  return {
    isSet,
    isBanknote,
    // The name in quotes after "монета"/"набір", but not the name of a series.
    title: find(
      new RegExp(
        `${noun}\\p{L}*[^.\\n«“»”]{0,40}(?<!сері[їя]\\s*)[«“]\\s*([^»”\\n]+)[»”]`,
        'iu',
      ),
    ),
    // In a set only when stated for each coin: they may differ.
    denomination: find(
      isSet
        ? /номіналом\s+(\d+\s+грив\p{L}+)\s+кожна/iu
        : /номінал\p{L}*[^.\n\d]{0,20}(\d+\s+грив\p{L}+)/iu,
    ),
    metal: find(
      /((?:срібла|золота)\s+[\d,]+\s+проби|нейзильберу|сплаву на основі цинку)/iu,
    ),
    mintage: find(
      /тираж(?:\s+(?:монети|набору))?\s*[–—-]\s*((?:до\s+)?\d[\d\s]*(?:тис\.\s*)?)(?:штук|шт)/iu,
    ),
    saleDate: find(
      /(?:придбати|реалізац|продаж)[^.\n]{0,120}?\sз\s+(\d{1,2}\s+\p{L}+\s+\d{4})\s+року/iu,
    ),
  };
}

/** Plain text of the draft; its first line is shown in bold. */
function buildDraftText(text) {
  const facts = extractFacts(text);
  const kind = facts.isSet
    ? `Новий набір ${facts.isBanknote ? 'банкнот' : 'монет'}`
    : `Нова пам’ятна ${facts.isBanknote ? 'банкнота' : 'монета'}`;
  const details = [
    facts.denomination && `Номінал: ${facts.denomination}`,
    facts.metal && `Матеріал: зі ${facts.metal}`.replace('зі н', 'з н'),
    facts.mintage && `Тираж: ${facts.mintage} шт.`,
    facts.saleDate
      ? `Продаж: з ${facts.saleDate} року`
      : 'Старт продажу: стежте на сайті НБУ.',
  ].filter(Boolean);
  return [
    `${facts.isBanknote ? '💵' : '🪙'} ${kind}${facts.title ? ` «${facts.title}»` : ' НБУ'}`,
    '',
    ...details,
  ].join('\n');
}

/** HTML of the message subscribers get. */
function renderNews({ text, sourceUrl, sourceLabel = 'Джерело: НБУ' }) {
  const [title, ...rest] = text.split('\n');
  return [
    `<b>${escapeHtml(title)}</b>`,
    ...rest.map(escapeHtml),
    '',
    `<a href="${sourceUrl}">${escapeHtml(sourceLabel)}</a>`,
  ].join('\n');
}

module.exports = {
  isCoinNews,
  extractFacts,
  buildDraftText,
  renderNews,
  MAX_NEWS_LENGTH,
};
