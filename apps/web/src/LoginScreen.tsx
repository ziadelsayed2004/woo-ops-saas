import './LoginScreen.css';
import { type FormEvent, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { CodzHubBrand } from './CodzHubBrand';
import { ThemeToggle } from './opsTheme';
import { getAdminCopy, translate as tr } from './i18n';
import type { AuthenticatedUser, AdminLocale, AdminDirection } from './AdminWorkspaces';

export function LoginScreen({
  locale,
  direction,
  onAuthenticated,
  message,
}: {
  locale: AdminLocale;
  direction: AdminDirection;
  onAuthenticated: (user: AuthenticatedUser) => void;
  message?: string;
}) {
  const copy = getAdminCopy(locale);
  const [register, setRegister] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accountName, setAccountName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void fetch('/api/v1/auth/setup', { credentials: 'include' })
      .then((response) => response.json())
      .then((body: { registrationOpen: boolean }) => {
        setRegistrationOpen(body.registrationOpen);
        setRegister(body.registrationOpen);
      })
      .catch(() => undefined);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const response = await fetch(register ? '/api/v1/auth/register' : '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(register ? { email, password, accountName } : { email, password }),
      });
      if (!response.ok) {
        const body = (await response.json()) as { error?: { code?: string } };
        throw new Error(body.error?.code ?? 'AUTH_FAILED');
      }
      const body = (await response.json()) as { user: AuthenticatedUser };
      onAuthenticated(body.user);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'AUTH_FAILED');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Box component="main" dir={direction} className="ops-auth">
      <div className="ops-auth__actions">
        <ThemeToggle locale={locale} />
      </div>
      <section className="ops-auth__intro">
        <CodzHubBrand />
        <Typography variant="h3" component="h1" className="ops-auth__title">
          {tr(locale, 'inline.admin.yourUnifiedOrderOperationsWorkspace')}
        </Typography>
        <nav className="ops-auth__site-links" aria-label={tr(locale, 'publicSite.navigation')}>
          <a href="/about">{tr(locale, 'publicSite.about')}</a>
          <a href="/contact">{tr(locale, 'publicSite.contact')}</a>
          <a href="/terms">{tr(locale, 'publicSite.terms')}</a>
        </nav>
      </section>
      <Paper
        component="section"
        aria-labelledby="ops-auth-form-title"
        elevation={0}
        className="ops-auth__card liquid-glass liquid-glass--overlay"
      >
        <Stack component="form" onSubmit={(event) => void submit(event)} className="ops-auth__form">
          <Typography variant="h5" component="h2" id="ops-auth-form-title">
            {register ? copy.register : copy.signIn}
          </Typography>

          {message && <Alert severity="warning">{message}</Alert>}
          {error && (
            <Alert severity="error">
              {error === 'AUTH_REGISTRATION_CLOSED'
                ? tr(locale, 'inline.admin.ownerAccountAlreadyExistsSignInOrRequestAnInvitation')
                : error === 'AUTH_INVALID_INPUT' && register
                  ? tr(locale, 'inline.admin.checkTheEmailAndUseAPasswordOfAtLeast12Characters')
                  : `${copy.signIn}: ${copy.retry}`}
            </Alert>
          )}
          {register && (
            <TextField
              required
              label={copy.accountNameInput}
              value={accountName}
              onChange={(event) => setAccountName(event.target.value)}
            />
          )}
          <TextField
            required
            type="email"
            label={copy.emailInput}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
          />
          <TextField
            required
            type="password"
            label={copy.passwordInput}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={register ? 'new-password' : 'current-password'}
          />
          <Button type="submit" variant="contained" disabled={loading}>
            {loading ? <CircularProgress size={18} aria-label={copy.loading} /> : copy.submit}
          </Button>
          {registrationOpen && (
            <Button type="button" onClick={() => setRegister((value) => !value)}>
              {register ? copy.switchToLogin : copy.switchToRegister}
            </Button>
          )}
        </Stack>
      </Paper>
    </Box>
  );
}
