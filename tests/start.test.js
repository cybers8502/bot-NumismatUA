'use strict';

jest.mock('../app/analytics', () => ({
  ...jest.requireActual('../app/analytics'),
  logEvent: jest.fn().mockResolvedValue(),
}));
jest.mock('../app/api', () => ({
  searchCoins: jest.fn().mockResolvedValue([]),
}));

const {
  logEvent,
  isQuickBlock,
  summarizeSources,
} = require('../app/analytics');
const { searchCoins } = require('../app/api');
const {
  handleStart,
  handleExampleCallback,
  EXAMPLE_QUERIES,
} = require('../app/commands/start');
const { getSession, setSession } = require('../app/session');

function startCtx(overrides = {}) {
  return {
    from: { id: 1, language_code: 'uk', username: 'x' },
    chat: { type: 'private' },
    message: { date: 1000 },
    match: '',
    reply: jest.fn().mockResolvedValue(),
    ...overrides,
  };
}

const inlineButtons = (ctx) =>
  ctx.reply.mock.calls[1][1].reply_markup.inline_keyboard.flat();

beforeEach(() => {
  jest.clearAllMocks();
  process.env.WEBAPP_URL = 'https://example.com';
});

describe('/start', () => {
  test('offers every example and the Mini App', async () => {
    const ctx = startCtx();
    await handleStart(ctx);
    const buttons = inlineButtons(ctx);
    expect(
      buttons.filter((b) => b.callback_data?.startsWith('example_')),
    ).toHaveLength(EXAMPLE_QUERIES.length);
    expect(buttons.some((b) => b.callback_data === 'news_sub')).toBe(true);
    expect(buttons.at(-1).web_app.url).toBe('https://example.com');
  });

  test('omits the Mini App button in groups and when unconfigured', async () => {
    const group = startCtx({ chat: { type: 'group' } });
    await handleStart(group);
    expect(inlineButtons(group).some((b) => b.web_app)).toBe(false);

    delete process.env.WEBAPP_URL;
    const ctx = startCtx();
    await handleStart(ctx);
    expect(inlineButtons(ctx).some((b) => b.web_app)).toBe(false);
  });

  test.each([
    ['', 'direct'],
    ['fb_group-1', 'fb_group-1'],
    ['<b>bad', 'invalid'],
  ])('logs payload %p as source %p', async (match, source) => {
    await handleStart(startCtx({ match }));
    expect(logEvent).toHaveBeenCalledWith(
      'start',
      1,
      { source, language: 'uk', hasUsername: true, isPremium: false },
      { lastStartAt: new Date(1000 * 1000) },
    );
  });

  test('cancels an unfinished login', async () => {
    setSession(1, { state: 'awaiting_username' });
    await handleStart(startCtx());
    expect(getSession(1).state).toBeNull();
  });
});

test('example button runs its search', async () => {
  const ctx = startCtx({
    match: ['example_1', '1'],
    answerCallbackQuery: jest.fn().mockResolvedValue(),
  });
  await handleExampleCallback(ctx);
  expect(searchCoins).toHaveBeenCalledWith(EXAMPLE_QUERIES[1]);
  expect(logEvent).toHaveBeenCalledWith(
    'search',
    1,
    expect.objectContaining({ via: 'example' }),
  );
});

test('isQuickBlock needs a recent start and no other activity', () => {
  const user = (eventCount) => ({
    eventCount,
    lastStartAt: { toMillis: () => 1_000_000 },
  });
  expect(isQuickBlock(user(1), 1005)).toBe(true);
  expect(isQuickBlock(user(1), 1011)).toBe(false);
  expect(isQuickBlock(user(2), 1005)).toBe(false);
  expect(isQuickBlock(undefined, 1005)).toBe(false);
});

test('summarizeSources uses the first start and counts searchers once', () => {
  expect(
    summarizeSources([
      { type: 'start', userId: 'a', meta: { source: 'fb' } },
      { type: 'start', userId: 'a', meta: { source: 'direct' } },
      { type: 'search', userId: 'a' },
      { type: 'search', userId: 'a' },
      { type: 'start', userId: 'b', meta: { source: 'fb' } },
      { type: 'start', userId: 'c' },
    ]),
  ).toEqual([
    { source: 'fb', users: 2, searched: 1 },
    { source: 'unknown', users: 1, searched: 0 },
  ]);
});
