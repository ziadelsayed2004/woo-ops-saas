import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { CrmExports, CrmRepository, SqliteStore } from '@woo-ops/persistence';
import { createExportEffect } from '../src/export-effect.js';
import { deleteCrmExportFile } from '../src/crm-export.js';
import { createApiJobRunner } from '../src/job-runner.js';
import { readPrivateExport } from '../src/export-files.js';

const now = '2026-12-01T00:00:00.000Z';
const request = (values = {}) => ({
  format: 'xlsx',
  locale: 'ar',
  filter: { sort: 'spend' },
  book: 'Math',
  template: 'Hi {{name}}, "{{book}}"',
  requestId: randomUUID(),
  ...values,
});

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'crm-private-'));
  const store = new SqliteStore(':memory:');
  const { db } = store;
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function member(accountId = randomUUID()) {
    const actorId = randomUUID();
    db.prepare(
      'INSERT OR IGNORE INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)',
    ).run(accountId, 'Test', now, now);
    db.prepare(
      'INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES (?,?,?,?,?)',
    ).run(actorId, actorId + '@example.test', 'test', now, now);
    db.prepare(
      "INSERT INTO account_memberships(account_id,user_id,role,created_at) VALUES (?,?,'admin',?)",
    ).run(accountId, actorId, now);
    return { accountId, actorId, correlationId: randomUUID(), role: 'admin' };
  }
  const ctx = member(),
    peer = member(ctx.accountId),
    other = member();
  function seed(n) {
    db.prepare(
      `WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<?)
      INSERT INTO orders(id,account_id,origin,order_number,remote_status,local_status,currency,grand_total_minor,
        created_at,updated_at,customer_phone,customer_name,normalized_json)
      SELECT 'test-'||i,?,CASE WHEN i%2=1 THEN 'manual' ELSE 'woo' END,'order-'||i,'completed','confirmed',
        'EGP',CAST(100*i+5 AS TEXT),?,?,printf('010%08d',i),'Name '||i,'{"lines":[{"name":"Book"}]}' FROM numbers`,
    ).run(n, ctx.accountId, now, now);
  }
  const crm = new CrmRepository(db),
    repo = new CrmExports(store);
  const effect = createExportEffect(store, root);
  const run = async () => {
    const runner = createApiJobRunner(store, { effects: { export: effect }, concurrency: 1 });
    await runner.drain({ maxJobs: 1 });
  };
  const job = (id) => {
    const record = db
      .prepare(
        'SELECT j.id,j.status,j.payload_json FROM jobs j JOIN crm_exports e ON e.job_id=j.id WHERE e.id=? AND e.account_id=?',
      )
      .get(id, ctx.accountId);
    return {
      id: record.id,
      status: record.status,
      accountId: ctx.accountId,
      type: 'export.generate',
      payload: JSON.parse(record.payload_json),
    };
  };
  const bytes = (id) => {
    const file = repo.download(ctx, id);
    return readPrivateExport(root, file.filePath, file.checksum);
  };
  return { root, ctx, peer, other, db, repo, crm, seed, run, bytes, job, effect };
}

test('private CRM workbook spans selected pages, preserves a snapshot on replay and leaves orders untouched', async (t) => {
  const { root, ctx, peer, other, db, repo, crm, seed, run, bytes, job } = setup(t);
  seed(105);
  db.prepare("UPDATE orders SET customer_name='=2+2' WHERE id='test-105'").run();
  const first = crm.search(ctx.accountId, { sort: 'spend' }, 100);
  const next = crm.search(ctx.accountId, { sort: 'spend' }, 100, first.nextCursor);
  const input = request({ keys: [first.items[0].key, next.items.at(-1).key, first.items[0].key] });
  const row = repo.create(ctx, input);
  assert.equal(row.status, 'queued');
  assert.deepEqual(repo.create(ctx, input), row);
  assert.throws(() => repo.create(ctx, { ...input, book: 'changed' }), /CRM_EXPORT_CONFLICT/);
  assert.throws(() => repo.download(ctx, row.id), /CRM_EXPORT_NOT_READY/);
  assert.throws(() => repo.remove(ctx, row.id), /CRM_EXPORT_BUSY/);
  const current = job(row.id);
  assert.deepEqual(current.payload, { crmExportId: row.id });
  assert.throws(
    () => repo.snapshot({ ...current, id: randomUUID() }, row.id),
    /CRM_EXPORT_NOT_FOUND/,
  );
  repo.snapshot(current, row.id);
  db.prepare("UPDATE orders SET customer_name='Changed'").run();
  await run();
  assert.equal(job(row.id).status, 'succeeded');
  const finished = repo.get(ctx, row.id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.rowCount, 2);
  assert.deepEqual(repo.list(ctx), { items: [finished], nextCursor: null });
  assert.ok(!JSON.stringify(finished).includes('filePath'));
  const wb = new ExcelJS.Workbook();
  const stored = bytes(row.id);
  await wb.xlsx.load(stored);
  const sheet = wb.worksheets[0];
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.views[0].rightToLeft, true);
  assert.equal(sheet.getCell('A1').value, 'الاسم بالكامل');
  assert.equal(sheet.getCell('A2').value, "'=2+2");
  assert.equal(sheet.getCell('A3').value, 'Name 1');
  assert.equal(sheet.getCell('B2').value, '201000000105');
  assert.equal(sheet.getCell('B2').numFmt, '@');
  assert.equal(sheet.getCell('K2').value, 105.05);
  assert.equal(sheet.getCell('W2').value, 'Hi =2+2, "Math"');
  assert.deepEqual(bytes(row.id), stored);
  assert.equal(db.prepare('SELECT COUNT(data_json) n FROM crm_export_rows').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM order_export_events').get().n, 0);
  for (const foreign of [peer, other]) {
    assert.deepEqual(repo.list(foreign).items, []);
    for (const action of ['get', 'download', 'remove'])
      assert.throws(() => repo[action](foreign, row.id), /CRM_EXPORT_NOT_FOUND/);
  }
  const path = join(root, repo.download(ctx, row.id).filePath);
  deleteCrmExportFile(root, repo.remove(ctx, row.id));
  assert.equal(existsSync(path), false);
  assert.deepEqual(repo.list(ctx).items, []);
  assert.throws(() => repo.download(ctx, row.id), /CRM_EXPORT_NOT_FOUND/);
});

test('provider CSV counts only valid consenting contacts and revokes old files on a later opt-out', async (t) => {
  const { ctx, db, repo, crm, seed, run, bytes } = setup(t);
  seed(6);
  db.prepare("UPDATE orders SET customer_phone='invalid' WHERE id='test-5'").run();
  db.prepare("UPDATE orders SET customer_name='@unsafe' WHERE id='test-4'").run();
  function optOut(phone) {
    const customer = crm.search(ctx.accountId, {}, 10).items.find((c) => c.phone === phone);
    crm.update(ctx, customer.key, {
      kind: 'update',
      revision: customer.revision,
      profile: { ...customer.profile, optedOut: true },
      requestId: randomUUID(),
    });
  }
  optOut('201000000006');
  const row = repo.create(ctx, request({ format: 'csv', count: 2 }));
  await run();
  assert.equal(repo.get(ctx, row.id).rowCount, 2);
  assert.equal(
    bytes(row.id).toString('utf8'),
    [
      '\uFEFFphone,name,message',
      '"201000000004","\'@unsafe","Hi @unsafe, ""Math"""',
      '"201000000003","Name 3","Hi Name 3, ""Math"""',
      '',
    ].join('\r\n'),
  );
  optOut('201000000003');
  assert.throws(() => repo.download(ctx, row.id), /CRM_EXPORT_OPTED_OUT/);
  const filtered = repo.create(
    ctx,
    request({ format: 'xlsx', locale: 'en', filter: { source: 'manual' } }),
  );
  await run();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes(filtered.id));
  const names = wb.worksheets[0].getColumn(1).values.filter(Boolean);
  assert.deepEqual(names.sort(), ['Full name', 'Name 1', 'Name 5']);
});

test('worker checks current permissions and cancellation before reading a CRM audience', async (t) => {
  const { ctx, db, repo, seed, job, effect } = setup(t);
  seed(2);
  const row = repo.create(ctx, request());
  const current = job(row.id);
  const execution = {
    ...ctx,
    signal: new AbortController().signal,
    isCancellationRequested: () => true,
    reportProgress: () => {},
  };
  await assert.rejects(effect(current, execution), /JOB_CANCELLED/);
  db.prepare(
    'UPDATE account_memberships SET permissions_json=? WHERE account_id=? AND user_id=?',
  ).run('["customers:read","exports:read"]', ctx.accountId, ctx.actorId);
  assert.throws(() => repo.list(ctx), /CRM_EXPORT_FORBIDDEN/);
  assert.throws(() => repo.create(ctx, request()), /CRM_EXPORT_FORBIDDEN/);
  await assert.rejects(
    effect(current, { ...execution, isCancellationRequested: () => false }),
    /CRM_EXPORT_FORBIDDEN/,
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM crm_export_rows').get().n, 0);
});

test('all-results workbook includes more than ten thousand CRM customers without truncation', async (t) => {
  const { ctx, repo, seed, run, bytes } = setup(t);
  seed(10001);
  const row = repo.create(ctx, request());
  await run();
  assert.equal(repo.get(ctx, row.id).rowCount, 10001);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes(row.id));
  assert.equal(wb.worksheets[0].rowCount, 10002);
  assert.equal(wb.worksheets[0].getCell('A10002').value, 'Name 1');
});

test('worker resumes an interrupted first write and rechecks consent before writing another file', async (t) => {
  const { ctx, root, repo, crm, seed, run, job, effect, bytes } = setup(t);
  seed(1);
  const first = repo.create(ctx, request({ format: 'csv' }));
  const current = job(first.id);
  repo.snapshot(current, first.id);
  repo.stage(current, first.id, ctx.accountId + '/' + first.id + '.csv', 'a'.repeat(64));
  assert.equal(existsSync(join(root, ctx.accountId)), false);
  await run();
  assert.equal(repo.get(ctx, first.id).status, 'completed');
  assert.match(bytes(first.id).toString('utf8'), /Name 1/);

  const second = repo.create(ctx, request({ format: 'csv' }));
  const pending = job(second.id);
  repo.snapshot(pending, second.id);
  const customer = crm.search(ctx.accountId, {}, 10).items[0];
  crm.update(ctx, customer.key, {
    kind: 'update',
    revision: customer.revision,
    profile: { ...customer.profile, optedOut: true },
    requestId: randomUUID(),
  });
  await assert.rejects(
    effect(pending, {
      ...ctx,
      signal: new AbortController().signal,
      isCancellationRequested: () => false,
      reportProgress: () => {},
    }),
    /CRM_EXPORT_OPTED_OUT/,
  );
  assert.equal(existsSync(join(root, ctx.accountId, second.id + '.csv')), false);
});

test('historical downloads and pending work reject numbers newly shared by an opted-out customer', async (t) => {
  const { ctx, db, repo, crm, seed, run, job, bytes } = setup(t);
  seed(2);
  const [excluded, allowed] = crm.search(ctx.accountId, { sort: 'spend' }, 2).items;
  crm.update(ctx, excluded.key, {
    kind: 'update',
    revision: excluded.revision,
    profile: { ...excluded.profile, optedOut: true },
    requestId: randomUUID(),
  });
  const first = repo.create(ctx, request({ format: 'csv' }));
  await run();
  assert.ok(bytes(first.id).toString('utf8').includes(allowed.phone));
  const pending = repo.create(ctx, request());
  const current = job(pending.id);
  assert.equal(repo.snapshot(current, pending.id).row_count, 1);
  db.prepare(
    "UPDATE orders SET normalized_json=json_set(normalized_json,'$.shipping.phone',?) WHERE id='test-2'",
  ).run(allowed.phone);
  assert.equal(crm.detail(ctx.accountId, allowed.key).customer.profile.optedOut, true);
  assert.throws(() => repo.download(ctx, first.id), /CRM_EXPORT_OPTED_OUT/);
  assert.throws(
    () =>
      repo.stage(current, pending.id, ctx.accountId + '/' + pending.id + '.xlsx', 'a'.repeat(64)),
    /CRM_EXPORT_OPTED_OUT/,
  );
});
