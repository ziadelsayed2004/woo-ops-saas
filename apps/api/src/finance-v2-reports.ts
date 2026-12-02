import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { DurableJob, JobExecutionContext } from '@woo-ops/application';
import { financeV2ReportSchema, type FinanceV2ReportRequest } from '@woo-ops/contracts';
import type { ExportColumnType, ExportRequest } from '@woo-ops/exports';
import {
  FinanceV2LedgerRepository,
  FinanceV2SalesRepository,
  type AccountContext,
  type SqliteStore,
} from '@woo-ops/persistence';
import { renderCustomerRecoveryXlsx } from './customer-recovery-render.js';
import {
  privateExportPath,
  privateExportRelativePath,
  readPrivateExport,
  writePrivateExport,
} from './export-files.js';

type Resource = FinanceV2ReportRequest['resource'];
type ReportRow = Record<string, unknown>;

const REPORT_LIMIT = 10_000;
const SNAPSHOT_BYTE_LIMIT = 16 * 1024 * 1024;

const fields = {
  entries: [
    ['date', 'التاريخ', 'Date', 'date'],
    ['kind', 'نوع الحركة', 'Movement', 'text'],
    ['status', 'الحالة', 'Status', 'text'],
    ['ledger', 'الحساب', 'Account', 'text'],
    ['targetLedger', 'الحساب المستلم', 'Destination account', 'text'],
    ['categoryName', 'التصنيف', 'Category', 'text'],
    ['currency', 'العملة', 'Currency', 'text'],
    ['amount', 'المبلغ', 'Amount', 'number'],
    ['accountMovement', 'أثر الحركة على الحساب', 'Account movement', 'number'],
    ['destinationMovement', 'أثر الحركة على الحساب المستلم', 'Destination movement', 'number'],
    ['source', 'مصدر الطلب', 'Order source', 'text'],
    ['orderNumber', 'رقم الطلب', 'Order number', 'text'],
    ['paymentMethod', 'طريقة الدفع', 'Payment method', 'text'],
    ['reference', 'المرجع', 'Reference', 'text'],
    ['notes', 'الملاحظات', 'Notes', 'text'],
    ['period', 'الفترة', 'Period', 'text'],
    ['id', 'معرّف الحركة', 'Movement ID', 'text'],
  ],
  sales: [
    ['date', 'التاريخ', 'Date', 'date'],
    ['orderNumber', 'رقم الطلب', 'Order number', 'text'],
    ['source', 'المصدر', 'Source', 'text'],
    ['status', 'حالة الطلب', 'Order status', 'text'],
    ['ledger', 'الحساب', 'Account', 'text'],
    ['paymentMethod', 'طريقة الدفع', 'Payment method', 'text'],
    ['paymentRoute', 'مسار التحصيل', 'Payment route', 'text'],
    ['currency', 'العملة', 'Currency', 'text'],
    ['gross', 'إجمالي البيع', 'Gross sale', 'number'],
    ['booked', 'المبلغ المقيّد عند التسجيل', 'Amount booked at recognition', 'number'],
    ['refund', 'المرتجعات', 'Refunds', 'number'],
    ['net', 'صافي البيع', 'Net sale', 'number'],
    ['refundOutstanding', 'المتبقي لردّه', 'Outstanding refund', 'number'],
    ['pending', 'المتبقي لدى Paymob', 'Pending at Paymob', 'number'],
    ['opening', 'من الرصيد الافتتاحي', 'Opening balance', 'text'],
    ['review', 'بنود للمراجعة', 'Review flags', 'text'],
  ],
  refunds: [
    ['date', 'التاريخ', 'Date', 'date'],
    ['orderNumber', 'رقم الطلب', 'Order number', 'text'],
    ['source', 'المصدر', 'Source', 'text'],
    ['currency', 'العملة', 'Currency', 'text'],
    ['amount', 'مبلغ المرتجع', 'Refund amount', 'number'],
    ['paid', 'المبلغ المردود', 'Refund paid', 'number'],
    ['outstanding', 'المتبقي لردّه', 'Outstanding refund', 'number'],
    ['reason', 'السبب', 'Reason', 'text'],
    ['baseline', 'ضمن الرصيد الافتتاحي', 'Included in opening balance', 'text'],
    ['id', 'معرّف المرتجع', 'Refund ID', 'text'],
  ],
} as const satisfies Record<
  Resource,
  ReadonlyArray<readonly [string, string, string, ExportColumnType]>
>;

const workbookNames: Record<Resource, readonly [string, string]> = {
  entries: ['الحركات المالية', 'Financial movements'],
  sales: ['مبيعات الطلبات', 'Order sales'],
  refunds: ['مرتجعات الطلبات', 'Order refunds'],
};

const localized = {
  yes: ['نعم', 'Yes'],
  no: ['لا', 'No'],
  woo: ['WooCommerce', 'WooCommerce'],
  manual: ['يدوي', 'Manual'],
  company: ['حساب الشركة', 'Company account'],
  'paymob-pending': ['قيد التحصيل لدى Paymob', 'Paymob pending'],
  'paymob-bank': ['البنك', 'Bank'],
  posted: ['مرحّل', 'Posted'],
  draft: ['مسودة', 'Draft'],
  reversed: ['معكوس', 'Reversed'],
  discarded: ['ملغى', 'Discarded'],
  income: ['إيراد', 'Income'],
  expense: ['مصروف', 'Expense'],
  'owner-contribution': ['إيداع المالك', 'Owner contribution'],
  'owner-withdrawal': ['سحب المالك', 'Owner withdrawal'],
  adjustment: ['تعديل رصيد', 'Balance adjustment'],
  transfer: ['تحويل', 'Transfer'],
  settlement: ['تسوية', 'Settlement'],
  'refund-payout': ['رد مبلغ', 'Refund payout'],
  'paymob-reclassification': ['إعادة تصنيف Paymob', 'Paymob reclassification'],
  payroll: ['مرتب', 'Payroll'],
  opening: ['رصيد افتتاحي', 'Opening balance'],
  sale: ['بيع', 'Sale'],
  refund: ['مرتجع', 'Refund'],
  processing: ['قيد التجهيز', 'Processing'],
  completed: ['مكتمل', 'Completed'],
  cancelled: ['ملغى', 'Cancelled'],
  failed: ['فشل', 'Failed'],
  refunded: ['مسترد', 'Refunded'],
  confirmed: ['مؤكد', 'Confirmed'],
  'awaiting-payment-proof': ['بانتظار إثبات الدفع', 'Awaiting payment proof'],
  'order-deleted': ['حذف الطلب من المصدر', 'Order deleted at source'],
  'currency-changed': ['تغيّرت العملة', 'Currency changed'],
  'total-changed': ['تغيّر الإجمالي', 'Total changed'],
  'payment-method-changed': ['تغيّرت طريقة الدفع', 'Payment method changed'],
  'order-cancelled': ['أُلغي الطلب أو فشل', 'Order cancelled or failed'],
  'order-status-changed': ['تغيّرت حالة الطلب', 'Order status changed'],
  'refund-changed': ['تغيّرت بيانات المرتجع', 'Refund changed'],
  'refund-exceeds-sale': ['المبلغ المرتجع يتجاوز البيع', 'Refund exceeds sale'],
  'refund-detail-missing': ['تفاصيل المرتجع ناقصة', 'Refund details missing'],
} as const;

const text = (row: ReportRow, name: string): string => String(row[name] ?? '');
const today = (): string => new Date().toISOString();
// The application stores order and ledger money in cents/piasters.
const money = (minor?: string): number | '' => (minor === undefined ? '' : Number(minor) / 100);

export class FinanceV2Reports {
  private readonly db: SqliteStore['db'];
  private readonly ledger: FinanceV2LedgerRepository;
  private readonly sales: FinanceV2SalesRepository;

  constructor(
    private readonly store: SqliteStore,
    private readonly storageRoot: string,
  ) {
    this.db = store.db;
    this.ledger = new FinanceV2LedgerRepository(this.db);
    this.sales = new FinanceV2SalesRepository(this.db);
  }

  private owner(context: AccountContext): string {
    if (
      !context.actorId ||
      !this.db
        .prepare(
          "SELECT 1 FROM account_memberships WHERE account_id=? AND user_id=? AND role='owner' AND status='active'",
        )
        .get(context.accountId, context.actorId)
    )
      throw new Error('FINANCE_PERMISSION_DENIED');
    return context.actorId;
  }

  private audit(context: AccountContext, action: string, id: string): void {
    this.db
      .prepare(
        `INSERT INTO audit_events
      (id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at)
      VALUES(?,?,?,?,'finance-report',?,'{}',?,?)`,
      )
      .run(
        randomUUID(),
        context.accountId,
        context.actorId,
        action,
        id,
        context.correlationId,
        today(),
      );
  }

  private record(accountId: string, id: string) {
    const row = this.db
      .prepare(
        `SELECT r.*,
       j.status AS job_status,j.progress AS job_progress,j.last_error AS job_error,
       j.attempts AS job_attempt
       FROM finance_v2_reports r JOIN jobs j ON j.id=r.job_id AND j.account_id=r.account_id
       WHERE r.account_id=? AND r.id=?`,
      )
      .get(accountId, id);
    if (!row) throw new Error('FINANCE_REPORT_NOT_FOUND');
    return row;
  }

  private output(row: ReportRow) {
    const status = row.completed_at
      ? ('completed' as const)
      : row.job_status === 'running'
        ? ('running' as const)
        : row.job_status === 'queued'
          ? ('queued' as const)
          : ('failed' as const);
    const jobError =
      row.job_error === 'FINANCE_REPORT_TOO_LARGE' ? row.job_error : 'FINANCE_REPORT_FAILED';
    return {
      id: text(row, 'id'),
      status,
      progress: status === 'completed' ? 100 : Math.min(99, Number(row.job_progress ?? 0)),
      rowCount: Number(row.row_count ?? 0),
      createdAt: text(row, 'created_at'),
      ...(status === 'completed' ? { filename: text(row, 'filename') } : {}),
      ...(status === 'failed' ? { error: jobError } : {}),
    };
  }

  create(context: AccountContext, input: FinanceV2ReportRequest) {
    const actorId = this.owner(context);
    const request = financeV2ReportSchema.parse(input);
    const requestJson = JSON.stringify(request);
    const accountId = context.accountId;
    return this.db.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT id,request_json FROM finance_v2_reports WHERE account_id=? AND request_id=?',
        )
        .get(accountId, request.requestId);
      if (existing) {
        if (existing.request_json !== requestJson) throw new Error('FINANCE_CONFLICT');
        return this.output(this.record(accountId, text(existing, 'id')));
      }
      if (this.sales.setup(context).state !== 'active') throw new Error('FINANCE_V2_NOT_ACTIVE');
      const id = randomUUID();
      const job = this.store.enqueueJob(context, {
        id: randomUUID(),
        type: 'finance.report',
        idempotencyKey: 'finance.report:' + id,
        payload: { reportId: id },
        maxAttempts: 3,
      });
      this.db
        .prepare(
          `INSERT INTO finance_v2_reports
        (account_id,id,request_id,job_id,actor_id,request_json,created_at) VALUES(?,?,?,?,?,?,?)`,
        )
        .run(accountId, id, request.requestId, job.id, actorId, requestJson, today());
      this.audit(context, 'finance.v2.report.requested', id);
      return this.output(this.record(accountId, id));
    })();
  }

  status(context: AccountContext, id: string) {
    this.owner(context);
    return this.output(this.record(context.accountId, id));
  }

  download(context: AccountContext, id: string) {
    this.owner(context);
    const row = this.record(context.accountId, id);
    if (!row.completed_at || !row.file_path || !row.checksum || !row.filename)
      throw new Error('FINANCE_REPORT_NOT_READY');
    let bytes: Buffer;
    try {
      bytes = readPrivateExport(this.storageRoot, text(row, 'file_path'), text(row, 'checksum'));
    } catch {
      throw new Error('FINANCE_REPORT_FILE_UNAVAILABLE');
    }
    this.audit(context, 'finance.v2.report.downloaded', id);
    return { bytes, filename: text(row, 'filename') };
  }

  private capture(
    context: AccountContext,
    row: ReportRow,
    request: FinanceV2ReportRequest,
  ): ExportRequest {
    const accountId = context.accountId;
    const locale = request.locale === 'ar' ? 0 : 1;
    const label = (key?: string) =>
      key ? (localized[key as keyof typeof localized]?.[locale] ?? key) : '';
    const yesNo = (value: boolean) => label(value ? 'yes' : 'no');
    const names = new Map(
      this.ledger.listAccounts(accountId).map((account) => [account.id, account.name]),
    );
    const ledgerName = (id?: string) => (id ? (names.get(id) ?? id) : '');
    const orderNumber = this.db
      .prepare(`SELECT order_number FROM finance_v2_sales WHERE account_id=? AND order_id=?
      UNION ALL SELECT order_number FROM orders WHERE account_id=? AND id=? LIMIT 1`);
    const orders: ExportRequest['orders'][number][] = [];
    let cursor: string | undefined;
    do {
      if (request.resource === 'entries') {
        const page = this.ledger.listEntries(accountId, { ...request.filter, cursor, limit: 100 });
        for (const entry of page.rows) {
          const number = entry.orderId
            ? (orderNumber.get(accountId, entry.orderId, accountId, entry.orderId)?.order_number ??
              entry.orderId)
            : '';
          orders.push({
            report: {
              ...entry,
              kind: label(entry.kind),
              status: label(entry.status),
              source: label(entry.source),
              ledger: ledgerName(entry.ledgerId),
              targetLedger: ledgerName(entry.targetLedgerId),
              orderNumber: number,
              amount: money(entry.amountMinor),
              accountMovement: money(
                entry.legs.find((leg) => leg.ledgerId === entry.ledgerId)?.amountMinor,
              ),
              destinationMovement: money(
                entry.legs.find((leg) => leg.ledgerId === entry.targetLedgerId)?.amountMinor,
              ),
            },
          });
        }
        cursor = page.nextCursor ?? undefined;
      } else if (request.resource === 'sales') {
        const page = this.sales.orders(context, { ...request.filter, cursor, limit: 100 });
        for (const sale of page.items) {
          orders.push({
            report: {
              ...sale,
              source: label(sale.source),
              status: label(sale.status),
              ledger: ledgerName(sale.ledgerId),
              paymentRoute: label(sale.paymentRoute),
              gross: money(sale.grossMinor),
              booked: money(sale.bookedMinor),
              refund: money(sale.refundMinor),
              net: money((BigInt(sale.grossMinor) - BigInt(sale.refundMinor)).toString()),
              refundOutstanding: money(sale.refundOutstandingMinor),
              pending: money(sale.pendingMinor),
              opening: yesNo(sale.opening),
              review: sale.reviewReasons.map(label).join(' · '),
            },
          });
        }
        cursor = page.nextCursor ?? undefined;
      } else {
        const page = this.sales.refunds(context, { ...request.filter, cursor, limit: 100 });
        for (const refund of page.items) {
          orders.push({
            report: {
              ...refund,
              source: label(refund.source),
              amount: money(refund.amountMinor),
              paid: money(refund.paidMinor),
              outstanding: money(refund.outstandingMinor),
              baseline: yesNo(refund.baseline),
            },
          });
        }
        cursor = page.nextCursor ?? undefined;
      }
      if (orders.length >= REPORT_LIMIT && cursor) throw new Error('FINANCE_REPORT_TOO_LARGE');
    } while (cursor);
    return {
      profile: {
        name: workbookNames[request.resource][locale],
        version: 1,
        format: 'xlsx',
        rowMode: 'order',
        columns: fields[request.resource].map(([key, ar, en, type]) => ({
          key: 'report.' + key,
          label: locale === 0 ? ar : en,
          type,
        })),
        filenameTemplate: `finance-${request.resource}-${text(row, 'created_at').slice(0, 10)}.xlsx`,
      },
      orders,
      maxRows: REPORT_LIMIT,
    };
  }

  private currentAttempt(accountId: string, id: string, job: DurableJob): ReportRow {
    const row = this.record(accountId, id);
    if (row.job_id !== job.id) throw new Error('FINANCE_REPORT_JOB_MISMATCH');
    if (!row.completed_at && (row.job_status !== 'running' || row.job_attempt !== job.attempts))
      throw new Error('JOB_CANCELLED');
    return row;
  }

  private readyArtifact(row: ReportRow): boolean {
    if (!row.file_path || !row.checksum || !row.filename) return false;
    const relativePath = text(row, 'file_path');
    if (!existsSync(privateExportPath(this.storageRoot, relativePath))) return false;
    try {
      readPrivateExport(this.storageRoot, relativePath, text(row, 'checksum'));
      return true;
    } catch (error) {
      // A process may have stopped while writing the staged file.
      if (!(error instanceof Error) || error.message !== 'EXPORT_FILE_CHECKSUM_MISMATCH')
        throw error;
      return false;
    }
  }

  private complete(context: AccountContext, id: string, job: DurableJob): void {
    this.db.transaction(() => {
      if (this.currentAttempt(context.accountId, id, job).completed_at) return;
      this.db
        .prepare(
          `UPDATE finance_v2_reports SET completed_at=?,snapshot_json=NULL
        WHERE account_id=? AND id=?`,
        )
        .run(today(), context.accountId, id);
      this.audit(context, 'finance.v2.report.completed', id);
    })();
  }

  async run(job: DurableJob, execution: JobExecutionContext): Promise<void> {
    const payload = job.payload;
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('reportId' in payload) ||
      typeof payload.reportId !== 'string' ||
      !/^[0-9a-f-]{36}$/u.test(payload.reportId) ||
      execution.accountId !== job.accountId
    )
      throw new Error('FINANCE_REPORT_JOB_INVALID');
    const { reportId: id } = payload;
    const accountId = job.accountId;
    const row = this.currentAttempt(accountId, id, job);
    if (row.completed_at) return;
    const context = {
      accountId,
      actorId: text(row, 'actor_id'),
      correlationId: execution.correlationId,
    };
    this.owner(context);
    const ensureRunning = async () => {
      if (execution.signal.aborted || (await execution.isCancellationRequested()))
        throw new Error('JOB_CANCELLED');
    };
    await ensureRunning();
    if (this.readyArtifact(row)) {
      this.complete(context, id, job);
      await execution.reportProgress(100);
      return;
    }
    const snapshot = this.db.transaction(() => {
      const current = this.currentAttempt(accountId, id, job);
      if (current.snapshot_json) return JSON.parse(text(current, 'snapshot_json')) as ExportRequest;
      const request = financeV2ReportSchema.parse(JSON.parse(text(current, 'request_json')));
      const captured = this.capture(context, current, request);
      const serialized = JSON.stringify(captured);
      if (Buffer.byteLength(serialized, 'utf8') > SNAPSHOT_BYTE_LIMIT)
        throw new Error('FINANCE_REPORT_TOO_LARGE');
      this.db
        .prepare(
          `UPDATE finance_v2_reports SET snapshot_json=?,row_count=?
        WHERE account_id=? AND id=?`,
        )
        .run(serialized, captured.orders.length, accountId, id);
      return captured;
    })();
    await execution.reportProgress(40);
    await ensureRunning();
    const { bytes, filename } = await renderCustomerRecoveryXlsx(snapshot, execution);
    await ensureRunning();
    // Give each write a distinct private path so a partial write cannot strand retries.
    const artifactId = id + '-' + randomUUID();
    const relativePath = privateExportRelativePath(accountId, artifactId, 'xlsx');
    const checksum = createHash('sha256').update(bytes).digest('hex');
    this.db.transaction(() => {
      if (this.currentAttempt(accountId, id, job).completed_at) return;
      this.db
        .prepare(
          `UPDATE finance_v2_reports SET filename=?,file_path=?,checksum=?
        WHERE account_id=? AND id=?`,
        )
        .run(filename, relativePath, checksum, accountId, id);
    })();
    writePrivateExport(this.storageRoot, accountId, artifactId, 'xlsx', bytes);
    this.complete(context, id, job);
    await execution.reportProgress(100);
  }
}
