import './PlusPaymob.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
} from '@mui/material';
import type { AppLocale } from './i18n';

type Props = {
  locale: AppLocale;
  csrfToken: () => string;
  preview: boolean;
  onLocked: () => void;
  onPlans: () => void;
  onOpenOrder?: (id: string) => void | Promise<void>;
};
type Health = {
  installed: boolean;
  active: boolean;
  enabled: boolean;
  mode: 'live' | 'test' | 'unknown';
  inquiryAvailable: boolean;
  callbackAvailable: boolean;
  gateways: { id: string; enabled: boolean; title: string }[];
  lastCallbackAt: string | null;
  lastPaidAt: string | null;
  lastVerifiedPaidAt: string | null;
  lastVerifiedAt: string | null;
  checkedAt: string;
};
type Latest = Pick<Health, 'lastVerifiedAt' | 'lastVerifiedPaidAt'>;
const states = ['paid', 'failed', 'pending', 'refunded', 'voided', 'unknown'] as const;
const matches = [
  'issues',
  'matched',
  'unverified',
  'unlinked',
  'amount',
  'status',
  'currency',
  'refund',
  'duplicate',
] as const;
type Row = {
  key: string;
  orderId: string | null;
  orderNumber: string | null;
  orderAmount: string | null;
  orderCurrency: string | null;
  orderRefund: string | null;
  orderStatus: string | null;
  transactionId: string | null;
  method: string;
  currency: string;
  amountMinor: string;
  mode: 'live' | 'test' | null;
  settlement: 'settled' | 'unsettled' | null;
  settlementMinor: string | null;
  receivedMinor: string | null;
  refundMinor: string | null;
  status: (typeof states)[number];
  match: (typeof matches)[number];
  createdAt: string;
  source: 'woo' | 'callback' | 'inquiry';
  verifiedAt: string | null;
};
type Page = {
  items: Row[];
  cursor: string | null;
  totals: {
    currency: string;
    total: number;
    successful: number;
    failed: number;
    pending: number;
    refunded: number;
    wooOnly: number;
    paid: string;
    refunds: string;
    issues: number;
    unknownRefunds: number;
    confirmedCount: number;
    received: string | null;
    unknownLiveRefunds: number;
    unknownModeCount: number;
    testCount: number;
    settledCount: number;
    settled: string | null;
    unknownSettlements: number;
  }[];
};
const base = '/api/v1/woo-plus/paymob';
const example: Page = {
  items: [
    {
      key: 'sample',
      orderNumber: '1001',
      orderId: null,
      orderAmount: '18000',
      orderCurrency: 'EGP',
      orderRefund: '0',
      orderStatus: 'completed',
      transactionId: '111111',
      method: 'Paymob',
      currency: 'EGP',
      amountMinor: '18000',
      mode: 'live',
      settlement: 'unsettled',
      settlementMinor: null,
      receivedMinor: '18000',
      refundMinor: '0',
      status: 'paid',
      match: 'matched',
      createdAt: '2026-01-01T10:00:00Z',
      source: 'inquiry',
      verifiedAt: '2026-01-01T10:01:00Z',
    },
  ],
  cursor: null,
  totals: [
    {
      currency: 'EGP',
      total: 1,
      successful: 1,
      failed: 0,
      pending: 0,
      refunded: 0,
      wooOnly: 0,
      paid: '18000',
      refunds: '0',
      issues: 0,
      unknownRefunds: 0,
      confirmedCount: 1,
      received: '18000',
      unknownLiveRefunds: 0,
      unknownModeCount: 0,
      testCount: 0,
      settledCount: 0,
      settled: null,
      unknownSettlements: 0,
    },
  ],
};
const amounts = new Intl.NumberFormat('en-US');
const money = (value: string | null, iso: string | null) => {
  if (!value || !iso) return '—';
  const digits = value.padStart(3, '0');
  return amounts.format(BigInt(digits.slice(0, -2))) + '.' + digits.slice(-2) + ' ' + iso;
};
const pct = (count: number, total: number) =>
  amounts.format(count) + ' (' + ((100 * count) / total).toFixed(1) + '%)';

export function PlusPaymob({ locale, preview, csrfToken, onLocked, onPlans, onOpenOrder }: Props) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const labels = {
    paid: t('مدفوعة', 'Paid'),
    failed: t('فاشلة', 'Failed'),
    pending: t('معلقة', 'Pending'),
    refunded: t('مستردة جزئياً أو كلياً', 'Partially or fully refunded'),
    voided: t('ملغاة', 'Voided'),
    unknown: t('غير معروف', 'Unknown'),
    issues: t('كل الفروقات', 'All discrepancies'),
    matched: t('مطابقة', 'Matched'),
    unverified: t('غير مؤكدة', 'Unverified'),
    unlinked: t('بدون طلب مطابق', 'No matching order'),
    amount: t('اختلاف المبلغ', 'Amount mismatch'),
    status: t('اختلاف الحالة', 'Status mismatch'),
    currency: t('اختلاف العملة', 'Currency mismatch'),
    refund: t('اختلاف الاسترداد', 'Refund mismatch'),
    duplicate: t('مرجع مكرر', 'Duplicate reference'),
    woo: t('الطلب فقط', 'Order only'),
    callback: t('إشعار موثّق', 'Verified callback'),
    inquiry: t('استعلام مباشر', 'Direct inquiry'),
    live: t('فعلي', 'Live'),
    test: t('تجريبي', 'Test'),
    settled: t('تمت التسوية', 'Settled'),
    unsettled: t('لم تتم التسوية', 'Unsettled'),
  };
  const [health, setHealth] = useState<Health | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [problem, setProblem] = useState<'gateway' | 'request' | 'limit' | 'order' | null>(null);
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<Row | null>(null);
  const [query, setQuery] = useState('');
  const [stack, setStack] = useState<string[]>([]);
  const [transaction, setTransaction] = useState('');
  const ctrl = useRef<AbortController | null>(null);
  const date = (value: string | null) =>
    value
      ? new Date(value).toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
          timeZone: 'UTC',
          dateStyle: 'short',
          timeStyle: 'short',
        })
      : '—';
  const gateway = preview ? null : health;
  const data = preview ? example : page;
  const filtered = (params: string, cursor?: string) =>
    params + (cursor ? '&cursor=' + cursor : '');
  const run = async (
    action: (
      request: (path: string, body?: unknown) => Promise<Response>,
      signal: AbortSignal,
    ) => Promise<void>,
  ) => {
    if (preview) {
      onPlans();
      return;
    }
    ctrl.current?.abort();
    const controller = new AbortController();
    ctrl.current = controller;
    setPending(true);
    setProblem(null);
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(base + path, {
        credentials: 'same-origin',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(16000)]),
        ...(body !== undefined
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
              body: JSON.stringify(body),
            }
          : {}),
      });
      if (response.status === 401 || response.status === 403) {
        controller.abort();
        setPending(false);
        setSelected(null);
        setPage(null);
        setHealth(null);
        onLocked();
        throw new Error('locked');
      }
      if (!response.ok) throw new Error(response.status === 422 ? 'limit' : 'unavailable');
      return response;
    };
    try {
      await action(request, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted)
        setProblem(err instanceof Error && err.message === 'limit' ? 'limit' : 'request');
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  };
  const load = (search: string, history: string[], check = false) =>
    run(async (request, signal) => {
      const read = async () => {
        const result: Page = await (
          await request('/transactions?' + filtered(search, history.at(-1)))
        ).json();
        setPage(result);
        setQuery(search);
        setStack(history);
      };
      const initialRead = read();
      const refresh = async () => {
        try {
          const info: Health = await (await request('/status')).json();
          setHealth(info);
          setMore(false);
          if (info.callbackAvailable) {
            const events: { count: number; more: boolean; latest?: Latest } = await (
              await request('/sync', {})
            ).json();
            setMore(events.more);
            if (events.count) {
              await initialRead;
              if (events.latest) setHealth({ ...info, ...events.latest });
              await read();
            }
          }
        } catch {
          if (!signal.aborted) setProblem('gateway');
        }
      };
      const [result] = await Promise.allSettled([initialRead, check ? refresh() : undefined]);
      if (result.status === 'rejected') throw result.reason;
    });
  useEffect(() => {
    if (!preview) void load('', [], true);
    return () => ctrl.current?.abort();
  }, [preview]);
  const inquire = (id: string) =>
    run(async (request) => {
      const { latest }: { latest?: Latest } = await (
        await request('/inquire', { transactionId: id })
      ).json();
      if (latest) setHealth((previous) => previous && { ...previous, ...latest });
      const updated: Page = await (
        await request('/transactions?' + filtered(query, stack.at(-1)))
      ).json();
      setPage(updated);
      // A status change can move a result outside the active page or filters.
      let row = updated.items.find(
        (r) => r.transactionId === id && (!selected || r.key === selected.key),
      );
      if (!row) {
        const result: Page = await (await request('/transactions?transactionId=' + id)).json();
        row = result.items.find((r) => r.key === selected?.key) ?? result.items[0];
      }
      setSelected(row ?? null);
    });
  const download = () =>
    run(async (request) => {
      const blob = await (await request('/export?' + query)).blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'paymob.xlsx';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const params = new URLSearchParams();
    new FormData(e.currentTarget).forEach((value, key) => {
      if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
    });
    void load(params.toString(), []);
  };
  const enabled = (isEnabled: boolean) =>
    isEnabled ? t('مفعّل', 'Enabled') : t('غير مفعّل', 'Disabled');
  const paymobId = t('رقم معاملة Paymob', 'Paymob transaction ID');
  const mode = t('وضع المعاملة', 'Transaction mode');
  const receipt = t('صافي الدفع المؤكد من Paymob', 'Confirmed Paymob payments after refunds');
  const settlement = t('حالة التسوية لدى Paymob', 'Paymob settlement status');
  const settledAmount = t('قيمة التسوية لدى Paymob', 'Paymob settlement amount');
  const receiptValue = (r: Row) => {
    if (r.match === 'duplicate') return labels.duplicate;
    if (r.source === 'woo') return labels.unverified;
    if (r.mode === 'test') return labels.test;
    if (!['paid', 'refunded'].includes(r.status)) return labels[r.status];
    if (!r.mode) return t('الوضع غير معروف', 'Mode unknown');
    if (!r.receivedMinor) return t('قيمة الاسترداد غير معروفة', 'Refund amount unknown');
    return money(r.receivedMinor, r.currency);
  };
  const state = t('حالة الدفع', 'Payment status');
  const reconciliation = t('المطابقة', 'Reconciliation');
  const order = t('طلب WooCommerce', 'WooCommerce order');
  const when = t('التاريخ (UTC)', 'Date (UTC)');
  const method = t('وسيلة الدفع', 'Payment method');
  const amount = t('المبلغ', 'Amount');
  const refund = t('المسترد', 'Refunded amount');
  const source = t('المصدر', 'Source');
  const details = t('تفاصيل المعاملة', 'Transaction details');
  const verified = t('آخر تحقق (UTC)', 'Last verified (UTC)');
  const recheck = t('تحقق من Paymob', 'Check with Paymob');
  const blocked = !preview && !gateway?.inquiryAvailable;
  const message =
    problem === 'gateway'
      ? t(
          'تعذر تحديث حالة البوابة أو الإشعارات. المعاملات المحفوظة متاحة.',
          'Unable to refresh gateway or callbacks. Saved transactions remain available.',
        )
      : problem === 'limit'
        ? t(
            'حد التصدير ٣٬٠٠٠ صف. اختر فترة أقصر.',
            'Export limit is 3,000 rows. Select a shorter period.',
          )
        : problem === 'order'
          ? t('تعذر فتح الطلب.', 'Could not open order.')
          : t(
              'تعذر إكمال الطلب. راجع البيانات وحاول مجددًا.',
              'Could not complete this request. Check your inputs and retry.',
            );
  const info = (pairs: [string, string][]) => (
    <dl className="plus-paymob-metrics">
      {pairs.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <bdi>{value}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <section className="plus-paymob" aria-busy={pending}>
      <Paper variant="outlined" className="plus-paymob-panel">
        <div className="plus-paymob-bar">
          <h3>{t('ربط Paymob', 'Paymob gateway')}</h3>
          <Button variant="outlined" disabled={pending} onClick={() => void load(query, [], true)}>
            {more
              ? t('مزامنة الدفعة التالية', 'Sync next batch')
              : t('فحص الربط وتحديث السجل', 'Check connection and refresh')}
          </Button>
        </div>
        {pending && <LinearProgress />}
        {problem && !selected && <Alert severity="warning">{message}</Alert>}
        {gateway && (
          <>
            <div className="plus-paymob-chips">
              <Chip
                label={
                  !gateway.installed
                    ? t('الإضافة غير مثبّتة', 'Plugin not installed')
                    : !gateway.active
                      ? t('الإضافة معطّلة', 'Plugin inactive')
                      : gateway.enabled
                        ? t('الدفع مفعّل', 'Payments enabled')
                        : t('الدفع معطّل', 'Payments disabled')
                }
                color={gateway.enabled ? 'success' : 'warning'}
              />
              <Chip label={t('الوضع', 'Mode') + ' · ' + labels[gateway.mode]} />
              {gateway.gateways.map((g) => (
                <Chip key={g.id} variant="outlined" label={g.title + ' · ' + enabled(g.enabled)} />
              ))}
            </div>
            {info([
              [
                t('آخر دفع حسب WooCommerce', 'Last payment in WooCommerce'),
                date(gateway.lastPaidAt),
              ],
              [
                t('آخر دفعة مؤكدة من Paymob', 'Last verified Paymob payment'),
                date(gateway.lastVerifiedPaidAt),
              ],
              [
                t('آخر إشعار موثّق', 'Last verified callback'),
                gateway.callbackAvailable ? date(gateway.lastCallbackAt) : enabled(false),
              ],
              [verified, date(gateway.lastVerifiedAt)],
              [t('آخر فحص للربط (UTC)', 'Gateway check (UTC)'), date(gateway.checkedAt)],
            ])}
            {!gateway.callbackAvailable && (
              <small>
                {t(
                  'متابعة الإشعارات تحتاج إعداد مفتاح HMAC وأرقام التكامل على ووردبريس.',
                  'Callback monitoring requires the HMAC secret and integration IDs on WordPress.',
                )}
              </small>
            )}
          </>
        )}
        <form
          className="plus-paymob-bar"
          onSubmit={(event) => {
            event.preventDefault();
            void inquire(transaction);
          }}
        >
          <TextField
            size="small"
            label={paymobId}
            value={transaction}
            onChange={(e) => setTransaction(e.target.value)}
            required
            disabled={blocked}
            slotProps={{
              htmlInput: { inputMode: 'numeric', pattern: '[1-9][0-9]{0,18}', maxLength: 19 },
            }}
          />
          <Button
            disabled={blocked || pending}
            variant="outlined"
            type={preview ? 'button' : 'submit'}
            onClick={preview ? onPlans : undefined}
          >
            {recheck}
          </Button>
        </form>
        {blocked && gateway && (
          <small>
            {t(
              'الاستعلام المباشر يحتاج مفتاح API وأرقام التكامل في إعدادات خادم ووردبريس.',
              'Direct inquiry requires an API key and integration IDs on the WordPress server.',
            )}
          </small>
        )}
      </Paper>
      <Paper variant="outlined" className="plus-paymob-panel">
        <div className="plus-paymob-bar">
          <h3>{t('سجل المعاملات', 'Transactions')}</h3>
          <Button variant="outlined" disabled={pending} onClick={() => void download()}>
            {t('تنزيل Excel', 'Download Excel')}
          </Button>
        </div>
        <form className="plus-paymob-filters" onSubmit={submit}>
          <TextField
            size="small"
            name="search"
            label={t('الطلب أو المعاملة', 'Order or transaction')}
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />
          <TextField
            size="small"
            name="method"
            label={method}
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />
          <TextField
            size="small"
            name="currency"
            label={t('العملة', 'Currency')}
            slotProps={{ htmlInput: { pattern: '[A-Za-z]{3}', maxLength: 3 } }}
          />
          <TextField size="small" name="source" select defaultValue="" label={source}>
            <MenuItem value="">{t('الكل', 'All')}</MenuItem>
            {(['woo', 'inquiry', 'callback'] as const).map((s) => (
              <MenuItem value={s} key={s}>
                {labels[s]}
              </MenuItem>
            ))}
          </TextField>
          <TextField size="small" name="status" select defaultValue="" label={state}>
            <MenuItem value="">{t('الكل', 'All')}</MenuItem>
            {states.map((s) => (
              <MenuItem value={s} key={s}>
                {labels[s]}
              </MenuItem>
            ))}
          </TextField>
          <TextField size="small" name="mode" select defaultValue="" label={mode}>
            <MenuItem value="">{t('الكل', 'All')}</MenuItem>
            {(['live', 'test', 'unknown'] as const).map((s) => (
              <MenuItem value={s} key={s}>
                {labels[s]}
              </MenuItem>
            ))}
          </TextField>
          <TextField size="small" name="match" select defaultValue="" label={reconciliation}>
            <MenuItem value="">{t('الكل', 'All')}</MenuItem>
            {matches.map((s) => (
              <MenuItem value={s} key={s}>
                {labels[s]}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            name="from"
            label={t('من (UTC)', 'From (UTC)')}
            type="date"
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            size="small"
            name="to"
            label={t('إلى (UTC)', 'To (UTC)')}
            type="date"
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <Button disabled={pending} variant="contained" type="submit">
            {t('تطبيق', 'Apply')}
          </Button>
        </form>
        <small>
          {t(
            'يظهر الصافي للمعاملات الفعلية التي أكدها الاستعلام المباشر بعد خصم المبالغ المستردة المعروفة. لا تشمل الأرقام طلبات WooCommerce وحدها أو المراجع المكررة أو المعاملات التجريبية. تسوية Paymob لا تؤكد وصول التحويل إلى حسابك البنكي.',
            'Net payments include live inquiries with known refunds. WooCommerce alone, duplicate references and test transactions are excluded. Paymob settlement does not confirm a deposit in your bank account.',
          )}
        </small>
        <div className={preview ? 'plus-paymob-demo' : undefined}>
          {data?.totals.map((group) => (
            <div className="plus-paymob-summary" key={group.currency}>
              <h4>
                {t('التحصيل حسب الفلاتر', 'Filtered collections')} · {group.currency}
              </h4>
              {info([
                [receipt, money(group.received, group.currency)],
                [
                  t('المعاملات المحتسبة', 'Payments included'),
                  amounts.format(group.confirmedCount ?? 0),
                ],
                [settledAmount, money(group.settled, group.currency)],
                [
                  t('معاملات تمت تسويتها', 'Settled payments'),
                  amounts.format(group.settledCount ?? 0),
                ],
              ])}
              {!group.confirmedCount && (
                <small>
                  {t(
                    'لا يوجد مبلغ فعلي مؤكد ضمن النتائج. افتح تفاصيل معاملة برقم Paymob واضغط «تحقق من Paymob».',
                    'No confirmed live amount in these results. Open a transaction with a Paymob ID and select Check with Paymob.',
                  )}
                </small>
              )}
              {group.unknownModeCount > 0 && (
                <small>
                  {t(
                    'مدفوعات لا نعرف إن كانت فعلية أو تجريبية وتم استبعادها',
                    'Payments excluded because the mode is unknown',
                  )}{' '}
                  · {amounts.format(group.unknownModeCount)}
                </small>
              )}
              {(group.unknownLiveRefunds > 0 || group.unknownSettlements > 0) && (
                <Alert severity="warning">
                  {t(
                    'الإجماليات جزئية. استبعدنا المعاملات ذات الاسترداد غير المحدد من الصافي والتسويات بلا قيمة من إجمالي التسوية.',
                    'Partial totals. Payments with unknown refunds are omitted from net receipts and settlements with unknown amounts are omitted from settlement totals.',
                  )}
                </Alert>
              )}
              <details>
                <summary>
                  {t(
                    'كل السجلات بما فيها طلبات WooCommerce والمعاملات التجريبية',
                    'All records including WooCommerce orders and test transactions',
                  )}
                </summary>
                {info([
                  [t('المعاملات', 'Transactions'), amounts.format(group.total)],
                  [labels.paid, pct(group.successful, group.total)],
                  [labels.failed, pct(group.failed, group.total)],
                  [labels.pending, amounts.format(group.pending)],
                  [labels.refunded, amounts.format(group.refunded)],
                  [labels.woo, amounts.format(group.wooOnly)],
                  [labels.test, amounts.format(group.testCount ?? 0)],
                  [
                    t('إجمالي المدفوع قبل الرد', 'Paid before refunds'),
                    money(group.paid, group.currency),
                  ],
                  [refund, money(group.refunds, group.currency)],
                  [labels.issues, amounts.format(group.issues)],
                ])}
                {group.unknownRefunds > 0 && (
                  <small>
                    {t(
                      'بعض مبالغ الاسترداد غير معروفة وغير مدرجة في الإجمالي.',
                      'Some refund amounts are unknown and excluded from totals.',
                    )}
                  </small>
                )}
              </details>
            </div>
          ))}
          {data?.items.length === 0 ? (
            <Alert severity="info">
              {t('لا توجد معاملات مطابقة.', 'No matching transactions.')}
            </Alert>
          ) : (
            data && (
              <TableContainer>
                <Table size="small" aria-label={t('معاملات Paymob', 'Paymob transactions')}>
                  <TableHead>
                    <TableRow>
                      <TableCell />
                      {[
                        order,
                        paymobId,
                        receipt,
                        settlement,
                        when,
                        method,
                        amount,
                        state,
                        source,
                        mode,
                        reconciliation,
                      ].map((label) => (
                        <TableCell key={label}>{label}</TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.items.map((r) => (
                      <TableRow key={r.key}>
                        <TableCell>
                          <Button onClick={() => (preview ? onPlans() : setSelected(r))}>
                            {details}
                          </Button>
                        </TableCell>
                        <TableCell>{r.orderNumber ?? '—'}</TableCell>
                        <TableCell>{r.transactionId ?? '—'}</TableCell>
                        <TableCell>
                          <bdi>{receiptValue(r)}</bdi>
                        </TableCell>
                        <TableCell>{labels[r.settlement ?? 'unknown']}</TableCell>
                        <TableCell>{date(r.createdAt)}</TableCell>
                        <TableCell>{r.method}</TableCell>
                        <TableCell>
                          <bdi>{money(r.amountMinor, r.currency)}</bdi>
                        </TableCell>
                        <TableCell>{labels[r.status]}</TableCell>
                        <TableCell>{labels[r.source]}</TableCell>
                        <TableCell>{labels[r.mode ?? 'unknown']}</TableCell>
                        <TableCell>{labels[r.match]}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )
          )}
        </div>
        {data && (stack.length > 0 || data.cursor) && (
          <div className="plus-paymob-bar">
            <Button
              disabled={pending || !stack.length}
              onClick={() => void load(query, stack.slice(0, -1))}
            >
              {t('السابق', 'Previous')}
            </Button>
            <Button
              disabled={pending || !data.cursor}
              onClick={() => data.cursor && void load(query, [...stack, data.cursor])}
            >
              {t('التالي', 'Next')}
            </Button>
          </div>
        )}
      </Paper>
      <Dialog open={!!selected && !preview} fullWidth onClose={() => setSelected(null)}>
        <DialogTitle>{details}</DialogTitle>
        <DialogContent dividers>
          {problem && <Alert severity="warning">{message}</Alert>}
          {pending && <LinearProgress />}
          {selected &&
            info([
              [paymobId, selected.transactionId ?? '—'],
              [receipt, receiptValue(selected)],
              [mode, labels[selected.mode ?? 'unknown']],
              [settlement, labels[selected.settlement ?? 'unknown']],
              [settledAmount, money(selected.settlementMinor, selected.currency)],
              [
                t('الوصول للحساب البنكي', 'Bank deposit'),
                t('غير متاح من استعلام الدفع', 'Unavailable from payment inquiry'),
              ],
              [when, date(selected.createdAt)],
              [method, selected.method],
              [amount, money(selected.amountMinor, selected.currency)],
              [refund, money(selected.refundMinor, selected.currency)],
              [state, labels[selected.status]],
              [source, labels[selected.source]],
              [verified, date(selected.verifiedAt)],
              [order, selected.orderNumber ?? '—'],
              [t('حالة الطلب', 'Order status'), selected.orderStatus ?? '—'],
              [
                t('قيمة الطلب', 'Order amount'),
                money(selected.orderAmount, selected.orderCurrency),
              ],
              [
                t('استرداد الطلب', 'Woo refund'),
                money(selected.orderRefund, selected.orderCurrency),
              ],
              [reconciliation, labels[selected.match]],
            ])}
        </DialogContent>
        <DialogActions className="plus-paymob-actions">
          {selected?.transactionId && (
            <Button
              disabled={blocked || pending}
              onClick={() => selected.transactionId && void inquire(selected.transactionId)}
            >
              {recheck}
            </Button>
          )}
          {selected?.orderId && onOpenOrder && (
            <Button
              disabled={pending}
              onClick={async () => {
                try {
                  if (selected.orderId) {
                    await onOpenOrder(selected.orderId);
                    setSelected(null);
                  }
                } catch {
                  setProblem('order');
                }
              }}
            >
              {t('فتح الطلب', 'Open order')}
            </Button>
          )}
          <Button onClick={() => setSelected(null)}>{t('إغلاق', 'Close')}</Button>
        </DialogActions>
      </Dialog>
    </section>
  );
}
