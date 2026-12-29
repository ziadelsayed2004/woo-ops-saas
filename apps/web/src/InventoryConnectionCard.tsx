import './InventoryConnectionCard.css';
import { Box, Button, Chip, Paper, Typography } from '@mui/material';
import HistoryOutlined from '@mui/icons-material/HistoryOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import LockOpenOutlined from '@mui/icons-material/LockOpenOutlined';
import MoveToInboxOutlined from '@mui/icons-material/MoveToInboxOutlined';
import OutboxOutlined from '@mui/icons-material/OutboxOutlined';
import SyncOutlined from '@mui/icons-material/SyncOutlined';
import { translate, type AppLocale } from './i18n';
import type { InventoryKind } from './InventoryMovements';
import type { InventoryAccess } from './inventoryAccessSession';

export type InventoryConnectionStatus =
  { ready: true; connectionId: string } | { ready: false; reason?: string; detail?: string };

const connectionMessages = {
  missing_token: 'inventory.connectionMissingToken',
  invalid_token: 'inventory.connectionInvalidToken',
  missing_store_url: 'inventory.connectionMissingUrl',
  invalid_store_url: 'inventory.connectionInvalidUrl',
  no_active_connection: 'inventory.connectionNoActiveStore',
  store_url_mismatch: 'inventory.connectionUrlMismatch',
  plugin_missing: 'inventory.connectionPluginMissing',
  unauthorized: 'inventory.connectionUnauthorized',
  store_not_ready: 'inventory.connectionStoreNotReady',
  request_blocked: 'inventory.connectionBlocked',
  remote_unavailable: 'inventory.connectionUnavailable',
} as const;

const readinessMessages = {
  woocommerce_unavailable: 'inventory.connectionWooUnavailable',
  stock_management_disabled: 'inventory.connectionStockDisabled',
  unsupported_storage: 'inventory.connectionUnsupportedStorage',
  transactional_tables_unavailable: 'inventory.connectionDatabaseTables',
} as const;

function connectionMessage(reason?: string, detail?: string) {
  if (reason === 'store_not_ready' && detail && Object.hasOwn(readinessMessages, detail)) {
    return readinessMessages[detail as keyof typeof readinessMessages];
  }
  if (reason && Object.hasOwn(connectionMessages, reason)) {
    return connectionMessages[reason as keyof typeof connectionMessages];
  }
  return 'inventory.configuration';
}

export function InventoryConnectionCard({
  locale,
  access,
  accessBusy,
  connection,
  checking,
  onCheck,
  onMovement,
  onHistory,
  onUnlock,
  onLock,
  onPlans,
  onCheckAccess,
}: {
  locale: AppLocale;
  access: InventoryAccess;
  accessBusy: boolean;
  connection: InventoryConnectionStatus | null;
  checking: boolean;
  onCheck: () => void;
  onMovement: (kind: InventoryKind) => void;
  onHistory: () => void;
  onUnlock: () => void;
  onLock?: (() => void) | undefined;
  onPlans: () => void;
  onCheckAccess: () => void;
}) {
  const unlocked = access.status === 'unlocked';
  const statusCopy =
    access.status === 'checking'
      ? 'inventoryAccess.checking'
      : access.status === 'unavailable'
        ? 'inventoryAccess.unavailable'
        : !unlocked
          ? 'inventoryAccess.locked'
          : checking
            ? 'inventory.statusChecking'
            : connection?.ready
              ? 'inventory.statusReady'
              : 'inventory.statusUnavailable';
  const descriptionCopy = unlocked
    ? connection?.ready
      ? 'inventory.catalogHint'
      : connection
        ? connectionMessage(connection.reason, connection.detail)
        : 'inventory.configuration'
    : access.status === 'locked' && access.expired
      ? 'inventoryAccess.expired'
      : 'inventoryAccess.lockedHint';
  return (
    <Paper
      component="section"
      aria-labelledby="inventory-card-title"
      variant="outlined"
      className="inventory-connection-card"
    >
      <Box className="inventory-connection-card__overview">
        <Box className="inventory-connection-card__icon">
          <Inventory2Outlined fontSize="small" />
        </Box>
        <Box className="inventory-connection-card__description" aria-live="polite">
          <Box className="inventory-connection-card__heading">
            <Typography id="inventory-card-title" component="h2" variant="h6">
              {translate(locale, 'inventory.management')}
            </Typography>
            <Chip
              size="small"
              color={!unlocked || checking ? 'default' : connection?.ready ? 'success' : 'warning'}
              label={translate(locale, statusCopy)}
            />
          </Box>
          <Typography variant="body2" color="text.secondary">
            {translate(locale, descriptionCopy)}
          </Typography>
        </Box>
      </Box>
      <Box className="inventory-connection-card__actions">
        {unlocked ? (
          <>
            <Button
              variant="contained"
              startIcon={<MoveToInboxOutlined />}
              onClick={() => onMovement('receipt')}
              disabled={connection?.ready !== true}
            >
              {translate(locale, 'inventory.recordReceipt')}
            </Button>
            <Button
              variant="outlined"
              startIcon={<OutboxOutlined />}
              onClick={() => onMovement('withdrawal')}
              disabled={connection?.ready !== true}
            >
              {translate(locale, 'inventory.recordWithdrawal')}
            </Button>
            <Button variant="outlined" startIcon={<HistoryOutlined />} onClick={onHistory}>
              {translate(locale, 'inventory.history')}
            </Button>
            <Button startIcon={<SyncOutlined />} onClick={onCheck} disabled={checking}>
              {translate(locale, 'inventory.refresh')}
            </Button>
            {onLock && (
              <Button onClick={onLock} startIcon={<LockOutlined />} disabled={accessBusy}>
                {translate(locale, 'inventoryAccess.lock')}
              </Button>
            )}
          </>
        ) : (
          <>
            {access.status === 'unavailable' ? (
              <Button variant="contained" onClick={onCheckAccess}>
                {translate(locale, 'inventoryAccess.checkAgain')}
              </Button>
            ) : (
              <Button
                variant="contained"
                startIcon={<LockOpenOutlined />}
                onClick={onUnlock}
                disabled={access.status === 'checking'}
              >
                {translate(locale, 'inventoryAccess.unlock')}
              </Button>
            )}
            <Button variant="outlined" onClick={onPlans}>
              {translate(locale, 'inventoryAccess.viewPlans')}
            </Button>
          </>
        )}
      </Box>
    </Paper>
  );
}
