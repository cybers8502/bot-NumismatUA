'use strict';

jest.mock('../app/news/store');
jest.mock('../app/news/channel', () => ({
  ...jest.requireActual('../app/news/channel'),
  fetchChannelPosts: jest.fn(),
}));
jest.mock('../app/api', () => ({
  searchCoins: jest.fn().mockResolvedValue([]),
}));
jest.mock('../app/analytics', () => ({
  logEvent: jest.fn().mockResolvedValue(),
}));

const { GrammyError } = require('grammy');
const { searchCoins } = require('../app/api');
const {
  handleReviewCallback,
  handleNewsEditMessage,
} = require('../app/commands/news');
const { parsePosts, fetchChannelPosts } = require('../app/news/channel');
const {
  isCoinNews,
  extractFacts,
  buildDraftText,
  renderNews,
} = require('../app/news/draft');
const { checkNews, sendApprovedNews } = require('../app/news/jobs');
const store = require('../app/news/store');
const { getSession, setSession } = require('../app/session');

const COIN_POST =
  'Підготували пам’ятну монету з серії «Східний календар».\n' +
  '🟢 Про пам’ятну монету «Рік Кози»\n' +
  'Монета має номінал 5 гривень і виготовлена з нейзильберу.\n' +
  '▪️Тираж – 80 000 штук у сувенірному пакованні.';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000);

const makeApi = () => ({
  sendMessage: jest.fn().mockResolvedValue({}),
  sendPhoto: jest.fn().mockResolvedValue({ photo: [{ file_id: 'FILE' }] }),
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  searchCoins.mockResolvedValue([]);
  process.env.BOT_ADMIN_IDS = '1';
});

test('parsePosts reads text and takes the photo from the next message', () => {
  const message = (id, body) =>
    `<div data-post="nbu_ua/${id}">${body}<time datetime="2026-12-22T09:00:00+00:00"></time></div>`;
  const posts = parsePosts(
    message(
      1,
      '<div class="tgme_widget_message_text js-message_text" dir="auto">А &amp; <b>Б</b><br/>В&#39;</div>',
    ) +
      message(
        2,
        `<a class="tgme_widget_message_photo_wrap" style="width:1px;background-image:url('https://x/p.jpg')"></a>`,
      ),
  );
  expect(posts[0]).toMatchObject({
    id: 1,
    text: "А & Б\nВ'",
    photo: 'https://x/p.jpg',
  });
});

describe('drafts', () => {
  test('uses the coin name, not the series', () => {
    expect(isCoinNews(COIN_POST)).toBe(true);
    expect(extractFacts(COIN_POST)).toEqual({
      isSet: false,
      title: 'Рік Кози',
      denomination: '5 гривень',
      metal: 'нейзильберу',
      mintage: '80 000',
      saleDate: null,
    });
  });

  test('ignores withdrawal of ordinary coins', () => {
    expect(isCoinNews('Монети номіналом 10 копійок вилучаються.')).toBe(false);
  });

  test('does not present the mintage of rolls as that of the coin', () => {
    const text = 'пам’ятні монети в роликах, тираж кожного – 15 тис. шт.';
    expect(extractFacts(text).mintage).toBeNull();
  });

  test('reads the sale date of a set', () => {
    const text =
      'Випускаємо колекційний набір «Монети України 2026».\nТираж набору – 10 000 штук.\n' +
      'Придбати його можна буде з 18 грудня 2026 року в інтернет-магазині.';
    expect(buildDraftText(text)).toBe(
      '🪙 Новий набір монет «Монети України 2026»\n\nТираж: 10 000 шт.\nПродаж: з 18 грудня 2026 року',
    );
  });

  test('escapes HTML', () => {
    expect(renderNews({ text: '<a>\nб', sourceUrl: 'https://t.me/x/1' })).toBe(
      '<b>&lt;a&gt;</b>\nб\n\n<a href="https://t.me/x/1">Джерело: НБУ</a>',
    );
  });
});

describe('checkNews', () => {
  const post = (id, h, text = COIN_POST) => ({
    id,
    date: hoursAgo(h),
    text,
    photo: 'https://x/p.jpg',
  });

  test('drafts only new, recent coin posts', async () => {
    fetchChannelPosts.mockResolvedValue([
      post(1, 100),
      post(2, 5),
      post(3, 4, 'Облікова ставка'),
      post(4, 3),
      post(5, 0),
    ]);
    store.getNews.mockImplementation(async (id) => (id === 'tg2' ? {} : null));
    const api = makeApi();
    await checkNews(api, NOW);
    expect(store.createDraft.mock.calls.map(([id]) => id)).toEqual(['tg4']);
    expect(store.createDraft.mock.calls[0][1].photo).toBe('FILE');
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
  });

  test('is not stored when no admin got it, so it is retried', async () => {
    fetchChannelPosts.mockResolvedValue([post(4, 3)]);
    const api = makeApi();
    api.sendPhoto.mockRejectedValue(new Error('x'));
    api.sendMessage.mockRejectedValue(new Error('x'));
    await checkNews(api, NOW);
    expect(store.createDraft).not.toHaveBeenCalled();
  });

  test('alerts the admins when the channel cannot be read', async () => {
    fetchChannelPosts.mockRejectedValue(new Error('HTTP 500'));
    store.shouldAlert.mockResolvedValue(true);
    const api = makeApi();
    await checkNews(api, NOW);
    expect(api.sendMessage.mock.calls[0][1]).toContain('HTTP 500');
  });
});

describe('sendApprovedNews', () => {
  const news = { id: 'tg1', text: 'Т', sourceUrl: 'https://x', cursor: '5' };

  test('resumes from the cursor and drops users who blocked the bot', async () => {
    store.getApprovedNews.mockResolvedValue([news]);
    store.getSubscribersAfter
      .mockResolvedValueOnce(['6', '7'])
      .mockResolvedValueOnce([]);
    const api = makeApi();
    api.sendMessage.mockImplementation(async (id) => {
      expect(store.updateNews).toHaveBeenCalledWith('tg1', { cursor: '7' });
      if (id === '7') {
        throw new GrammyError(
          'x',
          { ok: false, error_code: 403, description: 'blocked' },
          'sendMessage',
          {},
        );
      }
      return {};
    });
    await sendApprovedNews(api, 60_000);
    expect(store.getSubscribersAfter.mock.calls.map(([c]) => c)).toEqual([
      '5',
      '7',
    ]);
    expect(store.setSubscribed).toHaveBeenCalledWith('7', false);
    expect(store.updateNews).toHaveBeenLastCalledWith('tg1', {
      status: 'sent',
    });
  });

  test('stops without marking it sent when out of time', async () => {
    store.getApprovedNews.mockResolvedValue([news]);
    await sendApprovedNews(makeApi(), -1);
    expect(store.updateNews).not.toHaveBeenCalled();
  });
});

describe('review', () => {
  const ctx = (id, action = 'send') => ({
    from: { id },
    chat: { id },
    match: ['', action, 'tg1'],
    answerCallbackQuery: jest.fn(),
    editMessageReplyMarkup: jest.fn(),
    reply: jest.fn(),
  });

  test('only an admin can approve, even with no admins configured', async () => {
    store.updateDraft.mockResolvedValue(true);
    await handleReviewCallback(ctx(2));
    process.env.BOT_ADMIN_IDS = '';
    await handleReviewCallback(ctx(1));
    expect(store.updateDraft).not.toHaveBeenCalled();

    process.env.BOT_ADMIN_IDS = '1';
    await handleReviewCallback(ctx(1));
    expect(store.updateDraft).toHaveBeenCalledWith('tg1', {
      status: 'approved',
    });
  });

  test('edit takes the next message as the new text', async () => {
    store.getNews.mockResolvedValue({
      id: 'tg1',
      status: 'draft',
      text: 'Новий',
      sourceUrl: 'https://x',
    });
    store.updateDraft.mockResolvedValue(true);
    await handleReviewCallback(ctx(1, 'edit'));
    const api = makeApi();
    const message = { ...ctx(1), api, message: { text: 'Новий' } };
    expect(await handleNewsEditMessage(message)).toBe(true);
    expect(store.updateDraft).toHaveBeenCalledWith('tg1', { text: 'Новий' });
    expect(api.sendMessage).toHaveBeenCalled();
    expect(getSession(1).state).toBeNull();

    setSession(1, { state: 'awaiting_username' });
    expect(await handleNewsEditMessage(message)).toBe(false);
  });
});
