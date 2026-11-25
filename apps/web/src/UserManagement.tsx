import { useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { ADMIN_AREAS, ADMIN_PERMISSIONS, type AdminPermission } from '@woo-ops/domain';
import { translate as tr } from './i18n';
import './UserManagement.css';

type Member = {
  userId: string;
  email: string;
  displayName?: string;
  role: string;
  status: string;
  permissions?: readonly AdminPermission[] | null;
};
const initialPermissions: AdminPermission[] = ['orders:read', 'catalog:read'];
const randomPassword = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
};

export function UserManagement({
  locale,
  onSessionExpired,
}: {
  locale: 'ar' | 'en';
  onSessionExpired: () => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [permissions, setPermissions] = useState<AdminPermission[]>(initialPermissions);
  const [editing, setEditing] = useState<Member | null>(null);
  const [revoking, setRevoking] = useState<Member | null>(null);
  const [created, setCreated] = useState(false);
  const text = (
    key: Exclude<keyof (typeof import('./locales/en.json'))['userManagement'], 'areas'>,
  ) => tr(locale, `userManagement.${key}`);
  const request = async (path: string, method = 'GET', body?: unknown): Promise<unknown> => {
    const csrf =
      document.cookie
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('woo_ops_csrf='))
        ?.slice('woo_ops_csrf='.length) ?? '';
    const response = await fetch(path, {
      method,
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 401) onSessionExpired();
    if (!response.ok) {
      const result = (await response.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      throw new Error(
        result?.error?.code === 'MEMBER_EMAIL_CONFLICT'
          ? text('emailExists')
          : text('requestFailed'),
      );
    }
    return response.status === 204 ? null : response.json();
  };
  const load = async () => {
    try {
      const body = (await request('/api/v1/members')) as { items: Member[] };
      setMembers(body.items);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text('requestFailed'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const reset = () => {
    setDisplayName('');
    setEmail('');
    setPassword('');
    setShowPassword(false);
    setPermissions(initialPermissions);
    setEditing(null);
  };
  const toggle = (permission: AdminPermission, checked: boolean) => {
    const [area, mode] = permission.split(':');
    setPermissions((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(permission);
        if (mode === 'write') next.add(`${area}:read` as AdminPermission);
      } else {
        next.delete(permission);
        if (mode === 'read') next.delete(`${area}:write` as AdminPermission);
      }
      return [...next];
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    setCreated(false);
    try {
      if (editing)
        await request(`/api/v1/members/${encodeURIComponent(editing.userId)}/access`, 'PATCH', {
          displayName,
          permissions,
        });
      else await request('/api/v1/members', 'POST', { displayName, email, password, permissions });
      reset();
      setCreated(true);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : text('requestFailed'));
    } finally {
      setBusy(false);
    }
  };
  const permissionControls = (
    <Box className="user-management__permissions">
      <Typography component="h3" variant="subtitle1">
        {text('permissions')}
      </Typography>
      <Button size="small" type="button" onClick={() => setPermissions([...ADMIN_PERMISSIONS])}>
        {text('selectAll')}
      </Button>
      <Button size="small" type="button" onClick={() => setPermissions([])}>
        {text('clearAll')}
      </Button>
      <Box className="user-management__permission-grid">
        {ADMIN_AREAS.map((area) => (
          <Paper
            variant="outlined"
            key={area}
            className="user-management__permission"
            role="group"
            aria-label={tr(locale, `userManagement.areas.${area}`)}
          >
            <Typography variant="subtitle2" component="h4">
              {tr(locale, `userManagement.areas.${area}`)}
            </Typography>
            {(['read', 'write'] as const).map((mode) => (
              <FormControlLabel
                key={mode}
                label={text(mode)}
                control={
                  <Checkbox
                    size="small"
                    checked={permissions.includes(`${area}:${mode}`)}
                    onChange={(_event, checked) => toggle(`${area}:${mode}`, checked)}
                  />
                }
              />
            ))}
          </Paper>
        ))}
      </Box>
    </Box>
  );
  return (
    <Stack className="user-management" data-testid="user-management">
      <Typography variant="h4" component="h1">
        {text('title')}
      </Typography>
      <Alert severity="info">{text('help')}</Alert>
      {error && <Alert severity="error">{error}</Alert>}
      {created && <Alert severity="success">{text('saved')}</Alert>}
      <Paper
        component="form"
        variant="outlined"
        onSubmit={(event) => void save(event)}
        className="user-management__form"
      >
        <Typography variant="h6" component="h2">
          {editing ? text('edit') : text('create')}
        </Typography>
        <Box className="user-management__fields">
          <TextField
            required
            label={text('name')}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 120 } }}
          />
          {!editing && (
            <TextField
              required
              type="email"
              label={text('email')}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              slotProps={{ htmlInput: { dir: 'ltr', maxLength: 320 } }}
            />
          )}
          {!editing && (
            <TextField
              required
              type={showPassword ? 'text' : 'password'}
              label={text('password')}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              helperText={text('passwordHint')}
              autoComplete="new-password"
              slotProps={{ htmlInput: { dir: 'ltr', minLength: 12, maxLength: 1024 } }}
            />
          )}
        </Box>
        {!editing && (
          <Stack className="user-management__password-actions">
            <Button
              type="button"
              onClick={() => {
                setPassword(randomPassword());
                setShowPassword(true);
              }}
            >
              {text('generatePassword')}
            </Button>
            <FormControlLabel
              label={text('showPassword')}
              control={
                <Checkbox
                  checked={showPassword}
                  onChange={(_event, checked) => setShowPassword(checked)}
                />
              }
            />
          </Stack>
        )}
        {permissionControls}
        <Stack className="user-management__actions">
          <Button type="submit" variant="contained" disabled={busy || loading}>
            {editing ? text('save') : text('create')}
          </Button>
          {editing && (
            <Button type="button" disabled={busy} onClick={reset}>
              {text('cancel')}
            </Button>
          )}
        </Stack>
      </Paper>
      <TableContainer component={Paper} variant="outlined">
        <Table aria-label={text('title')}>
          <TableHead>
            <TableRow>
              {(['name', 'email', 'role', 'status', 'permissions', 'actions'] as const).map(
                (key) => (
                  <TableCell key={key}>{text(key)}</TableCell>
                ),
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {members.map((member) => (
              <TableRow key={member.userId}>
                <TableCell>{member.displayName || member.email.split('@')[0]}</TableCell>
                <TableCell>
                  <bdi dir="ltr">{member.email}</bdi>
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    color={member.role === 'owner' ? 'secondary' : 'default'}
                    label={
                      member.role === 'owner'
                        ? text('superAdmin')
                        : member.role === 'admin'
                          ? text('admin')
                          : member.role
                    }
                  />
                </TableCell>
                <TableCell>
                  {member.status === 'active' ? text('active') : text('revoked')}
                </TableCell>
                <TableCell>
                  {member.permissions == null || member.role === 'owner' ? (
                    text('allPermissions')
                  ) : (
                    <bdi dir="ltr">
                      {member.permissions.length} / {ADMIN_PERMISSIONS.length}
                    </bdi>
                  )}
                </TableCell>
                <TableCell>
                  {member.role !== 'owner' && member.status === 'active' && (
                    <Stack className="user-management__actions">
                      {member.role === 'admin' && (
                        <Button
                          disabled={busy}
                          onClick={() => {
                            setEditing(member);
                            setDisplayName(member.displayName || member.email.split('@')[0] || '');
                            setPermissions([...(member.permissions ?? ADMIN_PERMISSIONS)]);
                            setPassword('');
                            setCreated(false);
                          }}
                        >
                          {text('edit')}
                        </Button>
                      )}
                      <Button color="error" disabled={busy} onClick={() => setRevoking(member)}>
                        {text('revoke')}
                      </Button>
                    </Stack>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Dialog
        open={revoking !== null}
        onClose={() => {
          if (!busy) setRevoking(null);
        }}
        fullWidth
        className="user-management-dialog"
      >
        <DialogTitle>{text('revoke')}</DialogTitle>
        <DialogContent>
          <Typography>{text('revokeHelp')}</Typography>
          <bdi dir="ltr">{revoking?.email}</bdi>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => setRevoking(null)}>
            {text('cancel')}
          </Button>
          <Button
            color="error"
            disabled={busy}
            onClick={() => {
              if (!revoking) return;
              setBusy(true);
              setError('');
              void request(`/api/v1/members/${encodeURIComponent(revoking.userId)}`, 'DELETE')
                .then(async () => {
                  setRevoking(null);
                  await load();
                })
                .catch((failure: unknown) =>
                  setError(failure instanceof Error ? failure.message : text('requestFailed')),
                )
                .finally(() => setBusy(false));
            }}
          >
            {text('revoke')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
