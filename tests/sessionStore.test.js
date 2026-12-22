'use strict';

const mockDocs = new Map();
const mockFail = { get: false };
jest.mock('../app/firestore', () => ({
  getDb: () => ({
    collection: () => ({
      doc: (id) => ({
        get: async () => {
          if (mockFail.get) throw new Error('unavailable');
          const data = mockDocs.get(id);
          return { exists: Boolean(data), data: () => data };
        },
        set: async (data) => {
          mockDocs.set(id, {
            ...data,
            updatedAt: { toMillis: () => Date.now() },
          });
        },
        delete: async () => {
          mockDocs.delete(id);
        },
      }),
    }),
  }),
}));

const { persistSession } = require('../app/sessionStore');
const { getSession, setSession, clearSession } = require('../app/session');

const ctx = { from: { id: 7 }, message: { text: 'x' } };
const tokens = { state: null, username: 'u', authToken: 'a' };
const at = (ms) => ({ toMillis: () => ms });

beforeEach(() => {
  mockDocs.clear();
  mockFail.get = false;
  clearSession(7);
});

test('a session survives an instance restart', async () => {
  await persistSession(ctx, async () =>
    setSession(7, { ...tokens, refreshToken: undefined }),
  );
  clearSession(7); // restart
  let seen;
  await persistSession(ctx, async () => {
    seen = getSession(7);
  });
  expect(seen).toEqual(tokens);
});

test('logout deletes the stored session', async () => {
  mockDocs.set('7', { ...tokens, updatedAt: at(0) });
  await persistSession(ctx, async () => clearSession(7));
  expect(mockDocs.has('7')).toBe(false);
});

test('a logout on another instance is honoured here', async () => {
  setSession(7, tokens);
  await persistSession(ctx, async () => {
    expect(getSession(7).authToken).toBeUndefined();
  });
});

test('an old unfinished step is dropped, a recent one and old logins kept', async () => {
  const twoHoursAgo = at(Date.now() - 2 * 60 * 60 * 1000);
  const state = async () => {
    let s;
    await persistSession(ctx, async () => {
      s = getSession(7);
    });
    return s;
  };

  mockDocs.set('7', { state: 'awaiting_username', updatedAt: twoHoursAgo });
  expect((await state()).state).toBeNull();
  expect(mockDocs.has('7')).toBe(false);

  mockDocs.set('7', { state: 'awaiting_username', updatedAt: at(Date.now()) });
  expect((await state()).state).toBe('awaiting_username');

  mockDocs.set('7', { ...tokens, updatedAt: twoHoursAgo });
  expect((await state()).authToken).toBe('a');
});

test('keeps working from memory when Firestore is down', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  setSession(7, tokens);
  mockFail.get = true;
  let seen;
  await persistSession(ctx, async () => {
    seen = getSession(7);
  });
  expect(seen).toEqual(tokens);
});

test('updates of one user run in order, even after a failure', async () => {
  const log = [];
  const first = persistSession(ctx, async () => {
    await new Promise((r) => setTimeout(r, 20));
    setSession(7, { state: 'awaiting_username' });
    log.push('first');
    throw new Error('handler failed');
  });
  const second = persistSession(ctx, async () => {
    log.push(getSession(7).state);
  });
  await expect(first).rejects.toThrow('handler failed');
  await second;
  expect(log).toEqual(['first', 'awaiting_username']);
});
