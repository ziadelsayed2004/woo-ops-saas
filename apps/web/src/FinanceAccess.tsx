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
import LockOutlined from '@mui/icons-material/LockOutlined';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import WhatsApp from '@mui/icons-material/WhatsApp';
import { getFinanceAccessCopy, translate, type AppLocale } from './i18n';

const PIN_LENGTH = 6;
const checkoutNumber = '201043355777';
const plans = [
  { id: 'monthly', dollars: 30 },
  { id: 'annual', dollars: 300 },
  { id: 'lifetime', dollars: 1200 },
] as const;
const priceFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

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
}) {
  const copy = getFinanceAccessCopy(locale);
  const finance = (key: 'title' | 'pin' | 'lockedHint' | 'configuration' | 'unlock') =>
    translate(locale, `finance.${key}`);
  const [cursor, setCursor] = useState(0);
  const activeCell = Math.min(cursor, pin.length, PIN_LENGTH - 1);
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
      <Box className="finance-pin">
        <Typography component="label" htmlFor="finance-pin" variant="subtitle2">
          {finance('pin')}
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
            id="finance-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={pin}
            required
            pattern="[0-9]{6}"
            disabled={checking || busy || !configured}
            aria-invalid={invalid}
            aria-describedby={error ? 'finance-pin-hint finance-pin-error' : 'finance-pin-hint'}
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
      <Stack className="finance-access__trial">
        <Typography variant="body2" color="text.secondary">
          {copy.trialHint}
        </Typography>
        <Button variant="outlined" onClick={onTrial} disabled={busy || checking}>
          {copy.startTrial}
        </Button>
      </Stack>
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
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      aria-labelledby="finance-plans-title"
      aria-describedby="finance-plans-description"
      slotProps={{
        paper: { dir: locale === 'ar' ? 'rtl' : 'ltr', className: 'finance-plans' },
        backdrop: { className: 'finance-plans__backdrop' },
      }}
    >
      <DialogTitle id="finance-plans-title">{copy.plansTitle}</DialogTitle>
      <DialogContent className="finance-plans__content">
        <Typography color="text.secondary" id="finance-plans-description">
          {copy.plansHint}
        </Typography>
        <Box className="finance-plans__grid">
          {plans.map(({ id, dollars }) => {
            const offer = copy.plans[id];
            const price = priceFormat.format(dollars);
            const message = translate(locale, 'financeAccess.checkoutMessage', {
              plan: offer.title,
              price,
            });
            return (
              <Paper
                component="article"
                className="finance-plans__plan"
                variant="outlined"
                key={id}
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
                  aria-label={translate(locale, 'financeAccess.checkoutLabel', {
                    plan: offer.title,
                  })}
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
        <Button onClick={onClose}>{translate(locale, 'finance.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
