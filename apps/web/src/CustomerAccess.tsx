import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, LinearProgress, Paper, Typography } from '@mui/material';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { PIN_LENGTH, SixDigitPin, SubscriptionPlansDialog, TrialAndPlans } from './FinanceAccess';
import './CustomerAccess.css';
import type { CrmProps } from './CrmState';

const CrmWorkspace = lazy(() => import('./CrmWorkspace'));
type Status = { configured: boolean; unlocked: boolean; idleMs: number; remainingMs?: number };
type Props = Omit<CrmProps, 'onLock' | 'onPlans'> & { csrfToken: () => string };

export default function CustomerAccess({ csrfToken, ...props }: Props) {
  const ar = props.locale === 'ar';
  const t = (arabic: string, english: string) => (ar ? arabic : english);
  const [pin, setPin] = useState('');
  const [plans, setPlans] = useState(false);
  const [preview, setPreview] = useState(false);
  const openPlans = () => setPlans(true);
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<AbortController | null>(null);
  const expires = useRef(0);
  function clear() {
    window.clearTimeout(timer.current);
    setStatus((s) => s && { ...s, unlocked: false });
    setPin('');
  }
  function renew(ms: number) {
    window.clearTimeout(timer.current);
    expires.current = Date.now() + ms;
    timer.current = window.setTimeout(clear, ms);
  }
  async function access(action: 'status' | 'unlock' | 'lock') {
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = action === 'lock' ? null : abort;
    setError('');
    setBusy(true);
    if (action === 'lock') clear();
    try {
      const response = await fetch('/api/v1/crm/' + action, {
        credentials: 'same-origin',
        keepalive: action === 'lock',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
        ...(action === 'status'
          ? {}
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
              body: JSON.stringify(action === 'unlock' ? { pin } : {}),
            }),
      });
      if (!response.ok) {
        const code = (await response.json()).error?.code;
        throw new Error(code);
      }
      if (action === 'lock') return;
      const next: Status = await response.json();
      if (abort.signal.aborted) return;
      setStatus(next);
      if (next.unlocked) renew(next.remainingMs ?? next.idleMs);
    } catch (e) {
      if (!abort.signal.aborted)
        setError(action === 'lock' ? 'lock' : e instanceof Error ? e.message : 'failed');
    } finally {
      if (!abort.signal.aborted) {
        setPin('');
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void access('status');
    return () => {
      pending.current?.abort();
      window.clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    if (!status?.unlocked) return;
    const active = () => renew(status.idleMs);
    const check = () => {
      if (Date.now() >= expires.current) clear();
    };
    window.addEventListener('crm-locked', clear);
    window.addEventListener('crm-active', active);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('crm-locked', clear);
      window.removeEventListener('crm-active', active);
      document.removeEventListener('visibilitychange', check);
    };
  }, [status]);
  if (status?.unlocked)
    return (
      <Suspense fallback={<LinearProgress />}>
        <CrmWorkspace {...props} onLock={() => void access('lock')} />
      </Suspense>
    );
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy && status?.configured && pin.length === PIN_LENGTH) void access('unlock');
  }
  const title = t('إدارة علاقات العملاء', 'Customer relationships');
  const invalid = error === 'CRM_PIN_INVALID';
  const checkout = t('طلب الاشتراك عبر واتساب', 'Subscribe on WhatsApp');
  return (
    <>
      {preview ? (
        <Suspense fallback={<LinearProgress />}>
          <CrmWorkspace
            key="preview"
            locale={props.locale}
            userId="demo"
            canManage
            canWrite
            canExport
            onOpenOrder={undefined}
            onPlans={openPlans}
            onLock={() => setPreview(false)}
          />
        </Suspense>
      ) : (
        <Paper
          component="form"
          variant="outlined"
          className="finance-access crm-access"
          onSubmit={submit}
        >
          <div className="finance-access__lock-icon">
            <GroupsOutlined />
          </div>
          <div className="crm-access__heading">
            <Typography variant="h4" component="h1">
              CRM
            </Typography>
            <Typography variant="h6" component="p">
              {title}
            </Typography>
          </div>
          <Typography id="crm-hint" color="text.secondary">
            {t(
              'أدخل رمز الدخول المكوّن من 6 أرقام لفتح ملفات العملاء والمتابعات والتحليلات.',
              'Enter the six-digit PIN to open customer profiles, follow-ups and analytics.',
            )}
          </Typography>
          <SixDigitPin
            id="crm-pin"
            label={t('رمز CRM', 'CRM PIN')}
            pin={pin}
            invalid={invalid}
            disabled={busy || !status?.configured}
            describedBy={error ? 'crm-hint crm-error' : 'crm-hint'}
            onPinChange={(v) => {
              setPin(v);
              setError('');
            }}
          />
          {error && (
            <Alert id="crm-error" severity="error">
              {invalid
                ? t('الرمز غير صحيح. حاول مرة أخرى.', 'Incorrect PIN. Try again.')
                : error === 'CRM_PIN_THROTTLED'
                  ? t('محاولات كثيرة. انتظر 15 دقيقة.', 'Too many attempts. Wait 15 minutes.')
                  : error === 'lock'
                    ? t(
                        'تعذّر تأكيد القفل على الخادم. أعد المحاولة.',
                        'Server lock not confirmed. Retry.',
                      )
                    : t('تعذّر الاتصال بخدمة CRM. حاول مجددًا.', 'CRM is unavailable. Try again.')}
            </Alert>
          )}
          {status && !status.configured && (
            <Alert severity="warning">
              {t('راجع إعداد رمز الدخول على الخادم.', 'Check the server PIN configuration.')}
            </Alert>
          )}
          {(!status && error) || error === 'lock' ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void access(error === 'lock' ? 'lock' : 'status')}
            >
              {t('إعادة المحاولة', 'Retry')}
            </Button>
          ) : (
            <Button
              type="submit"
              variant="contained"
              disabled={!status?.configured || busy || pin.length !== PIN_LENGTH}
            >
              {t('فتح CRM', 'Unlock CRM')}
            </Button>
          )}
          <TrialAndPlans
            locale={props.locale}
            disabled={busy}
            onTrial={() => {
              setPin('');
              if (invalid) setError('');
              setPreview(true);
            }}
            onPlans={openPlans}
          />
        </Paper>
      )}
      <SubscriptionPlansDialog
        locale={props.locale}
        id="crm"
        prices={{ monthly: 75, annual: 600 }}
        open={plans}
        onClose={() => setPlans(false)}
        closeLabel={t('إغلاق', 'Close')}
        checkoutLabel={(plan) => checkout + ' – CRM ' + plan}
        checkoutMessage={(plan, price) =>
          t(
            'أرغب في الاشتراك في باقة CodzHub WOO CRM',
            'I would like to subscribe to CodzHub WOO CRM',
          ) +
          ' ' +
          plan +
          ' ' +
          price
        }
        copy={{
          plansTitle: t('باقات CRM', 'CRM plans'),
          plansHint: t(
            'اشتراك مستقل. أدوات العملاء الحالية تظل مجانية.',
            'A standalone subscription. Existing customer tools stay free.',
          ),
          plans: {
            monthly: { title: t('شهري', 'Monthly'), term: t('كل شهر', 'per month') },
            annual: { title: t('سنوي', 'Annual'), term: t('كل سنة', 'per year') },
          },
          includedTitle: t('تشمل الباقتان', 'Included in both plans'),
          features: {
            profile: t(
              'ملف موحّد لمشتريات العميل والكتب ونقاط الولاء',
              'Unified purchases, books and loyalty points',
            ),
            sales: t(
              'شرائح تسويقية ومتابعات الفريق وتحليل المبيعات',
              'Saved audiences, team follow-ups and sales analytics',
            ),
            contacts: t(
              'تصدير Excel وCSV ورسائل واتساب يدوية مع احترام رفض التواصل',
              'Excel and CSV exports and manual WhatsApp links with opt-outs enforced',
            ),
          },
          checkout,
        }}
      />
    </>
  );
}
