import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { generateManualImportTemplate, parseManualImportWorkbook } from '../dist/index.js';
import { MANUAL_IMPORT_COLUMNS } from '@woo-ops/domain';

const workbook = async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await generateManualImportTemplate());
  return book;
};
test('Arabic import template preserves text identity, has no sample orders and round-trips grouped rows', async () => {
  const book = await workbook();
  const sheet = book.worksheets[0];
  assert.equal(sheet.views[0].rightToLeft, true);
  assert.deepEqual(
    sheet.getRow(1).values.slice(1),
    MANUAL_IMPORT_COLUMNS.map(([, label]) => label),
  );
  assert.equal(sheet.getRow(1).fill.fgColor.argb, 'FFF1F3F5');
  await assert.rejects(
    parseManualImportWorkbook(await book.xlsx.writeBuffer()),
    /MANUAL_IMPORT_EMPTY/,
  );
  sheet.addRow([
    'REF-001',
    'أحمد محمد',
    '01001234567',
    '',
    'القاهرة',
    'مدينة نصر',
    'شارع 1',
    '00123',
    2,
  ]);
  sheet.addRow(['REF-001', '', '', '', '', '', '', 'VAR-002', 1]);
  const parsed = await parseManualImportWorkbook(await book.xlsx.writeBuffer());
  assert.equal(parsed.issues.length, 0);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].phone, '01001234567');
  assert.equal(parsed.rows[0].sku, '00123');
  assert.equal(parsed.rows[1].reference, 'REF-001');
  assert.equal(parsed.rows[0].quantity, '2');
});
test('import rejects formula cells and numeric phones, changed headers, sparse oversized sheets and corrupt ZIP sizes', async () => {
  const book = await workbook();
  const sheet = book.worksheets[0];
  sheet.addRow([
    'R',
    'Name',
    1001234567,
    '',
    'EGC',
    '',
    'Street',
    { formula: '1+1', result: 2 },
    1,
  ]);
  const result = await parseManualImportWorkbook(await book.xlsx.writeBuffer());
  assert.ok(result.issues.some((issue) => issue.field === 'phone'));
  assert.ok(result.issues.some((issue) => issue.field === 'sku'));
  sheet.getCell('A1').value = 'Wrong';
  await assert.rejects(parseManualImportWorkbook(await book.xlsx.writeBuffer()), /HEADERS_INVALID/);
  sheet.getCell('A1').value = MANUAL_IMPORT_COLUMNS[0][1];
  sheet.getCell('A100000').value = 'Oversized';
  await assert.rejects(parseManualImportWorkbook(await book.xlsx.writeBuffer()), /MANUAL_IMPORT_/);
  const bytes = Buffer.from(await generateManualImportTemplate());
  const entry = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bytes.writeUInt32LE(0, entry + 24);
  await assert.rejects(parseManualImportWorkbook(bytes), /FILE_INVALID/);
  await assert.rejects(parseManualImportWorkbook(Buffer.from('not a workbook')), /FILE_INVALID/);
});
