import './WooPlusWorkspace.css';
import { PlusMedia } from './PlusMedia';
import { PlusPaymob } from './PlusPaymob';
import { PlusTerms } from './PlusTerms';
import type { Taxonomy, Term, PlusSetupInfo } from './wooPlus';
import { PlusConnection } from './PlusConnection';
import { PlusProducts } from './PlusProducts';
import {
  PlusOverview,
  PlusDiagnostics,
  PlusHistory,
  plusTabs,
  type PlusTab,
  type Navigate,
} from './PlusOverview';
import { PlusContext, usePlus } from './wooPlus';
import { Tabs, Tab } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { Alert, Button, LinearProgress, Paper, Typography } from '@mui/material';
import StorefrontOutlined from '@mui/icons-material/StorefrontOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import { SixDigitPin, PIN_LENGTH, SubscriptionPlansDialog, TrialAndPlans } from './FinanceAccess';
import { usePinGrant, type StoreInventoryAccess } from './inventoryAccessSession';
import {
  getWooPlusCopy,
  getFinanceAccessCopy,
  getInventoryAccessCopy,
  translate,
  type AppLocale,
} from './i18n';

export type PlusProps = {
  locale: AppLocale;
  csrfToken: () => string;
  onOpenOrder: (id: string) => Promise<void>;
  onNavigate: (view: 'finance') => void;
  renderInventory: (access: StoreInventoryAccess) => ReactNode;
};

export default function WooPlusWorkspace(props: PlusProps) {
  const { locale, csrfToken } = props;
  const t = getWooPlusCopy(locale);
  const common = getInventoryAccessCopy(locale);
  const copy = getFinanceAccessCopy(locale);
  const { access, busy, check, unlock, lock, expire } = usePinGrant(true, csrfToken, 'woo-plus');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<'invalidPin' | 'rateLimited' | 'unavailable' | null>(null);
  const [preview, setPreview] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, notify] = useState('');
  const [plans, setPlans] = useState(false);
  const openPlans = () => setPlans(true);
  if (access.status === 'checking') return <LinearProgress aria-label={copy.checkingPin} />;
  if (access.status === 'unavailable')
    return (
      <Alert severity="warning" action={<Button onClick={check}>{common.checkAgain}</Button>}>
        {t.unavailable}
      </Alert>
    );
  const unlocked = access.status === 'unlocked';
  const configured = access.status === 'locked' && access.configured;
  const close = async () => {
    notify('');
    if (preview) {
      setPreview(false);
      return;
    }
    if (!(await lock())) expire();
  };
  return (
    <>
      {!preview && !unlocked ? (
        <Paper
          component="form"
          variant="outlined"
          className="finance-access"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !configured || pin.length !== PIN_LENGTH) return;
            setPin('');
            setError(null);
            setError(await unlock(pin));
          }}
        >
          <div className="finance-access__lock-icon">
            <StorefrontOutlined />
          </div>
          <Typography variant="h4" component="h1">
            {t.title}
          </Typography>
          <Typography id="plus-pin-hint" color="text.secondary">
            {t.lockedHint}
          </Typography>
          <SixDigitPin
            id="plus-pin"
            pin={pin}
            invalid={!!error && !pin}
            label={t.pinLabel}
            describedBy={error ? 'plus-pin-hint plus-pin-error' : 'plus-pin-hint'}
            disabled={!configured || busy}
            onPinChange={(value) => {
              setPin(value);
              setError(null);
            }}
          />
          {error ? (
            <Alert id="plus-pin-error" severity="error">
              {error === 'unavailable' ? t.unavailable : common[error]}
            </Alert>
          ) : (
            access.status === 'locked' &&
            access.expired && <Alert severity="info">{t.expired}</Alert>
          )}
          {!configured && <Alert severity="warning">{common.configuredHint}</Alert>}
          <Button
            variant="contained"
            type="submit"
            disabled={!configured || busy || pin.length !== PIN_LENGTH}
          >
            {busy ? common.checkingPin : common.continue}
          </Button>
          <TrialAndPlans
            locale={locale}
            disabled={busy}
            onTrial={() => {
              setPin('');
              setError(null);
              setPreview(true);
            }}
            onPlans={openPlans}
          />
        </Paper>
      ) : (
        <section className="plus-workspace" data-testid="woo-plus-workspace" data-preview={preview}>
          <header className="plus-row">
            <Typography variant="h4" component="h1">
              {t.title}
            </Typography>
            <Button
              disabled={busy}
              startIcon={<LockOutlined />}
              variant="outlined"
              onClick={() => void close()}
            >
              {preview ? copy.backToPin : t.lock}
            </Button>
          </header>
          {preview && (
            <Alert severity="info" action={<Button onClick={openPlans}>{copy.viewPlans}</Button>}>
              {t.demoNotice}
            </Alert>
          )}
          <PlusContext.Provider
            value={{
              locale,
              t,
              preview,
              onPlans: openPlans,
              onLocked: expire,
              csrfToken,
              refresh: () => setRevision((x) => x + 1),
              revision,
              notify,
            }}
          >
            {notice && (
              <Alert
                severity={notice === t.saved || notice === t.setupSaved ? 'success' : 'info'}
                onClose={() => notify('')}
              >
                {notice}
              </Alert>
            )}
            <PlusManager {...props} grant={unlocked ? access : undefined} />
          </PlusContext.Provider>
        </section>
      )}
      <SubscriptionPlansDialog
        locale={locale}
        open={plans}
        onClose={() => setPlans(false)}
        id="woo-plus"
        prices={{ monthly: 75, annual: 600 }}
        copy={{
          ...copy,
          plansTitle: t.plansTitle,
          plansHint: t.plansHint,
          features: {
            products: t.featureProducts,
            terms: t.featureTax,
            media: t.featureMedia,
            stock: t.featureStock,
            payments: t.featurePay,
          },
        }}
        closeLabel={common.close}
        checkoutMessage={(plan, price) =>
          translate(locale, 'wooPlus.checkoutMessage', { plan, price })
        }
        checkoutLabel={(plan) => translate(locale, 'financeAccess.checkoutLabel', { plan })}
      />
    </>
  );
}

function PlusManager({
  onNavigate,
  onOpenOrder,
  grant,
  renderInventory,
}: PlusProps & { grant: StoreInventoryAccess['grant'] | undefined }) {
  const [setup, setSetup] = useState(grant?.setup);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const connection = {
    setup,
    onSetup: (next: PlusSetupInfo) => {
      setSetup(next);
      setConnectionVersion((version) => version + 1);
    },
  };
  const { t, locale, csrfToken, preview, onLocked, onPlans, notify } = usePlus();
  const [tab, setTab] = useState<PlusTab>('overview');
  const [create, setCreate] = useState(false);
  const [initialFilter, filterBy] = useState<{ resource: Taxonomy; item: Term }>();
  const go: Navigate = (next, adding = false) => {
    notify('');
    filterBy(undefined);
    setTab(next);
    setCreate(adding);
  };
  if (!preview && (setup?.source === 'none' || setup?.issue))
    return <PlusConnection {...connection} />;
  return (
    <>
      <Tabs
        value={tab}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        onChange={(_, next: PlusTab) => go(next)}
        aria-label={t.title}
      >
        {plusTabs.map((id) => (
          <Tab
            key={id}
            data-testid={'plus-tab-' + id}
            label={t[id]}
            value={id}
            id={'plus-tab-' + id}
            aria-controls={'plus-panel-' + id}
          />
        ))}
      </Tabs>
      <div role="tabpanel" id={'plus-panel-' + tab} aria-labelledby={'plus-tab-' + tab}>
        {tab === 'overview' && (
          <PlusOverview key={connectionVersion} {...connection} go={go} shortcut={onNavigate} />
        )}
        {tab === 'diagnostics' && <PlusDiagnostics key={connectionVersion} {...connection} />}
        {tab === 'stock' &&
          (preview || !grant ? (
            <Paper className="plus-card" variant="outlined">
              <Typography component="h2">{t.stock}</Typography>
              <Typography color="text.secondary">{t.featureStock}</Typography>
              <div className="plus-actions">
                <Button variant="contained" onClick={onPlans}>
                  {translate(locale, 'inventory.recordReceipt')}
                </Button>
                <Button variant="outlined" onClick={onPlans}>
                  {translate(locale, 'inventory.recordWithdrawal')}
                </Button>
                <Button variant="outlined" onClick={onPlans}>
                  {translate(locale, 'inventory.history')}
                </Button>
              </div>
            </Paper>
          ) : (
            renderInventory({ grant, onLocked })
          ))}
        {tab === 'products' && (
          <PlusProducts
            create={create}
            initialFilter={initialFilter}
            storeUrl={
              preview
                ? undefined
                : setup?.connections.find((c) => c.id === setup.connectionId)?.storeUrl
            }
          />
        )}
        {(tab === 'categories' || tab === 'authors' || tab === 'brands') && (
          <PlusTerms
            key={tab}
            resource={tab}
            create={create}
            viewProducts={(item) => {
              go('products');
              filterBy({ resource: tab, item });
            }}
          />
        )}
        {tab === 'media' && <PlusMedia create={create} />}
        {tab === 'paymob' && (
          <PlusPaymob {...{ locale, csrfToken, preview, onLocked, onPlans, onOpenOrder }} />
        )}
        {tab === 'history' && <PlusHistory />}
      </div>
    </>
  );
}
