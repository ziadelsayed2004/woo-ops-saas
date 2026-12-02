import assert from 'node:assert/strict';
import test from 'node:test';
import { registerFinanceRoutes } from '../dist/finance.js';

test('only finance activity extends the owner unlock and idle expiry forces a new PIN', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const routes = new Map();
  const app = {
    get(path, handler) {
      routes.set('GET ' + path, handler);
    },
    post(path, ...handlers) {
      routes.set('POST ' + path, handlers.at(-1));
    },
  };
  const user = { role: 'owner', id: 'owner', accountId: 'account' };
  registerFinanceRoutes(app, {
    user: () => user,
    context: () => ({ accountId: user.accountId, correlationId: 'test' }),
    pin: '123456',
    binding: () => 'session',
    csrf: () => true,
    repo: {
      unlock(_context, matched) {
        assert.equal(matched, true);
      },
      accounts: () => [],
      employees: () => [],
    },
    error: (response, status, code) => response.status(status).json({ code }),
  });
  const call = (method, path, body) => {
    const result = { status: 200 };
    routes.get(method + ' /api/v1/finance/' + path)(
      { method, body },
      {
        status(status) {
          result.status = status;
          return this;
        },
        json(value) {
          result.body = value;
        },
      },
    );
    return result;
  };

  const status = () => call('GET', 'status').body.unlocked;
  assert.equal(status(), false);
  assert.equal(call('POST', 'unlock', { pin: '123456' }).status, 200);
  t.mock.timers.tick(14 * 60_000);
  assert.equal(call('GET', 'setup').status, 200);
  t.mock.timers.tick(14 * 60_000);
  assert.equal(status(), true);
  t.mock.timers.tick(60_000);
  assert.equal(status(), false);
  assert.deepEqual(call('GET', 'setup'), { status: 403, body: { code: 'FINANCE_LOCKED' } });
});
