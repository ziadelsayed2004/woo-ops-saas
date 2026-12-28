import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  LinearProgress,
  MenuItem,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import OpenInNew from '@mui/icons-material/OpenInNew';
import Refresh from '@mui/icons-material/Refresh';
import { QueryState } from './PlusCommon';
import { errorText, request, usePlus, useQuery, type PlusSetupInfo } from './wooPlus';
import './PlusConnection.css';

export type ConnectionProps = {
  setup: PlusSetupInfo | undefined;
  onSetup: (next: PlusSetupInfo) => void;
  issue?: string;
};

function adminLink(storeUrl: string) {
  try {
    const url = new URL(storeUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    url.pathname = url.pathname.replace(/\/?$/, '/wp-admin/admin.php');
    url.search = '?page=codzhubwooplus';
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

export function PlusConnection({ setup, issue, onSetup }: ConnectionProps) {
  const { preview } = usePlus();
  const query = useQuery<PlusSetupInfo>(setup || preview ? null : 'setup');
  if (preview) return null;
  const info = setup ?? query.data;
  if (!info) return <QueryState query={query} />;
  return <ConnectionForm info={info} issue={info.issue ?? issue} onSetup={onSetup} />;
}

function ConnectionForm({
  info,
  issue,
  onSetup,
}: {
  info: PlusSetupInfo;
  issue: string | undefined;
  onSetup: ConnectionProps['onSetup'];
}) {
  const ctx = usePlus();
  const { t } = ctx;
  const { source, connections } = info;
  const [selected, select] = useState(info.connectionId ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const target =
    connections.length === 1 ? connections[0] : connections.find((c) => c.id === selected);
  const href = target && adminLink(target.storeUrl);
  const managed = source === 'environment';
  const needsSetup = source === 'none' || !!issue;
  const canEdit =
    !managed && connections.length > 0 && !(source === 'none' && issue === 'PLUS_KEY_UNAVAILABLE');
  const message = error || (connections.length ? issue : 'PLUS_NO_CONNECTION');

  async function update(save: boolean) {
    if (active.current || ctx.preview) return;
    const token = save ? input.current?.value.trim() : undefined;
    if (input.current) input.current.value = '';
    if (save && (!target || !token || token.length < 32 || !canEdit)) {
      setError('PLUS_INVALID_TOKEN');
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const next = await request<PlusSetupInfo>(
        ctx,
        'setup',
        controller.signal,
        save ? { connectionId: target?.id, token } : undefined,
      );
      if (controller.signal.aborted) return;
      if (save) ctx.notify(t.setupSaved);
      select(next.connectionId ?? '');
      setEditing(false);
      onSetup(next);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'PLUS_UNAVAILABLE');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Paper className="plus-card plus-setup" variant="outlined" data-testid="plus-setup">
      <div className="plus-row">
        <Typography component="h2">{t.setupTitle}</Typography>
        <Button onClick={() => void update(false)} disabled={busy} startIcon={<Refresh />}>
          {t.checkAgain}
        </Button>
      </div>
      {message && <Alert severity={error ? 'error' : 'warning'}>{errorText(message, t)}</Alert>}
      {!connections.length && (
        <div>
          <Button variant="outlined" href="/connections">
            {t.connectWoo}
          </Button>
        </div>
      )}
      {managed && <Typography color="text.secondary">{t.environment}</Typography>}
      {!needsSetup && source === 'saved' && (
        <Typography color="text.secondary">{t.savedSource}</Typography>
      )}
      {canEdit && connections.length > 1 && (needsSetup || editing) ? (
        <TextField
          select
          fullWidth
          label={t.storeUrl}
          value={target?.id ?? ''}
          disabled={busy}
          onChange={(e) => {
            if (input.current) input.current.value = '';
            select(e.target.value);
            setError('');
          }}
        >
          {connections.map((c) => (
            <MenuItem value={c.id} key={c.id}>
              <bdi>{c.storeUrl}</bdi>
            </MenuItem>
          ))}
        </TextField>
      ) : (
        target && (
          <div className="plus-row plus-setup-store">
            <strong>{t.storeUrl}</strong>
            <bdi>{target.storeUrl}</bdi>
          </div>
        )
      )}
      {canEdit && !needsSetup && (
        <div>
          <Button
            variant="outlined"
            disabled={busy}
            onClick={() => {
              select(info.connectionId ?? '');
              setEditing(!editing);
              setError('');
            }}
          >
            {editing ? t.cancel : t.changeKey}
          </Button>
        </div>
      )}
      {canEdit && (needsSetup || editing) && (
        <form
          className="plus-grid"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void update(true);
          }}
        >
          <ol className="plus-setup-steps">
            <li>{t.setupPlugin}</li>
            <li>{t.setupGenerate}</li>
          </ol>
          {href && (
            <div>
              <Button
                variant="outlined"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                endIcon={<OpenInNew />}
              >
                {t.openPlugin}
              </Button>
            </div>
          )}
          <Typography variant="body2" color="text.secondary">
            {t.setupLegacy}
          </Typography>
          <TextField
            inputRef={input}
            label={t.pairingKey}
            type="password"
            required
            fullWidth
            autoComplete="new-password"
            disabled={!target || busy}
            slotProps={{ htmlInput: { dir: 'ltr', spellCheck: false } }}
            helperText={t.setupKeyHint}
          />
          <div>
            <Button type="submit" variant="contained" disabled={busy || !target}>
              {t.verifyAndSave}
            </Button>
          </div>
        </form>
      )}
      {busy && <LinearProgress aria-label={t.check} />}
    </Paper>
  );
}
