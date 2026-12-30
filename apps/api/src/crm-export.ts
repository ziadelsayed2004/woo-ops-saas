import { createHash } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import type ExcelJS from 'exceljs';
import type { DurableJob, JobExecutionContext } from '@woo-ops/application';
import { sanitizeSpreadsheetValue } from '@woo-ops/exports';
import { CrmExports, type SqliteStore } from '@woo-ops/persistence';
import {
  privateExportPath,
  privateExportRelativePath,
  readPrivateExport,
  writePrivateExport,
} from './export-files.js';

type Row = ReturnType<CrmExports['page']>[number];
type Snapshot = ReturnType<CrmExports['snapshot']>;
type Cell = string | number;
type Column = [ar: string, en: string, width: number, format?: string];
const columns: Column[] = [
  ['الاسم بالكامل', 'Full name', 30, '@'],
  ['الهاتف الدولي', 'International phone', 22, '@'],
  ['البريد الإلكتروني', 'Email', 32, '@'],
  ['المحافظة', 'Governorate', 20],
  ['الموظف', 'Assigned to', 28],
  ['المتابعة القادمة UTC', 'Next follow-up UTC', 29],
  ['الشرائح', 'Segments', 27],
  ['الوسوم', 'Tags', 30],
  ['الطلبات', 'Orders', 14],
  ['المشتريات', 'Purchases', 14],
  ['إجمالي المشتريات', 'Total spend', 23, '#,##0.00'],
  ['متوسط المشتريات', 'Average purchase', 23, '#,##0.00'],
  ['العملة', 'Currency', 12],
  ['آخر شراء UTC', 'Last purchase UTC', 29],
  ['أيام من آخر شراء', 'Days since purchase', 20],
  ['النقاط', 'Points', 13],
  ['الصف', 'Grade', 20],
  ['الشعبة', 'Track', 20],
  ['المواد', 'Subjects', 24],
  ['المدرسون', 'Teachers', 30],
  ['ولي الأمر', 'Guardian', 25, '@'],
  ['الكتب', 'Books', 55],
  ['نص الرسالة', 'Message', 55, '@'],
];

const safeText = (text: string) => {
  const value = sanitizeSpreadsheetValue(text);
  return /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(value) ? "'" + value : value;
};
const csvCell = (text: string) => '"' + safeText(text).replaceAll('"', '""') + '"';

// Keep large monetary values beyond Excel's 15 significant digits exact.
const amount = (minor: string): Cell => {
  if (minor.replace(/^-/, '').length <= 15) return Number(minor) / 100;
  return minor.slice(0, -2) + '.' + minor.slice(-2);
};

function cells(row: Row): Cell[] {
  const c = row.customer;
  if (!c) throw new Error('CRM_EXPORT_SNAPSHOT_INVALID');
  const p = c.profile;
  return [
    c.name,
    row.phone,
    c.email,
    c.governorate,
    row.assignee ?? '',
    p.nextAt ?? '',
    c.segments.join(', '),
    p.tags.join(', '),
    c.orderCount,
    c.purchaseCount,
    amount(c.spentMinor),
    amount(c.averageMinor),
    c.currency,
    c.lastPurchase ?? '',
    c.daysSince ?? '',
    c.points,
    p.grade,
    p.track,
    p.subjects,
    p.teachers,
    p.guardian,
    c.books.join(' | '),
    row.message,
  ].map((value) => (typeof value === 'number' ? value : safeText(value)));
}

function addSheet(wb: ExcelJS.stream.xlsx.WorkbookWriter, ar: boolean, n: number) {
  const sheet = wb.addWorksheet(
    (ar ? 'عملاء المتابعة' : 'Customer follow-up') + (n === 1 ? '' : ' ' + n),
    {
      views: [{ state: 'frozen', ySplit: 1, rightToLeft: ar }],
    },
  );
  sheet.columns = columns.map(([arabic, english, width, numFmt]) => ({
    header: ar ? arabic : english,
    width,
    style: { numFmt: numFmt ?? 'General', alignment: { vertical: 'middle' } },
  }));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  const header = sheet.getRow(1);
  header.height = 30;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF215DCA' } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
  });
  header.commit();
  return sheet;
}

async function check(execution: JobExecutionContext) {
  if (execution.signal.aborted || (await execution.isCancellationRequested()))
    throw new Error('JOB_CANCELLED');
}

// Flush each row into the XLSX ZIP stream instead of keeping a workbook-sized cell graph.
async function generate(
  repo: CrmExports,
  job: DurableJob,
  record: Snapshot,
  execution: JobExecutionContext,
) {
  const parts: Buffer[] = [];
  let size = 0;
  function append(bytes: Buffer) {
    size += bytes.length;
    if (size <= 100 * 1024 * 1024) parts.push(bytes);
  }
  const output = new PassThrough();
  output.on('data', append);
  const wb =
    record.format === 'xlsx'
      ? new (await import('exceljs')).default.stream.xlsx.WorkbookWriter({
          stream: output,
          useStyles: true,
          useSharedStrings: false,
        })
      : null;
  const ar = record.locale === 'ar';
  let sheetNumber = 1;
  let sheet = wb ? addSheet(wb, ar, sheetNumber) : null;
  if (!wb) append(Buffer.from('\uFEFFphone,name,message\r\n'));
  let offset = 0;
  try {
    while (offset < record.row_count) {
      await check(execution);
      const rows = repo.page(job, record.id, offset);
      if (!rows.length) throw new Error('CRM_EXPORT_SNAPSHOT_INVALID');
      for (const row of rows) {
        if (wb && sheet) {
          if (offset && offset % 1_048_575 === 0) {
            sheet.commit();
            sheet = addSheet(wb, ar, ++sheetNumber);
          }
          sheet.addRow(cells(row)).commit();
        } else {
          append(Buffer.from([row.phone, row.name, row.message].map(csvCell).join(',') + '\r\n'));
        }
        offset++;
      }
      await execution.reportProgress(Math.floor((offset / record.row_count) * 90));
      await setImmediate();
    }
  } finally {
    await wb?.commit();
  }
  // Same private-storage byte ceiling as all exports. Never return a partial sheet.
  if (size > 100 * 1024 * 1024) throw new Error('EXPORT_FILE_SIZE_INVALID');
  return Buffer.concat(parts, size);
}

export const createCrmExportEffect =
  (store: SqliteStore, storageRoot: string) =>
  async (job: DurableJob, execution: JobExecutionContext, id: string) => {
    const repo = new CrmExports(store);
    await check(execution);
    const record = repo.snapshot(job, id);
    if (record.completed_at) return;
    const path = privateExportRelativePath(job.accountId, id, record.format);
    if (
      record.file_path === path &&
      record.checksum &&
      existsSync(privateExportPath(storageRoot, path))
    ) {
      // A crash after file creation must not replace an already verified workbook.
      try {
        readPrivateExport(storageRoot, path, record.checksum);
        repo.complete(job, id, record.checksum);
        await execution.reportProgress(100);
        return;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
    const bytes = await generate(repo, job, record, execution);
    await check(execution);
    repo.stage(job, id, path, createHash('sha256').update(bytes).digest('hex'));
    const file = writePrivateExport(storageRoot, job.accountId, id, record.format, bytes);
    repo.complete(job, id, file.checksum);
    await execution.reportProgress(100);
  };

export function deleteCrmExportFile(
  storageRoot: string,
  record: { filePath: string | null; checksum: string | null },
) {
  if (!record.filePath || !record.checksum) return;
  try {
    readPrivateExport(storageRoot, record.filePath, record.checksum);
    unlinkSync(privateExportPath(storageRoot, record.filePath));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}
