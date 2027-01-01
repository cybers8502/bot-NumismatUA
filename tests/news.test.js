'use strict';

jest.mock('../app/news/store');
jest.mock('../app/news/mailbox');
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

const { GrammyError, InputFile } = require('grammy');
const { searchCoins } = require('../app/api');
const {
  handleReviewCallback,
  handleNewsEditMessage,
  handleMailLinkMessage,
} = require('../app/commands/news');
const { parsePosts, fetchChannelPosts } = require('../app/news/channel');
const {
  isCoinNews,
  extractFacts,
  buildDraftText,
  renderNews,
} = require('../app/news/draft');
const {
  findMailLinks,
  parseMail,
  buildSaleText,
} = require('../app/news/email');
const { checkMail, checkNews, sendApprovedNews } = require('../app/news/jobs');
const { fetchSaleMails } = require('../app/news/mailbox');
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
      isBanknote: false,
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

  test('drafts a set of banknotes', () => {
    const text =
      'Випускаємо особливий колекційний набір банкнот «До 30-річчя грошової реформи в Україні».\n' +
      '▪️пам’ятна банкнота номіналом 20 гривень зразка 2016 року;\n' +
      'Тираж набору – 950 штук.';
    expect(isCoinNews(text)).toBe(true);
    expect(buildDraftText(text)).toBe(
      '💵 Новий набір банкнот «До 30-річчя грошової реформи в Україні»\n\nТираж: 950 шт.\nСтарт продажу: стежте на сайті НБУ.',
    );
  });

  test('ignores the replacement of ordinary banknotes', () => {
    expect(
      isCoinNews('Заміна банкнот номіналом 50 і 200 гривень зразка 2003 року.'),
    ).toBe(false);
  });

  test('escapes HTML', () => {
    expect(renderNews({ text: '<a>\nб', sourceUrl: 'https://t.me/x/1' })).toBe(
      '<b>&lt;a&gt;</b>\nб\n\n<a href="https://t.me/x/1">Джерело: НБУ</a>',
    );
  });
});

describe('checkNews', () => {
  beforeEach(() => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(1),
    });
  });
  afterEach(() => jest.restoreAllMocks());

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
    // Uploaded, not passed as a URL: Telegram fails to fetch those.
    expect(api.sendPhoto.mock.calls[0][1]).toBeInstanceOf(InputFile);
  });

  test('drafts without a photo when it cannot be downloaded', async () => {
    fetch.mockResolvedValue({ ok: false, status: 404 });
    fetchChannelPosts.mockResolvedValue([post(4, 3)]);
    const api = makeApi();
    await checkNews(api, NOW);
    expect(api.sendMessage).toHaveBeenCalled();
    expect(store.createDraft.mock.calls[0][1].photo).toBeNull();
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

describe('sale emails', () => {
  const LINK = 'https://app.sendexpert.com/ua/view/11-222-abc123';
  const MAIL =
    '<img src="http://x/banner.jpg"><p><strong>Шановний клієнте!</strong></p>' +
    '<p>23 грудня 2026 року з 10:00 починається <span>реалізація</span></p>' +
    '<p style="a"><strong>Монета «А<br/>“Б”»</strong></p><p>Опис</p>' +
    '<img src="http://x/фото.png">' +
    '<p>номіналом 5 гривень буде доступною у кількості <strong>2103</strong> шт., із лімітом кожним клієнтом по <b>1</b><span> шт.</span></p>';

  afterEach(() => jest.restoreAllMocks());

  test('finds each email once', () => {
    expect(
      findMailLinks(`${LINK} ${LINK} https://evil.com/ua/view/1-2-a`),
    ).toEqual([{ url: LINK, id: 'mail222' }]);
  });

  test('reads the start, items and the photo of the first item', () => {
    const mail = parseMail(MAIL);
    expect(mail.photo).toBe('http://x/%D1%84%D0%BE%D1%82%D0%BE.png');
    expect(buildSaleText(mail)).toBe(
      '🔔 Старт продажу: 23 грудня 2026 року з 10:00\n\n▪️ Монета «А “Б”»\n5 гривень, 2103 шт., до 1 шт. на клієнта',
    );
  });

  test('keeps a long list within the limit', () => {
    const { start, items } = parseMail(MAIL);
    const text = buildSaleText({ start, items: Array(40).fill(items[0]) });
    expect(text.length).toBeLessThanOrEqual(900);
    expect(text).toMatch(/…і ще \d+$/);
  });

  test('drafts for admins only and keeps personal links out', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      text: async () => MAIL,
      arrayBuffer: async () => new ArrayBuffer(1),
    });
    const api = makeApi();
    const message = (id) => ({
      from: { id },
      api,
      message: { text: LINK },
      reply: jest.fn(),
    });
    expect(await handleMailLinkMessage(message(2))).toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    expect(await handleMailLinkMessage(message(1))).toBe(true);
    const [id, draft] = store.createDraft.mock.calls[0];
    expect(id).toBe('mail222');
    expect(JSON.stringify(draft)).not.toContain('sendexpert');
  });

  describe('checkMail', () => {
    const TRACK =
      '<a href="http://app.sendexpert.com/ru/track/11-222-abc"></a>';

    test('drafts an email once, under the same id as its link', async () => {
      fetchSaleMails.mockResolvedValue([{ key: 'msg1', html: MAIL + TRACK }]);
      await checkMail(makeApi(), {});
      expect(store.createDraft.mock.calls[0][0]).toBe('mail222');
      store.getNews.mockResolvedValue({});
      await checkMail(makeApi(), {});
      expect(store.createDraft).toHaveBeenCalledTimes(1);
    });

    test('reports an email it cannot read once', async () => {
      fetchSaleMails.mockResolvedValue([{ key: 'msg1', html: '<p>Х</p>' }]);
      const api = makeApi();
      await checkMail(api, {});
      expect(store.markUnrecognized).toHaveBeenCalledWith('msg1');
      store.getNews.mockResolvedValue({});
      await checkMail(api, {});
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    });

    test('alerts the admins when the mailbox cannot be read', async () => {
      fetchSaleMails.mockRejectedValue(new Error('Login failed'));
      store.shouldAlert.mockResolvedValue(true);
      const api = makeApi();
      await checkMail(api, {});
      expect(api.sendMessage.mock.calls[0][1]).toContain('Login failed');
    });
  });
});
