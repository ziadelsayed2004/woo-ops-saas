import './CrmAudience.css';
import { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  TextField,
} from '@mui/material';
import FilterListOutlined from '@mui/icons-material/FilterListOutlined';
import BookmarkAddOutlined from '@mui/icons-material/BookmarkAddOutlined';
import type { CrmFilter, CrmCustomer } from '@woo-ops/contracts';
import { useCrm, count, dateTime, memberName, money, errorCopy, type Results } from './CrmState';

export function CrmFilters({
  form,
  setForm,
  pending,
  segmentId,
  apply,
  changed,
}: {
  form: CrmFilter;
  setForm: (draft: CrmFilter) => void;
  pending: boolean;
  segmentId: string;
  apply: (filter: CrmFilter, id?: string) => void;
  changed: () => void;
}) {
  const { t, request, segments, members, userId, canWrite, onPlans } = useCrm();
  const [advanced, toggle] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const current = segments.find((s) => s.id === segmentId);
  const invalid = Boolean(form.from && form.to && form.from > form.to);
  const active = Object.keys(form).filter((k) => !['search', 'segment', 'sort'].includes(k)).length;
  function update(key: keyof CrmFilter, value: string) {
    const next = { ...form };
    if (value) Object.assign(next, { [key]: value });
    else delete next[key];
    setForm(next);
  }
  const text = (key: keyof CrmFilter, label: string) => (
    <TextField
      size="small"
      key={key}
      label={label}
      value={form[key] ?? ''}
      onChange={(e) => update(key, e.target.value)}
      slotProps={{ htmlInput: { maxLength: 160, name: key } }}
    />
  );
  const select = (key: keyof CrmFilter, label: string, options: Record<string, string>) => (
    <TextField
      size="small"
      select
      key={key}
      label={label}
      value={form[key] ?? ''}
      onChange={(e) => update(key, e.target.value)}
    >
      {key !== 'sort' && <MenuItem value="">{t.all}</MenuItem>}
      {Object.entries(options).map(([value, label]) => (
        <MenuItem value={value} key={value}>
          {label}
        </MenuItem>
      ))}
    </TextField>
  );
  async function commit() {
    setSaving(true);
    setError('');
    try {
      if (modal === 'save') {
        const saved = await request<{ id: string; filter: CrmFilter }>('segments', {
          body: { name: name.trim(), filter: form },
        });
        apply(saved.filter, saved.id);
      } else if (current)
        await request('segments/' + encodeURIComponent(current.id), { method: 'DELETE' });
      setModal(null);
      changed();
    } catch (e) {
      setError(errorCopy(t, e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Paper variant="outlined" className="crm-card">
      <form
        className="crm-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) apply(form, pending ? '' : segmentId);
        }}
      >
        <div className="crm-filter-grid">
          <TextField
            size="small"
            label={t.search}
            value={form.search ?? ''}
            onChange={(e) => update('search', e.target.value)}
            slotProps={{ htmlInput: { maxLength: 160, 'data-testid': 'crm-search' } }}
          />
          {select('segment', t.segment, t.segments)}
          {select('sort', t.sort, {
            recent: t.recent,
            spend: t.spend,
            due: t.due,
            orders: t.orders,
          })}
          <Button
            data-testid="crm-filter"
            variant="outlined"
            startIcon={<FilterListOutlined />}
            aria-expanded={advanced}
            aria-controls="crm-advanced"
            onClick={() => toggle(!advanced)}
          >
            {t.filters}
            {active ? ' (' + count(active) + ')' : ''}
          </Button>
        </div>
        <div id="crm-advanced" hidden={!advanced}>
          <div className="crm-stack crm-subtle">
            <h3>{t.booksEducation}</h3>
            <div className="crm-filter-grid">
              {text('bought', t.bought + ' / SKU')}
              {text('missing', t.missing + ' / SKU')}
              {text('restocked', t.restocked)}
              {text('teacher', t.teacher)}
              {text('subject', t.subject)}
              {text('grade', t.grade)}
              {text('tag', t.tag)}
              {text('governorate', t.governorate)}
            </div>
            <p className="crm-info">{t.targetingHint}</p>
            <h3>{t.contacts}</h3>
            <div className="crm-filter-grid">
              {select('assigneeId', t.assigned, {
                unassigned: t.unassigned,
                ...Object.fromEntries(members.map((m) => [m.id, m.name])),
              })}
              {select('due', t.due, { overdue: t.overdue, scheduled: t.scheduled, none: t.none })}
              {select('source', t.source, { woo: t.woo, manual: t.manual })}
              {select('contact', t.contact, { allowed: t.allowed, optedOut: t.optedOut })}
            </div>
            <h3>{t.period}</h3>
            <div className="crm-grid">
              {(['from', 'to'] as const).map((k) => (
                <TextField
                  size="small"
                  key={k}
                  type="date"
                  label={t[k]}
                  error={invalid}
                  slotProps={{ inputLabel: { shrink: true } }}
                  value={form[k] ?? ''}
                  onChange={(e) => update(k, e.target.value)}
                />
              ))}
            </div>
            <p className="crm-info">{t.datesHint}</p>
          </div>
        </div>
        {invalid && <Alert severity="warning">{t.badRange}</Alert>}
        {pending && !invalid && (
          <p className="crm-info" role="status">
            {t.pendingFilters}
          </p>
        )}
        <div className="crm-row">
          <div className="crm-actions">
            {segments.length > 0 && (
              <TextField
                size="small"
                select
                label={t.savedSegments}
                className="crm-saved"
                value={current?.id ?? ''}
                onChange={(e) => {
                  const item = segments.find((s) => s.id === e.target.value);
                  if (item) apply(item.filter, item.id);
                }}
              >
                {segments.map((s) => (
                  <MenuItem key={s.id} value={s.id}>
                    {s.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {current && canWrite && (
              <Button
                color="error"
                onClick={() => {
                  setModal('delete');
                  setError('');
                }}
              >
                {t.delete}
              </Button>
            )}
            {canWrite && (
              <Button
                data-testid="crm-save-segment"
                disabled={invalid}
                onClick={() => {
                  if (onPlans) return onPlans();
                  setName(current?.name ?? '');
                  setModal('save');
                  setError('');
                }}
                startIcon={<BookmarkAddOutlined />}
              >
                {t.addSegment}
              </Button>
            )}
            <Button
              disabled={invalid}
              onClick={() => apply({ ...form, assigneeId: userId, sort: 'due' })}
            >
              {t.mine}
            </Button>
          </div>
          <div className="crm-actions">
            <Button
              onClick={() => {
                apply({});
              }}
            >
              {t.reset}
            </Button>
            <Button variant="contained" type="submit" disabled={invalid}>
              {t.apply}
            </Button>
          </div>
        </div>
      </form>
      {modal && (
        <Dialog open className="crm-dialog plus-dialog" onClose={() => !saving && setModal(null)}>
          <DialogTitle>{modal === 'save' ? t.addSegment : t.confirm}</DialogTitle>
          <DialogContent>
            <div className="crm-stack">
              {modal === 'save' ? (
                <TextField
                  autoFocus
                  required
                  label={t.segmentTitle}
                  helperText={t.replaceHint}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  slotProps={{ htmlInput: { maxLength: 80 } }}
                />
              ) : (
                <strong>{current?.name}</strong>
              )}
              {error && <Alert severity="error">{error}</Alert>}
            </div>
          </DialogContent>
          <DialogActions>
            <Button disabled={saving} onClick={() => setModal(null)}>
              {t.cancel}
            </Button>
            <Button
              disabled={saving || (modal === 'save' && !name.trim())}
              variant="contained"
              color={modal === 'save' ? 'primary' : 'error'}
              onClick={commit}
            >
              {modal === 'save' ? t.save : t.delete}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Paper>
  );
}

export function CrmSegments({ customer }: { customer: CrmCustomer }) {
  const { t } = useCrm();
  return (
    <div className="crm-tags">
      {customer.segments.map((k) => (
        <span key={k} data-kind={k} className="crm-tag">
          {t.segments[k]}
        </span>
      ))}
      {customer.profile.optedOut && (
        <span className="crm-tag" data-kind="review">
          {t.optedOut}
        </span>
      )}
    </div>
  );
}

export function CrmDirectory({
  results,
  page,
  next,
  previous,
  selected,
  setSelected,
}: {
  results: Results;
  page: number;
  next: (cursor: string) => void;
  previous: () => void;
  selected: string[];
  setSelected: (keys: string[]) => void;
}) {
  const { t, locale, canExport, members, openProfile } = useCrm();
  const keys = new Set(selected);
  const available = results.items.filter((i) => !i.profile.optedOut).map((i) => i.key);
  const chosen = available.filter((id) => keys.has(id)).length;
  const [limit, setLimit] = useState(false);
  function check(ids: string[], on: boolean) {
    ids.forEach((id) => (on ? keys.add(id) : keys.delete(id)));
    setLimit(keys.size > 10000);
    if (keys.size <= 10000) setSelected([...keys]);
  }
  return (
    <Paper variant="outlined" className="crm-card">
      <div className="crm-row">
        <div className="crm-actions">
          {canExport && (
            <Checkbox
              size="small"
              checked={chosen > 0 && chosen === available.length}
              indeterminate={chosen > 0 && chosen < available.length}
              disabled={!available.length}
              slotProps={{ input: { 'aria-label': t.selectPage } }}
              onChange={(e) => check(available, e.target.checked)}
            />
          )}
          <h2>
            {t.audience} · <span className="crm-figure">{count(results.total)}</span>
          </h2>
        </div>
        {selected.length > 0 && (
          <div className="crm-actions">
            <strong>
              {t.selected} · {count(selected.length)}
            </strong>
            <Button
              onClick={() => {
                setSelected([]);
                setLimit(false);
              }}
            >
              {t.clear}
            </Button>
          </div>
        )}
      </div>
      {limit && <Alert severity="warning">{t.selectionLimit}</Alert>}
      {!results.items.length && <p className="crm-info">{t.noResults}</p>}
      {!!results.items.length && (
        <div className="crm-directory">
          <div className="crm-dir-row crm-dir-head" aria-hidden="true">
            <span>{t.customer}</span>
            <span>{t.segment}</span>
            <span>{t.lifetime}</span>
            <span>{t.last}</span>
            <span>{t.follow}</span>
          </div>
          {results.items.map((c) => {
            const name = c.name || c.phone || c.email || t.profile;
            const due = c.profile.nextAt;
            return (
              <article className="crm-dir-row" key={c.key}>
                <div className="crm-dir-person">
                  {canExport && (
                    <Checkbox
                      size="small"
                      checked={keys.has(c.key)}
                      disabled={c.profile.optedOut}
                      slotProps={{ input: { 'aria-label': name } }}
                      onChange={(e) => check([c.key], e.target.checked)}
                    />
                  )}
                  <div>
                    <button
                      type="button"
                      className="crm-link"
                      data-testid="crm-profile"
                      onClick={() => openProfile(c.key)}
                    >
                      <bdi>{name}</bdi>
                    </button>
                    <div className="crm-info">
                      <bdi dir="ltr">{c.phone || c.email}</bdi>
                    </div>
                    {c.governorate && <div className="crm-info">{c.governorate}</div>}
                  </div>
                </div>
                <CrmSegments customer={c} />
                <div>
                  <div className="crm-dir-label">{t.lifetime}</div>
                  <strong>
                    <bdi dir="ltr">{money(c.spentMinor, c.currency)}</bdi>
                  </strong>
                  <div className="crm-info">
                    {t.purchases} · {count(c.purchaseCount)}
                  </div>
                </div>
                <div>
                  <div className="crm-dir-label">{t.last}</div>
                  <span className="crm-figure">
                    {c.lastPurchase ? dateTime(c.lastPurchase, locale) : '—'}
                  </span>
                  {c.daysSince !== null && (
                    <div className="crm-info">{t.ago(count(c.daysSince))}</div>
                  )}
                </div>
                <div className="crm-dir-next">
                  <div className="crm-dir-label">{t.follow}</div>
                  {memberName(members, c.profile.assigneeId, t)}
                  <div
                    className={
                      due && Date.parse(due) < Date.now() ? 'crm-info crm-warning' : 'crm-info'
                    }
                  >
                    {due ? dateTime(due, locale) : t.none}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {(page > 1 || results.nextCursor) && (
        <div className="crm-row">
          <Button disabled={page === 1} onClick={previous}>
            {t.previous}
          </Button>
          <bdi>{count(page)}</bdi>
          <Button
            disabled={!results.nextCursor}
            onClick={() => results.nextCursor && next(results.nextCursor)}
          >
            {t.next}
          </Button>
        </div>
      )}
    </Paper>
  );
}
