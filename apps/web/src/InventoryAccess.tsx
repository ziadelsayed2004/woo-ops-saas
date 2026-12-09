import './InventoryAccess.css';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import { PIN_LENGTH, SixDigitPin, SubscriptionPlansDialog } from './FinanceAccess';
import { getFinanceAccessCopy, getInventoryAccessCopy, translate, type AppLocale } from './i18n';

type DialogProps = {
  locale: AppLocale;
  open: boolean;
  onClose: () => void;
};

type PinDialogProps = DialogProps & {
  busy: boolean;
  configured: boolean;
  error: string | undefined;
  invalid: boolean;
  onUnlock: (pin: string) => void;
};

function StockPinForm({
  locale,
  busy,
  configured,
  error,
  invalid,
  onUnlock,
  onClose,
}: Omit<PinDialogProps, 'open'>) {
  const copy = getInventoryAccessCopy(locale);
  const [pin, setPin] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !configured || pin.length !== PIN_LENGTH) return;
    setPin('');
    onUnlock(pin);
  };
  return (
    <Box component="form" onSubmit={submit}>
      <DialogContent className="inventory-pin-dialog__content">
        <Typography id="inventory-pin-hint" color="text.secondary">
          {copy.lockedHint}
        </Typography>
        <SixDigitPin
          id="inventory-pin"
          label={copy.pinLabel}
          pin={pin}
          invalid={invalid && !pin}
          disabled={busy || !configured}
          describedBy={error ? 'inventory-pin-hint inventory-pin-error' : 'inventory-pin-hint'}
          onPinChange={setPin}
        />
        {error && (
          <Alert id="inventory-pin-error" severity="error">
            {error}
          </Alert>
        )}
        {!configured && <Alert severity="warning">{copy.configuredHint}</Alert>}
      </DialogContent>
      <DialogActions className="inventory-pin-dialog__actions">
        <Button onClick={onClose} disabled={busy}>
          {copy.close}
        </Button>
        <Button
          type="submit"
          variant="contained"
          disabled={busy || !configured || pin.length !== PIN_LENGTH}
        >
          {busy ? copy.checkingPin : copy.continue}
        </Button>
      </DialogActions>
    </Box>
  );
}

export function InventoryPinDialog({ open, ...form }: PinDialogProps) {
  const copy = getInventoryAccessCopy(form.locale);
  return (
    <Dialog
      open={open}
      fullWidth
      onClose={form.busy ? undefined : form.onClose}
      aria-labelledby="inventory-pin-title"
      aria-describedby="inventory-pin-hint"
      slotProps={{
        paper: { dir: form.locale === 'ar' ? 'rtl' : 'ltr', className: 'inventory-pin-dialog' },
      }}
    >
      <DialogTitle id="inventory-pin-title">{copy.unlock}</DialogTitle>
      {open && <StockPinForm {...form} />}
    </Dialog>
  );
}

const stockPrices = { monthly: 10, annual: 100, lifetime: 200 };

export function InventoryPlansDialog({ locale, open, onClose }: DialogProps) {
  const copy = getInventoryAccessCopy(locale);
  const { plans, checkout } = getFinanceAccessCopy(locale);
  return (
    <SubscriptionPlansDialog
      locale={locale}
      open={open}
      onClose={onClose}
      id="inventory"
      prices={stockPrices}
      copy={{ ...copy, plans, checkout }}
      closeLabel={copy.close}
      checkoutMessage={(plan, price) =>
        translate(locale, 'inventoryAccess.checkoutMessage', { plan, price })
      }
      checkoutLabel={(plan) => translate(locale, 'financeAccess.checkoutLabel', { plan })}
    />
  );
}
