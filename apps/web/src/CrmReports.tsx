import './CrmReports.css';
import { useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  TextField,
} from '@mui/material';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import MonetizationOnOutlined from '@mui/icons-material/MonetizationOnOutlined';
import SupportAgentOutlined from '@mui/icons-material/SupportAgentOutlined';
import EventBusyOutlined from '@mui/icons-material/EventBusyOutlined';
import {
  crmSettingsSchema,
  type CrmPeriod,
  type CrmAnalytics,
  type CrmSettings,
} from '@woo-ops/contracts';
import { useCrm, count, amount, money, memberName, errorCopy } from './CrmState';

const ratio = (n: number, total: number) => (total ? ((n * 100) / total).toFixed(1) + '%' : '—');

export function CrmMetrics({
  analytics: a,
  total,
  showOverdue,
}: {
  analytics: CrmAnalytics;
  total: number;
  showOverdue: () => void;
}) {
  const { t } = useCrm();
  return (
    <div className="crm-metrics">
      <div>
        <span>
          <GroupsOutlined fontSize="small" />
          {t.results}
        </span>
        <strong>{count(total)}</strong>
      </div>
      <div>
        <span>
          <MonetizationOnOutlined fontSize="small" />
          {t.sales}
        </span>
        <strong>
          <bdi dir="ltr">{money(a.current.salesMinor, a.currency)}</bdi>
        </strong>
      </div>
      <div>
        <span>
          <SupportAgentOutlined fontSize="small" />
          {t.recovered}
        </span>
        <strong>
          <bdi dir="ltr">{money(a.current.recoveredMinor, a.currency)}</bdi>
        </strong>
      </div>
      <button type="button" onClick={showOverdue}>
        <span>
          <EventBusyOutlined fontSize="small" />
          {t.overdue}
        </span>
        <strong className={a.overdue ? 'crm-warning' : ''}>{count(a.overdue)}</strong>
      </button>
    </div>
  );
}

export function CrmAnalyticsView({ analytics: a }: { analytics: CrmAnalytics }) {
  const { t, members, openProfile, settings } = useCrm();
  const rows: [string, (p: CrmPeriod) => string][] = [
    [t.buyers, (p) => count(p.buyers)],
    [t.newCustomers, (p) => count(p.newCustomers)],
    [t.returning, (p) => count(p.returning)],
    [t.repeat, (p) => ratio(p.returning, p.buyers)],
    [t.sales, (p) => money(p.salesMinor, a.currency)],
    [t.recovered, (p) => money(p.recoveredMinor, a.currency)],
  ];
  return (
    <div className="crm-grid">
      <Paper variant="outlined" className="crm-card">
        <h2>{t.report}</h2>
        <p className="crm-info">{a.previous ? t.comparison : t.compareHint}</p>
        <div className="plus-table" tabIndex={0} role="region" aria-label={t.report}>
          <table>
            <thead>
              <tr>
                <th>{t.measure}</th>
                <th>{t.current}</th>
                {a.previous && <th>{t.prior}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>
                    <bdi dir="ltr">{value(a.current)}</bdi>
                  </td>
                  {a.previous && (
                    <td>
                      <bdi dir="ltr">{value(a.previous)}</bdi>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Paper>
      <Paper variant="outlined" className="crm-card">
        <h2>{t.staff}</h2>
        <p className="crm-info">{t.attribution(settings.conversionDays)}</p>
        {a.staff.length ? (
          <div className="plus-table" tabIndex={0} role="region" aria-label={t.staff}>
            <table>
              <thead>
                <tr>
                  <th>{t.staffName}</th>
                  <th>{t.interactions}</th>
                  <th>{t.converted}</th>
                  <th>{t.rate}</th>
                  <th>{t.recovered}</th>
                </tr>
              </thead>
              <tbody>
                {a.staff.map((s) => (
                  <tr key={s.id}>
                    <td>{memberName(members, s.id, t)}</td>
                    <td>{count(s.contacts)}</td>
                    <td>{count(s.converted)}</td>
                    <td>
                      <bdi dir="ltr">{ratio(s.converted, s.contacts)}</bdi>
                    </td>
                    <td>
                      <bdi dir="ltr">{money(s.recoveredMinor, a.currency)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="crm-info">{t.noResults}</p>
        )}
      </Paper>
      <Paper variant="outlined" className="crm-card">
        <h2>
          {t.spend} · {t.lifetime}
        </h2>
        {a.top.length ? (
          <ol className="plus-rows">
            {a.top.map((c, i) => (
              <li key={c.key} className="crm-row">
                <button type="button" className="crm-link" onClick={() => openProfile(c.key)}>
                  {count(i + 1)} · <bdi>{c.name || t.profile}</bdi>
                </button>
                <bdi dir="ltr">{money(c.spentMinor, a.currency)}</bdi>
              </li>
            ))}
          </ol>
        ) : (
          <p className="crm-info">{t.noResults}</p>
        )}
      </Paper>
      <Paper variant="outlined" className="crm-card">
        <h2>{t.byGovernorate}</h2>
        {a.governorates.length ? (
          <ul className="plus-rows crm-provinces">
            {a.governorates.map((g) => (
              <li key={g.name}>
                <div className="crm-row">
                  <bdi>{g.name}</bdi>
                  <strong>{count(g.count)}</strong>
                </div>
                <progress value={g.count} max={a.governorates[0]?.count ?? 1} aria-label={g.name} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="crm-info">{t.noResults}</p>
        )}
      </Paper>
    </div>
  );
}

// Keep monetary input decimal while editing and submit exact minor units.
function minor(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/u.test(value)) return '';
  const [whole, fraction = ''] = value.split('.');
  return (whole + fraction.padEnd(2, '0')).replace(/^0+/u, '');
}
const rules = {
  vipMinor: [0.01, 9999999999999.99],
  loyalOrders: [2, 10000],
  newDays: [1, 3650],
  inactiveDays: [1, 3650],
  recoveryDays: [0, 3650],
  reviewCount: [1, 10000],
  conversionDays: [1, 365],
  pointCostMinor: [0.01, 99999999999.99],
} satisfies Record<Exclude<keyof CrmSettings, 'template' | 'currency'>, [number, number]>;
export function CrmSettingsDialog({ close, changed }: { close: () => void; changed: () => void }) {
  const { t, request, settings } = useCrm();
  const [draft, setDraft] = useState<Record<keyof CrmSettings, string>>(() => ({
    ...(Object.fromEntries(
      Object.entries(settings).map(([key, value]) => [key, String(value)]),
    ) as Record<keyof CrmSettings, string>),
    vipMinor: amount(settings.vipMinor).replaceAll(',', ''),
    pointCostMinor: amount(settings.pointCostMinor).replaceAll(',', ''),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    const parsed = crmSettingsSchema.safeParse({
      ...draft,
      ...Object.fromEntries(
        Object.keys(rules).map((k) => {
          const raw = draft[k as keyof typeof rules];
          return [k, k.endsWith('Minor') ? minor(raw) : Number(raw)];
        }),
      ),
    });
    if (!parsed.success) {
      setError(t.errors.CRM_INVALID);
      return;
    }
    setBusy(true);
    try {
      await request('settings', { method: 'PUT', body: parsed.data });
      close();
      changed();
    } catch (e) {
      setError(errorCopy(t, e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onClose={() => !busy && close()}
      className="crm-dialog plus-dialog plus-dialog-wide"
    >
      <DialogTitle>{t.settings}</DialogTitle>
      <DialogContent>
        <form
          id="crm-settings"
          className="crm-grid"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void save();
          }}
        >
          <p className="crm-info crm-wide">{t.configHint}</p>
          <TextField
            size="small"
            label={t.currency}
            disabled={busy}
            required
            value={draft.currency}
            onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })}
            slotProps={{ htmlInput: { maxLength: 3, pattern: '[A-Z]{3}' } }}
          />
          {(Object.keys(rules) as (keyof typeof rules)[]).map((key) => {
            const [min, max] = rules[key];
            return (
              <TextField
                key={key}
                disabled={busy}
                label={t[key] + (key.endsWith('Minor') ? ' · ' + draft.currency : '')}
                required
                type="number"
                size="small"
                helperText={key === 'recoveryDays' ? t.noLimit : ''}
                slotProps={{
                  htmlInput: { name: key, min, max, step: key.endsWith('Minor') ? 0.01 : 1 },
                }}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            );
          })}
          <TextField
            className="crm-wide"
            multiline
            required
            minRows={2}
            maxRows={6}
            label={t.template}
            disabled={busy}
            value={draft.template}
            helperText={t.templateHint}
            onChange={(e) => setDraft({ ...draft, template: e.target.value })}
            slotProps={{ htmlInput: { maxLength: 1000 } }}
          />
        </form>
      </DialogContent>
      {error && <Alert severity="error">{error}</Alert>}
      <DialogActions>
        <Button disabled={busy} onClick={close}>
          {t.close}
        </Button>
        <Button variant="contained" disabled={busy} form="crm-settings" type="submit">
          {t.save}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
