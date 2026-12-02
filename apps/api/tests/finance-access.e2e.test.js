import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { FinanceRepository, SqliteStore } from '@woo-ops/persistence';
import { AuthService } from '../dist/auth.js';
import { readFinancePin, registerFinanceRoutes } from '../dist/finance.js';

test('finance uses the default only when no nonempty PIN override is configured', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'finance-pin-'));
  const path = pathToFileURL(join(directory, '.env'));
  const name = 'WOO_OPS_FINANCE_PIN';
  const previous = process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
    rmSync(directory, { recursive: true, force: true });
  });

  delete process.env[name];
  const defaultVerifier = readFinancePin(path);
  assert.equal(typeof defaultVerifier, 'function');
  assert.equal(defaultVerifier('000000'), false);

  writeFileSync(path, name + '=\n');
  assert.equal(typeof readFinancePin(path), 'function');
  writeFileSync(path, name + '=731905\n');
  const fileVerifier = readFinancePin(path);
  assert.equal(fileVerifier('731905'), true);
  assert.equal(fileVerifier('045216'), false);

  process.env[name] = '045216';
  assert.equal(readFinancePin(path)('045216'), true);
  assert.equal(readFinancePin(path)('731905'), false);
  process.env[name] = 'invalid';
  assert.equal(readFinancePin(path), undefined);
  delete process.env[name];
  writeFileSync(path, name + '=12345\n');
  assert.equal(readFinancePin(path), undefined);
});

test('a throttled owner is blocked before the PIN verifier runs', (t) => {
  const store = new SqliteStore(':memory:');
  t.after(() => store.db.close());
  const auth = new AuthService(store.db);
  const owner = auth.register('pin-throttle@example.test', 'synthetic fixture password', 'Test');
  const context = { accountId: owner.accountId, actorId: owner.id, correlationId: 'pin-throttle' };
  const repo = new FinanceRepository(store.db);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.throws(
      () => repo.unlock(context, () => false, attempt),
      attempt < 4 ? /FINANCE_PIN_INVALID/ : /FINANCE_PIN_THROTTLED/,
    );
  }
  assert.throws(
    () => repo.unlock(context, () => assert.fail('Verifier ran during cooldown'), 5),
    /FINANCE_PIN_THROTTLED/,
  );
});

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
    verifyPin: (pin) => pin === '123456',
    binding: () => 'session',
    csrf: () => true,
    repo: {
      unlock(_context, verify) {
        assert.equal(verify(), true);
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
