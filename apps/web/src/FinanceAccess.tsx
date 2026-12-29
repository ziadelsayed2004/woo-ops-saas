import './FinanceAccess.css';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import PlayCircleOutline from '@mui/icons-material/PlayCircleOutline';
import LocalOfferOutlined from '@mui/icons-material/LocalOfferOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import WhatsApp from '@mui/icons-material/WhatsApp';
import { getFinanceAccessCopy, translate, type AppLocale } from './i18n';

export const PIN_LENGTH = 6;
const checkoutNumber = '201043355777';
const planPeriods = ['monthly', 'annual'] as const;
type PlanPeriod = (typeof planPeriods)[number];
const financePrices: Record<PlanPeriod, number> = { monthly: 50, annual: 500 };
const priceFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

export function SixDigitPin({
  id,
  label,
  pin,
  invalid,
  disabled,
  describedBy,
  onPinChange,
}: {
  id: string;
  label: string;
  pin: string;
  invalid: boolean;
  disabled: boolean;
  describedBy: string;
  onPinChange: (pin: string) => void;
}) {
  const [cursor, setCursor] = useState(0);
  const activeCell = Math.min(cursor, pin.length, PIN_LENGTH - 1);
  return (
    <Box className="finance-pin">
      <Typography component="label" htmlFor={id} variant="subtitle2">
        {label}
      </Typography>
      <Box className="finance-pin__control" data-invalid={invalid} dir="ltr">
        <Box className="finance-pin__cells" aria-hidden="true">
          {Array.from({ length: PIN_LENGTH }, (_, index) => (
            <span
              key={index}
              className="finance-pin__cell"
              data-active={index === activeCell}
              data-filled={index < pin.length}
            >
              {index < pin.length && <span className="finance-pin__dot" />}
            </span>
          ))}
        </Box>
        <input
          id={id}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={pin}
          required
          pattern="[0-9]{6}"
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart ?? pin.length)}
          onChange={(event) => {
            const next = event.target.value
              .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, (digit) =>
                String(digit.charCodeAt(0) & 15),
              )
              .replace(/\D/gu, '')
              .slice(0, PIN_LENGTH);
            setCursor(event.target.selectionStart ?? next.length);
            onPinChange(next);
          }}
        />
      </Box>
    </Box>
  );
}

export function TrialAndPlans({
  locale,
  disabled,
  onTrial,
  onPlans,
}: {
  locale: AppLocale;
  disabled: boolean;
  onTrial: () => void;
  onPlans: () => void;
}) {
  const copy = getFinanceAccessCopy(locale);
  return (
    <Stack className="finance-access__trial">
      <Typography variant="body2" color="text.secondary">
        {copy.trialHint}
      </Typography>
      <div className="finance-access__options">
        <Button
          type="button"
          variant="outlined"
          startIcon={<PlayCircleOutline />}
          onClick={onTrial}
          disabled={disabled}
        >
          {copy.startTrial}
        </Button>
        <Button
          type="button"
          variant="outlined"
          startIcon={<LocalOfferOutlined />}
          aria-haspopup="dialog"
          onClick={onPlans}
          disabled={disabled}
        >
          {copy.viewPlans}
        </Button>
      </div>
    </Stack>
  );
}

export function FinancePin({
  locale,
  pin,
  invalid,
  checking,
  busy,
  configured,
  error,
  onPinChange,
  onUnlock,
  onTrial,
  onPlans,
}: {
  locale: AppLocale;
  pin: string;
  invalid: boolean;
  checking: boolean;
  busy: boolean;
  configured: boolean;
  error: string | undefined;
  onPinChange: (pin: string) => void;
  onUnlock: (event: FormEvent) => void;
  onTrial: () => void;
  onPlans: () => void;
}) {
  const copy = getFinanceAccessCopy(locale);
  const finance = (key: 'title' | 'pin' | 'lockedHint' | 'configuration' | 'unlock') =>
    translate(locale, `finance.${key}`);
  return (
    <Paper component="form" variant="outlined" className="finance-access" onSubmit={onUnlock}>
      <Box className="finance-access__lock-icon" aria-hidden="true">
        <LockOutlined />
      </Box>
      <Typography variant="h4" component="h1">
        {finance('title')}
      </Typography>
      <Typography color="text.secondary" id="finance-pin-hint">
        {finance('lockedHint')}
      </Typography>
      <SixDigitPin
        id="finance-pin"
        label={finance('pin')}
        pin={pin}
        invalid={invalid}
        disabled={checking || busy || !configured}
        describedBy={error ? 'finance-pin-hint finance-pin-error' : 'finance-pin-hint'}
        onPinChange={onPinChange}
      />
      {error && (
        <Alert id="finance-pin-error" severity="error">
          {error}
        </Alert>
      )}
      {!configured && <Alert severity="warning">{finance('configuration')}</Alert>}
      <Button
        type="submit"
        variant="contained"
        disabled={checking || busy || !configured || pin.length !== PIN_LENGTH}
      >
        {busy ? copy.checkingPin : finance('unlock')}
      </Button>
      <TrialAndPlans
        locale={locale}
        disabled={busy || checking}
        onTrial={onTrial}
        onPlans={onPlans}
      />
    </Paper>
  );
}

export function FinancePlansDialog({
  locale,
  open,
  onClose,
}: {
  locale: AppLocale;
  open: boolean;
  onClose: () => void;
}) {
  const copy = getFinanceAccessCopy(locale);
  return (
    <SubscriptionPlansDialog
      locale={locale}
      open={open}
      onClose={onClose}
      id="finance"
      prices={financePrices}
      copy={copy}
      closeLabel={translate(locale, 'finance.close')}
      checkoutMessage={(plan, price) =>
        translate(locale, 'financeAccess.checkoutMessage', { plan, price })
      }
      checkoutLabel={(plan) => translate(locale, 'financeAccess.checkoutLabel', { plan })}
    />
  );
}

type PlansCopy = {
  plansTitle: string;
  plansHint: string;
  plans: Record<PlanPeriod, { title: string; term: string }>;
  includedTitle: string;
  features: Record<string, string>;
  checkout: string;
};

export function SubscriptionPlansDialog({
  locale,
  open,
  onClose,
  id,
  prices,
  copy,
  checkoutMessage,
  checkoutLabel,
  closeLabel,
}: {
  locale: AppLocale;
  open: boolean;
  onClose: () => void;
  id: string;
  prices: Record<PlanPeriod, number>;
  copy: PlansCopy;
  checkoutMessage: (plan: string, price: string) => string;
  checkoutLabel: (plan: string) => string;
  closeLabel: string;
}) {
  const titleId = id + '-plans-title';
  const descriptionId = id + '-plans-description';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      slotProps={{
        paper: { dir: locale === 'ar' ? 'rtl' : 'ltr', className: 'finance-plans' },
        backdrop: { className: 'finance-plans__backdrop' },
      }}
    >
      <DialogTitle id={titleId}>{copy.plansTitle}</DialogTitle>
      <DialogContent className="finance-plans__content">
        <Typography color="text.secondary" id={descriptionId}>
          {copy.plansHint}
        </Typography>
        <Box className="finance-plans__grid">
          {planPeriods.map((period) => {
            const offer = copy.plans[period];
            const price = priceFormat.format(prices[period]);
            const message = checkoutMessage(offer.title, price);
            return (
              <Paper
                component="article"
                className="finance-plans__plan"
                variant="outlined"
                key={period}
              >
                <Typography variant="subtitle1" component="h3">
                  {offer.title}
                </Typography>
                <strong className="finance-plans__price">
                  <bdi dir="ltr">{price}</bdi>
                </strong>
                <Typography variant="body2" color="text.secondary">
                  {offer.term}
                </Typography>
                <Button
                  variant="contained"
                  startIcon={<WhatsApp />}
                  href={'https://wa.me/' + checkoutNumber + '?text=' + encodeURIComponent(message)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={checkoutLabel(offer.title)}
                >
                  {copy.checkout}
                </Button>
              </Paper>
            );
          })}
        </Box>
        <Box className="finance-plans__included">
          <Typography variant="subtitle1" component="h3">
            {copy.includedTitle}
          </Typography>
          <ul>
            {Object.values(copy.features).map((feature) => (
              <li key={feature}>
                <CheckCircleOutline fontSize="small" aria-hidden="true" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </Box>
      </DialogContent>
      <DialogActions className="finance-plans__actions">
        <Button onClick={onClose}>{closeLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
