import ExcelJS from 'exceljs';
import { inflateRawSync } from 'node:zlib';
import {
  MANUAL_IMPORT_COLUMNS,
  MAX_MANUAL_IMPORT_ROWS,
  type ManualImportRow,
  type ManualImportIssue,
} from '@woo-ops/domain';

export const MANUAL_IMPORT_FILE_LIMIT = 2 * 1024 * 1024;
const SHEET = 'الطلبات اليدوية';

/** Bound real inflated bytes before ExcelJS sees an untrusted ZIP, including forged ZIP sizes. */
const validateArchive = (bytes: Uint8Array): void => {
  const zip = Buffer.from(bytes);
  if (zip.length < 22 || zip.length > MANUAL_IMPORT_FILE_LIMIT)
    throw new Error('MANUAL_IMPORT_FILE_INVALID');
  let end = zip.length - 22;
  for (; end >= Math.max(0, zip.length - 65557); end--)
    if (zip.readUInt32LE(end) === 0x06054b50) break;
  if (
    end < 0 ||
    zip.readUInt32LE(end) !== 0x06054b50 ||
    end + 22 + zip.readUInt16LE(end + 20) !== zip.length ||
    zip.readUInt16LE(end + 4) ||
    zip.readUInt16LE(end + 6)
  )
    throw new Error('MANUAL_IMPORT_FILE_INVALID');
  const entries = zip.readUInt16LE(end + 10);
  if (entries < 1 || entries > 100) throw new Error('MANUAL_IMPORT_FILE_INVALID');
  let cursor = zip.readUInt32LE(end + 16);
  let total = 0;
  let worksheets = 0;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50)
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const packed = zip.readUInt32LE(cursor + 20);
    const unpacked = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const next =
      cursor + 46 + nameLength + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    total += unpacked;
    if (
      next > end ||
      flags & 1 ||
      ![0, 8].includes(method) ||
      unpacked > 8 * 1024 * 1024 ||
      total > 16 * 1024 * 1024 ||
      /(?:^|\/)\.\.(?:\/|$)|externalLinks|vbaProject|embeddings|xl\/media\//iu.test(name)
    )
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    const local = zip.readUInt32LE(cursor + 42);
    if (local + 30 > cursor || zip.readUInt32LE(local) !== 0x04034b50)
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + packed > zip.readUInt32LE(end + 16)) throw new Error('MANUAL_IMPORT_FILE_INVALID');
    const raw = zip.subarray(start, start + packed);
    const content =
      method === 0
        ? raw
        : inflateRawSync(new Uint8Array(raw), { maxOutputLength: Math.max(1, unpacked + 1) });
    if (content.length !== unpacked) throw new Error('MANUAL_IMPORT_FILE_INVALID');
    if (name.endsWith('.xml') && /\u0000|<!DOCTYPE|<!ENTITY/iu.test(content.toString('utf8')))
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    if (/^xl\/worksheets\/[^/]+\.xml$/u.test(name)) {
      if (++worksheets > 2) throw new Error('MANUAL_IMPORT_FILE_INVALID');
      const xml = content.toString('utf8');
      if (xml.includes('\u0000') || /<[A-Za-z_][\w.-]*:(?:c|row)\b/u.test(xml))
        throw new Error('MANUAL_IMPORT_FILE_INVALID');
      if (
        (xml.match(/<c(?:\s|\/|>)/gu) ?? []).length >
        (MAX_MANUAL_IMPORT_ROWS + 1) * MANUAL_IMPORT_COLUMNS.length
      )
        throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
      for (const cell of xml.matchAll(/<c\b[^>]*\br\s*=\s*["']([^"']+)["']/gu))
        if (
          !/^[A-K][1-9]\d{0,3}$/u.test(cell[1] ?? '') ||
          Number(cell[1]?.slice(1)) > MAX_MANUAL_IMPORT_ROWS + 1
        )
          throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
      for (const row of xml.matchAll(/<row\b[^>]*\br\s*=\s*["']([^"']+)["']/gu))
        if (!/^[1-9]\d{0,3}$/u.test(row[1] ?? '') || Number(row[1]) > MAX_MANUAL_IMPORT_ROWS + 1)
          throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
      for (const column of xml.matchAll(/<col\b[^>]*\bmax\s*=\s*["']([^"']+)["']/gu))
        if (!/^\d{1,2}$/u.test(column[1] ?? '') || Number(column[1]) > MANUAL_IMPORT_COLUMNS.length)
          throw new Error('MANUAL_IMPORT_FILE_INVALID');
    }
    if (
      name === 'xl/sharedStrings.xml' &&
      (content.toString('utf8').match(/<(?:[A-Za-z_][\w.-]*:)?si(?:\s|\/|>)/gu) ?? []).length >
        12000
    )
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    if (
      name === 'xl/styles.xml' &&
      (content.toString('utf8').match(/<(?:[A-Za-z_][\w.-]*:)?xf(?:\s|\/|>)/gu) ?? []).length > 2000
    )
      throw new Error('MANUAL_IMPORT_FILE_INVALID');
    cursor = next;
  }
};

export const generateManualImportTemplate = async (): Promise<Uint8Array> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Woo Ops';
  const sheet = workbook.addWorksheet(SHEET, {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
  });
  const widths = [22, 28, 20, 30, 20, 24, 44, 24, 12, 18, 40];
  sheet.columns = MANUAL_IMPORT_COLUMNS.map(([key, header], index) => ({
    key,
    header,
    width: widths[index] ?? 20,
    style: {
      numFmt: key === 'quantity' ? '0' : key === 'shipping' ? '0.00' : '@',
      font: { name: 'Arial', size: 11 },
    },
  }));
  const header = sheet.getRow(1);
  header.height = 30;
  header.font = { name: 'Arial', bold: true, color: { argb: 'FF263238' }, size: 11 };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F3F5' } };
  header.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.autoFilter = { from: 'A1', to: 'K1' };
  const help = workbook.addWorksheet('تعليمات', { views: [{ rightToLeft: true }] });
  help.getColumn(1).width = 115;
  const instructions = [
    'قالب استيراد الطلبات اليدوية — Woo Ops',
    'اكتب البيانات في ورقة الطلبات اليدوية، واترك عناوين الأعمدة كما هي. لا تضع معادلات أو صورًا أو روابط.',
    'مرجع الطلب: كود تختاره لكل طلب مثل BATCH-001. كرره لكل منتجات الطلب؛ كل منتج له سطر مستقل.',
    'الاسم والهاتف والمحافظة والعنوان مطلوبة في أول سطر للطلب. يمكن تركها فارغة في سطوره التالية أو تكرار نفس البيانات.',
    'اكتب الهاتف وSKU ومرجع الطلب كنص للحفاظ على الأصفار في البداية. SKU مطلوب ويجب أن يطابق منتجًا متزامنًا؛ الكمية عدد صحيح أكبر من صفر.',
    'السعر والضرائب تُحسب تلقائيًا من البيانات المحلية المتزامنة للمتجر. لا يُعدّل الاستيراد سعرًا أو مخزونًا في WooCommerce.',
    'المحافظة: اسم المحافظة أو رمزها مثل القاهرة أو EGC. مبلغ الشحن اختياري بالجنيه مثل 35.00؛ عند تركه فارغًا تُستخدم تعريفة المتجر للمحافظة.',
    'لا تكرر مرجع طلب تم استيراده سابقًا. رفع نفس البيانات مرة أخرى لا ينشئ طلبات مكررة.',
    'تظهر مراجعة قبل الحفظ. أي خطأ يمنع التأكيد حتى تصلح الملف. الحد الأقصى 200 طلب و1000 سطر منتج و2MB للملف.',
    'الطلبات تظل محلية وتنتظر إثبات الدفع مثل الإنشاء اليدوي المعتاد؛ تأكيد الدفع لا يتم تلقائيًا من الشيت.',
    'مثال في أول سطر: BATCH-001 | أحمد محمد | 01001234567 | البريد اختياري | القاهرة | مدينة نصر | شارع ... | SKU-001 | 2 | مبلغ الشحن اختياري | ملاحظات اختيارية',
    'مثال لسطر منتج ثانٍ لنفس الطلب: نفس المرجع BATCH-001 مع SKU مختلف والكمية، ويمكن ترك بيانات العميل فارغة.',
  ];
  for (const [index, value] of instructions.entries()) {
    const row = help.addRow([value]);
    row.height = index === 0 ? 32 : 54;
    row.font = { name: 'Arial', size: 12, bold: index === 0 };
    row.alignment = { wrapText: true, vertical: 'middle', horizontal: 'right' };
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
};

export const parseManualImportWorkbook = async (
  bytes: Uint8Array,
): Promise<{ rows: ManualImportRow[]; issues: ManualImportIssue[] }> => {
  try {
    validateArchive(bytes);
  } catch {
    throw new Error('MANUAL_IMPORT_FILE_INVALID');
  }
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  } catch {
    throw new Error('MANUAL_IMPORT_FILE_INVALID');
  }
  const sheet = workbook.getWorksheet(SHEET);
  if (
    !sheet ||
    sheet.rowCount > MAX_MANUAL_IMPORT_ROWS + 1 ||
    sheet.columnCount > MANUAL_IMPORT_COLUMNS.length
  )
    throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
  for (const [index, [, label]] of MANUAL_IMPORT_COLUMNS.entries())
    if (sheet.getCell(1, index + 1).value !== label)
      throw new Error('MANUAL_IMPORT_HEADERS_INVALID');
  const rows: ManualImportRow[] = [];
  const issues: ManualImportIssue[] = [];
  sheet.eachRow((row, index) => {
    if (
      index === 1 ||
      !MANUAL_IMPORT_COLUMNS.some((_, column) => {
        const value = row.getCell(column + 1).value;
        return value !== null && value !== undefined && value !== '';
      })
    )
      return;
    const result = { row: index } as ManualImportRow;
    for (const [column, [key]] of MANUAL_IMPORT_COLUMNS.entries()) {
      const value = row.getCell(column + 1).value;
      if (
        (value !== null &&
          value !== undefined &&
          typeof value !== 'string' &&
          typeof value !== 'number') ||
        (key === 'phone' && typeof value === 'number')
      )
        issues.push({ row: index, field: key, code: 'MANUAL_IMPORT_CELL_INVALID' });
      const text =
        typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
      if (text.length > (key === 'address' || key === 'notes' ? 1000 : 320))
        issues.push({ row: index, field: key, code: 'MANUAL_IMPORT_CELL_INVALID' });
      result[key] = text;
    }
    rows.push(result);
  });
  if (!rows.length) throw new Error('MANUAL_IMPORT_EMPTY');
  return { rows, issues: issues.slice(0, 100) };
};
