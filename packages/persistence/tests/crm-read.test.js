import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { crmDefaults, crmPhone, emptyCrmProfile } from '@woo-ops/contracts';
import { SqliteStore, readCrm, crmDetails } from '../dist/index.js';

const now = '2026-12-21T12:00:00.000Z';
const date = (day) => '2026-12-' + String(day).padStart(2, '0') + 'T12:00:00.000Z';
const phone = '01000000001';
const email = 'user@example.test';
const book = { sku: 'TERM-1', name: 'كيمياء الصف الثاني الثانوي', productId: '100', quantity: 1 };

test('CRM phone consent and handoff normalize Arabic and western digits alike', () => {
  assert.equal(crmPhone('٠١٠٠٠٠٠٠٠٠١'), crmPhone(phone));
  assert.equal(crmPhone('+۲۰ ۱۰ ۰۰۰۰ ۰۰۰۱'), '201000000001');
});

function setup(t) {
  const { db } = new SqliteStore(':memory:');
  t.after(() => db.close());
  for (const account of ['alpha', 'bravo']) {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(
      account,
      account,
      now,
      now,
    );
    db.prepare(
      'INSERT INTO connections(id,account_id,platform,store_url,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    ).run(
      account,
      account,
      'woocommerce',
      'https://' + account + '.example.test',
      'active',
      now,
      now,
    );
  }
  const order = (id, day, options = {}) => {
    const source = options.source ?? 'woo';
    const account = options.account ?? 'alpha';
    const status = options.status ?? (source === 'woo' ? 'processing' : 'confirmed');
    db.prepare(
      `INSERT INTO orders(id,account_id,connection_id,order_number,origin,local_status,remote_status,
    external_customer_id,customer_name,customer_email,customer_phone,normalized_json,notes_json,
    grand_total_minor,refund_minor,currency,created_at,updated_at,remote_created_at,remote_deleted_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      account,
      source === 'woo' ? account : null,
      id,
      source,
      source === 'manual' ? status : 'new',
      source === 'woo' ? status : null,
      options.registered ?? '0',
      options.name ?? 'Ahmed',
      options.email ?? email,
      options.phone ?? phone,
      JSON.stringify({
        lines: options.lines ?? [book],
        billing: { address_1: 'Billing Street', phone: options.billingPhone },
        shipping: { address_1: 'Shipping Street', state: 'EGC', phone: options.shippingPhone },
        transaction_id: 'never expose',
      }),
      JSON.stringify(options.notes ?? []),
      options.amount ?? '10000',
      options.refund ?? '0',
      options.currency ?? 'EGP',
      date(day),
      date(day),
      source === 'woo' ? date(day) : null,
      options.deleted ? now : null,
    );
  };
  const list = (filter = {}, settings = {}) =>
    readCrm(db, 'alpha', { ...crmDefaults, ...settings }, filter, now);
  const details = (key) => crmDetails(db, 'alpha', crmDefaults, key, now);
  return { db, order, list, details };
}

test('CRM 360 unifies Woo with manual history, nets partial refunds, separates currencies and excludes deleted and foreign orders', (t) => {
  const { db, order, list, details } = setup(t);
  order('a', 1, { email: '', source: 'manual', amount: '10050' });
  order('b', 2, {
    registered: '188',
    phone: '+20 100 000 0001',
    email: ' USER@example.test ',
    refund: '-501',
    notes: [{ id: 'n1', text: 'Order note', createdAt: date(2) }],
  });
  order('c', 3, {
    registered: '188',
    phone: '01200000001',
    amount: '9007199254740993',
    currency: 'USD',
  });
  order('d', 4, { status: 'refunded' });
  order('e', 5, { status: 'completed', refund: '10000' });
  order('f', 6, { status: 'cancelled', source: 'manual' });
  order('g', 7, { deleted: true });
  order('other', 8, { account: 'bravo', name: 'Private' });
  const { items, analytics } = list();
  assert.equal(items.length, 1);
  const customer = items[0];
  assert.equal(customer.orderCount, 6);
  assert.equal(customer.purchaseCount, 3);
  assert.equal(customer.spentMinor, '19549');
  assert.equal(customer.averageMinor, '9775');
  assert.equal(customer.points, 19);
  assert.equal(customer.lastPurchase, date(3));
  assert.equal(customer.daysSince, 18);
  assert.equal(customer.governorate, 'القاهرة');
  assert.deepEqual(customer.segments, ['loyal', 'recovery', 'review']);
  assert.equal(analytics.current.salesMinor, '19549');
  assert.equal(list({ source: 'manual' }).analytics.current.salesMinor, '10050');
  assert.equal(list({ source: 'manual' }).items[0].spentMinor, '19549');
  assert.equal(list({}, { currency: 'USD' }).analytics.current.salesMinor, '9007199254740993');
  assert.equal(list({ governorate: 'Cairo' }).items.length, 1);
  assert.equal(list({ search: 'Private' }).items.length, 0);
  assert.match(customer.key, /^[0-9a-f]{64}$/u);
  const detail = details(customer.key);
  assert.deepEqual(detail.customer, customer);
  assert.equal(detail.orders[0].id, 'f');
  assert.deepEqual(detail.phones, ['201000000001', '201200000001']);
  assert.equal(detail.addresses.length, 2);
  assert.equal(detail.events[0].body, 'Order note');
  assert.equal(detail.totals.find((x) => x.currency === 'USD').spentMinor, '9007199254740993');
  assert.doesNotMatch(JSON.stringify(detail), /never expose|Private/u);
  assert.equal(crmDetails(db, 'bravo', crmDefaults, customer.key, now), null);
});

test('CRM preserves ambiguous identities separately even when guest numbers or registered emails overlap', (t) => {
  const { order, list } = setup(t);
  order('a', 1, { registered: '1' });
  order('b', 2, { registered: '2' });
  order('c', 3, { email: 'other@example.test' });
  order('guest', 4, { email: '', source: 'manual' });
  order('anonymous1', 5, { email: '', phone: '' });
  order('anonymous2', 6, { email: '', phone: '' });
  const customers = list().items;
  assert.equal(customers.length, 6);
  assert.equal(new Set(customers.map((item) => item.key)).size, 6);
  assert.equal(
    customers.every((item) => item.orderCount === 1),
    true,
  );
});

test('CRM segments use configurable thresholds and later purchases resolve failed checkouts across channels', (t) => {
  const { order, list } = setup(t);
  order('a', 1, { status: 'failed' });
  order('b', 2, { status: 'cancelled' });
  assert.equal(list({ segment: 'recovery' }).items.length, 1);
  assert.equal(list({ segment: 'recovery' }, { recoveryDays: 7 }).items.length, 0);
  assert.equal(list({ segment: 'review' }, { reviewCount: 3 }).items.length, 0);
  order('c', 3, { source: 'manual' });
  assert.equal(list({ segment: 'recovery' }).items.length, 0);
  assert.equal(list({ segment: 'new' }).items.length, 1);
  assert.equal(list({ segment: 'new' }, { newDays: 10 }).items.length, 0);
  assert.equal(list({ segment: 'inactive' }, { inactiveDays: 18 }).items.length, 1);
  order('d', 6, { status: 'completed' });
  assert.equal(list({ segment: 'new' }).items.length, 0);
  assert.equal(list({ segment: 'loyal' }, { loyalOrders: 2 }).items.length, 1);
  assert.equal(list({ segment: 'vip' }, { vipMinor: '20000' }).items.length, 1);
});

test('CRM educational and book targeting uses historical purchases, account catalog and unfulfilled interest', (t) => {
  const { db, order, list, details } = setup(t);
  const catalog = (account, id, stock) =>
    db
      .prepare(
        `INSERT INTO catalog_items
   (id,account_id,connection_id,kind,external_id,sku,name,source_json,source_hash,created_at,updated_at)
   VALUES(?,?,?,'product',?,?,?,?,?,?,?)`,
      )
      .run(
        account + id,
        account,
        account,
        id,
        'TERM-' + (id === '100' ? '1' : '2'),
        book.name,
        JSON.stringify({ authors: [{ name: 'أحمد' }], source: { stock_status: stock } }),
        'hash',
        now,
        now,
      );
  catalog('alpha', '100', 'instock');
  catalog('alpha', '101', 'outofstock');
  catalog('bravo', '101', 'instock');
  const second = { sku: 'TERM-2', name: 'Chemistry 2', productId: '101', quantity: 1 };
  order('a', 1);
  order('b', 4, { status: 'failed', lines: [second] });
  const audience = {
    bought: 'term-1',
    missing: 'TERM-2',
    grade: 'الثانى الثانوي',
    subject: 'كيمياء',
    teacher: 'احمد',
  };
  const { items } = list(audience);
  assert.equal(items.length, 1);
  assert.deepEqual(details(items[0].key).suggestions, {
    grade: 'الصف الثاني الثانوي',
    subjects: 'كيمياء',
    teachers: 'أحمد',
  });
  assert.equal(list({ restocked: 'term-2' }).items.length, 0);
  db.prepare('UPDATE catalog_items SET source_json=? WHERE account_id=? AND external_id=?').run(
    '{"stock_status":"instock"}',
    'alpha',
    '101',
  );
  assert.equal(list({ restocked: 'term-2' }).items.length, 1);
  order('c', 5, { source: 'manual', lines: [second] });
  assert.equal(list(audience).items.length, 0);
  assert.equal(list({ restocked: 'term-2' }).items.length, 0);
});

function profile(db, key, fields) {
  db.prepare(
    'INSERT INTO crm_profiles(account_id,customer_key,revision,data_json) VALUES(?,?,?,?)',
  ).run('alpha', key, 1, JSON.stringify({ ...emptyCrmProfile, ...fields }));
}
function event(db, key, actor, kind, day, points = 0) {
  db.prepare(
    `INSERT INTO crm_events(id,account_id,customer_key,actor_id,actor_name,kind,body,outcome,points,created_at,request_hash)
   VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    'alpha',
    key,
    actor,
    actor,
    kind,
    'Follow up',
    '',
    '' + points,
    date(day),
    'hash',
  );
}

test('CRM retains an existing phone profile as registered purchases arrive and enforces shared-phone opt-outs', (t) => {
  const { db, order, list, details } = setup(t);
  order('a', 1, { source: 'manual', email: '' });
  const key = list().items[0].key;
  profile(db, key, {
    assigneeId: 'rep',
    grade: 'الثالث الثانوي',
    teachers: 'أمين',
    tags: ['Follow up'],
    nextAt: date(12),
    optedOut: true,
  });
  order('b', 2, { registered: '2' });
  const { items, analytics } = list({
    tag: 'follow up',
    due: 'overdue',
    assigneeId: 'rep',
    teacher: 'امين',
    grade: 'الثالث',
    contact: 'optedOut',
  });
  assert.equal(items[0].key, key);
  assert.equal(items[0].orderCount, 2);
  assert.equal(items[0].revision, 1);
  assert.equal(analytics.overdue, 1);
  assert.equal(list({ grade: 'الثاني' }).items.length, 0);
  order('c', 4, { registered: '3', email: 'other@example.test' });
  order('d', 5, { phone: '01100000002', email: 'third@example.test' });
  assert.equal(list({ contact: 'optedOut' }).items.length, 3);
  assert.equal(list({ contact: 'allowed' }).items.length, 1);
  assert.equal(list({ assigneeId: 'unassigned' }).items.length, 3);
  assert.equal(list({ sort: 'due' }).items[0].key, key);
  assert.ok(details(list({ search: 'other@example.test' }).items[0].key).customer.profile.optedOut);
  const block = createHash('sha256').update('201100000002').digest('hex');
  const add = db.prepare(
    'INSERT INTO crm_exclusions(account_id,phone_hash,customer_key) VALUES(?,?,?)',
  );
  add.run('bravo', block, 'external');
  assert.equal(list({ contact: 'allowed' }).items.length, 1);
  add.run('alpha', block, 'detached');
  assert.equal(list({ contact: 'allowed' }).items.length, 0);
});

test('CRM keeps anonymous profile history after order completion and suppresses newly observed shared delivery numbers', (t) => {
  const { db, order, list, details } = setup(t);
  order('unknown', 1, { phone: '', email: '', status: 'pending' });
  const key = list().items[0].key;
  profile(db, key, { optedOut: true });
  event(db, key, 'rep', 'note', 1);
  db.prepare(
    "UPDATE orders SET customer_phone=?, customer_email=?, remote_status='completed' WHERE id='unknown'",
  ).run(phone, email);
  order('customer', 2, { shippingPhone: '01200000005', billingPhone: '01100000002' });
  order('shared-delivery', 3, { email: 'other@example.test', phone: '01200000005' });
  order('shared-billing', 4, { email: 'third@example.test', phone: '01100000002' });
  assert.equal(list({ contact: 'allowed' }).items.length, 0);
  const detail = details(key);
  assert.equal(detail.events.length, 1);
  assert.equal(detail.customer.orderCount, 2);
  for (const item of list().items) assert.ok(details(item.key).customer.profile.optedOut);
});

test('CRM period comparison includes prior-only buyers and credits only the first subsequent sale to the latest outreach', (t) => {
  const { db, order, list, details } = setup(t);
  order('a', 1);
  order('b', 2, { phone: '01100000002', email: 'prior@example.test' });
  const key = list({ search: email }).items[0].key;
  event(db, key, 'rep1', 'call', 11);
  event(db, key, 'rep2', 'whatsapp', 12);
  event(db, key, 'rep1', 'note', 13);
  event(db, key, 'rep1', 'redeem', 13, 5);
  order('c', 14, { amount: '20000', refund: '150' });
  order('d', 15, { amount: '30000', source: 'manual' });
  order('e', 20, { phone: '01200000002', email: 'new@example.test' });
  const filter = { from: '2026-12-11', to: '2026-12-20', sort: 'spend' };
  const { items, analytics } = list(filter);
  assert.equal(items.length, 2);
  assert.equal(items[0].key, key);
  assert.equal(items[0].points, 54);
  assert.equal(items[0].spentMinor, '59850');
  assert.equal(items[0].averageMinor, '19950');
  assert.equal(details(key).events.length, 4);
  assert.deepEqual(analytics.current, {
    buyers: 2,
    newCustomers: 1,
    returning: 1,
    salesMinor: '59850',
    recoveredMinor: '19850',
  });
  assert.deepEqual(analytics.previous, {
    buyers: 2,
    newCustomers: 2,
    returning: 0,
    salesMinor: '20000',
    recoveredMinor: '0',
  });
  assert.deepEqual(analytics.staff, [
    { id: 'rep2', contacts: 1, converted: 1, recoveredMinor: '19850' },
    { id: 'rep1', contacts: 1, converted: 0, recoveredMinor: '0' },
  ]);
  assert.equal(analytics.top[0].key, key);
  assert.deepEqual(analytics.governorates, [{ name: 'القاهرة', count: 2 }]);
  assert.equal(list(filter, { conversionDays: 1 }).analytics.current.recoveredMinor, '0');
  assert.equal(list({ from: '2026-12-12', to: '2026-12-12' }).items.length, 1);
  assert.equal(list({ from: '2026-12-13', to: '2026-12-13' }).items.length, 0);
  assert.equal(list({ from: '2026-12-21' }).analytics.previous, null);
});
