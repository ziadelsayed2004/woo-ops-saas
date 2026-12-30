import './CrmProfileDialog.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Tab,
  Tabs,
  TextField,
} from '@mui/material';
import WhatsApp from '@mui/icons-material/WhatsApp';
import {
  crmPhone,
  crmMessage,
  type CrmCustomer,
  type CrmProfile,
  type CrmDetail,
  type CrmUpdate,
} from '@woo-ops/contracts';
import { manualStatusLabel } from './manualOrderStatus';
import { useCrm, useCrmQuery, count, dateTime, memberName, money, errorCopy } from './CrmState';
import { CrmSegments } from './CrmAudience';

export function CrmProfileDialog({
  customerKey,
  close,
}: {
  customerKey: string;
  close: () => void;
}) {
  const { request, t } = useCrm();
  const path = 'customers/' + encodeURIComponent(customerKey);
  const detail = useCrmQuery<CrmDetail>(request, path);
  return detail.data ? (
    <Editor initial={detail.data} path={path} close={close} reload={detail.reload} />
  ) : (
    <Dialog open onClose={close} className="crm-dialog plus-dialog">
      <DialogTitle>{t.profile}</DialogTitle>
      <DialogContent>
        {detail.error ? (
          <Alert severity="error" action={<Button onClick={detail.reload}>{t.retry}</Button>}>
            {errorCopy(t, detail.error)}
          </Alert>
        ) : (
          <LinearProgress aria-label={t.loading} />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{t.close}</Button>
      </DialogActions>
    </Dialog>
  );
}

function Summary({ detail }: { detail: CrmDetail }) {
  const { t, locale, members } = useCrm();
  const { customer: c } = detail;
  const totals = detail.totals.length ? detail.totals : [c];
  return (
    <div className="crm-stack">
      <CrmSegments customer={c} />
      {totals.map((row) => (
        <div key={row.currency} className="crm-profile-metrics">
          <div>
            <div className="crm-info">{t.lifetime}</div>
            <bdi dir="ltr">{money(row.spentMinor, row.currency)}</bdi>
          </div>
          <div>
            <div className="crm-info">{t.purchases}</div>
            {count(row.purchaseCount)}
          </div>
          <div>
            <div className="crm-info">{t.average}</div>
            <bdi dir="ltr">{money(row.averageMinor, row.currency)}</bdi>
          </div>
        </div>
      ))}
      <div className="crm-grid crm-subtle">
        <div>
          <div className="crm-info">{t.phones}</div>
          {detail.phones.map((phone) => (
            <div key={phone}>
              <bdi dir="ltr">{phone}</bdi>
            </div>
          ))}
          <bdi dir="ltr">{c.email}</bdi>
        </div>
        <div>
          <div className="crm-info">{t.addresses}</div>
          {detail.addresses.join(' · ') || c.governorate || '—'}
        </div>
        <div>
          <div className="crm-info">{t.last}</div>
          {c.lastPurchase ? dateTime(c.lastPurchase, locale) : '—'}{' '}
          {c.daysSince !== null && ' · ' + t.ago(count(c.daysSince))}
        </div>
        <div>
          <div className="crm-info">
            {t.assigned} · {t.due}
          </div>
          {memberName(members, c.profile.assigneeId, t)} ·{' '}
          {c.profile.nextAt ? dateTime(c.profile.nextAt, locale) : t.none}
        </div>
        {!!c.profile.tags.length && (
          <div className="crm-tags crm-wide">
            {c.profile.tags.map((tag) => (
              <span className="crm-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
      <h3>
        {t.books} · {count(c.books.length)}
      </h3>
      {!!c.books.length && (
        <ul className="plus-rows">
          {c.books.map((book) => (
            <li key={book}>{book}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Timeline({ detail, close }: { detail: CrmDetail; close: () => void }) {
  const { t, locale, onOpenOrder } = useCrm();
  const [opening, setOpening] = useState(false);
  const [failedId, setFailedId] = useState<string>();
  async function showOrder(id: string) {
    if (!onOpenOrder || opening) return;
    setOpening(true);
    setFailedId(undefined);
    try {
      await onOpenOrder(id);
      close();
    } catch {
      setFailedId(id);
    } finally {
      setOpening(false);
    }
  }
  const rows = useMemo(
    () =>
      [
        ...detail.orders.map((order) => ({ date: order.date, order })),
        ...detail.events.map((event) => ({ date: event.createdAt, event })),
      ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
    [detail],
  );
  return (
    <ol className="crm-timeline plus-rows">
      {rows.map((item) => {
        if ('order' in item) {
          const o = item.order;
          const manual = o.source === 'manual';
          const label = (
            <>
              {manual ? t.manual : t.woo} <bdi>#{o.number}</bdi>
            </>
          );
          return (
            <li key={'order-' + o.id}>
              <div className="crm-row">
                {onOpenOrder ? (
                  <button
                    className="crm-link"
                    type="button"
                    disabled={opening}
                    onClick={() => void showOrder(o.id)}
                  >
                    {label}
                  </button>
                ) : (
                  <span>{label}</span>
                )}
                <bdi dir="ltr">{money(o.totalMinor, o.currency)}</bdi>
              </div>
              <p className="crm-info">
                {dateTime(o.date, locale)} ·{' '}
                {manual ? manualStatusLabel(o.status, locale) : o.status}
              </p>
              {failedId === o.id && <Alert severity="error">{t.error}</Alert>}
              <p>{o.books.join(' · ')}</p>
            </li>
          );
        }
        const a = item.event;
        return (
          <li key={'event-' + a.id}>
            <div className="crm-row">
              <strong>
                {Object.hasOwn(t.actions, a.kind) ? t.actions[a.kind as CrmUpdate['kind']] : a.kind}
              </strong>
              {a.outcome}
            </div>
            <p className="crm-info">
              {dateTime(a.createdAt, locale)} · {a.actorName}
            </p>
            {!!a.points && (
              <bdi>
                {count(a.points)} {t.points}
              </bdi>
            )}
            {a.body && <p className="crm-memo">{a.body}</p>}
          </li>
        );
      })}
    </ol>
  );
}

function localTime(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function education({ grade, track, subjects, teachers, guardian }: CrmProfile) {
  return { grade, track, subjects, teachers, guardian };
}

function Editor({
  initial,
  path,
  close,
  reload,
}: {
  initial: CrmDetail;
  path: string;
  close: () => void;
  reload: () => void;
}) {
  const { t, userId, members, canWrite, canManage, request, refresh, settings } = useCrm();
  const [detail, setDetail] = useState(initial);
  const { customer: c, suggestions } = detail;
  const [tab, tabTo] = useState<'summary' | 'timeline' | 'follow' | 'education' | 'loyalty'>(
    'summary',
  );
  const [profile, setProfile] = useState(c.profile);
  const [tags, setTags] = useState(c.profile.tags.join(', '));
  const [kind, setKind] = useState<Exclude<CrmUpdate['kind'], 'redeem'>>('update');
  const [outcome, setOutcome] = useState('');
  const [body, setBody] = useState('');
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<{ payload: string; id: string }>();
  const owner = c.profile.assigneeId;
  const editable = canWrite && (canManage || !owner || owner === userId);
  const claim = editable && owner !== userId;
  const canContact =
    editable && !claim && profile.assigneeId === userId && !profile.optedOut && !c.profile.optedOut;
  const contact = kind === 'whatsapp' || kind === 'call';
  const displaySave = editable && tab !== 'summary' && tab !== 'timeline';
  const tagList = Array.from(
    new Set(
      tags
        .split(/[,،]/u)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  const badTags = tagList.length > 25 || tagList.some((tag) => tag.length > 60);
  const invalidPoints =
    !Number.isSafeInteger(Number(points)) || Number(points) < 1 || Number(points) > c.points;
  const invalid =
    tab === 'loyalty'
      ? invalidPoints
      : tab === 'follow' &&
        (badTags ||
          (kind === 'note' && !body.trim()) ||
          (contact && (!canContact || !outcome.trim())));
  function update(fields: Partial<CrmProfile>) {
    setProfile((prev) => ({ ...prev, ...fields }));
    setSaved(false);
  }
  async function save() {
    if (busy || !displaySave || invalid) return;
    const data: Omit<CrmUpdate, 'requestId'> = {
      revision: c.revision,
      profile:
        tab === 'loyalty'
          ? c.profile
          : tab === 'education'
            ? { ...c.profile, ...education(profile) }
            : { ...profile, ...education(c.profile), tags: tagList },
      ...(tab === 'loyalty'
        ? { kind: 'redeem' as const, points: Number(points), body: reason }
        : tab === 'follow'
          ? { kind, body, ...(contact ? { outcome } : {}) }
          : { kind: 'update' as const }),
    };
    const payload = JSON.stringify(data);
    const id = retry?.payload === payload ? retry.id : crypto.randomUUID();
    setRetry({ payload, id });
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const updated = await request<CrmDetail>(path, { body: { ...data, requestId: id } });
      setDetail(updated);
      if (tab === 'education') {
        setProfile((draft) => ({ ...draft, ...education(updated.customer.profile) }));
      }
      if (tab === 'follow') {
        setProfile((draft) => ({ ...updated.customer.profile, ...education(draft) }));
        setTags(updated.customer.profile.tags.join(', '));
        setKind('update');
        setBody('');
        setOutcome('');
      }
      if (tab === 'loyalty') {
        setPoints('');
        setReason('');
      }
      setSaved(true);
      setRetry(undefined);
      refresh();
    } catch (e) {
      setError(errorCopy(t, e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      className="crm-dialog plus-dialog plus-dialog-wide"
      onClose={() => !busy && close()}
      aria-labelledby="crm-dialog-profile"
    >
      <DialogTitle id="crm-dialog-profile">
        {t.profile} · <bdi>{c.name || c.phone || c.email}</bdi>
      </DialogTitle>
      <Tabs
        className="crm-tabs crm-profile-tabs"
        variant="scrollable"
        allowScrollButtonsMobile
        scrollButtons="auto"
        value={tab}
        aria-label={t.profile}
        onChange={(_, v: typeof tab) => {
          tabTo(v);
          setSaved(false);
          setError('');
        }}
      >
        {(['summary', 'timeline', 'follow', 'education', 'loyalty'] as const).map((v) => (
          <Tab
            key={v}
            disabled={busy}
            value={v}
            label={v === 'timeline' ? t.timeline + ' (' + count(c.orderCount) + ')' : t[v]}
          />
        ))}
      </Tabs>
      <DialogContent key={tab}>
        <div className="crm-stack">
          {tab === 'summary' && <Summary detail={detail} />}
          {tab === 'timeline' && <Timeline detail={detail} close={close} />}
          {tab === 'education' && (
            <>
              {(suggestions.grade || suggestions.teachers || suggestions.subjects) && (
                <div className="crm-stack crm-subtle">
                  <div>
                    <strong>{t.suggestions}</strong>
                    <p className="crm-info">{t.suggestHint}</p>
                  </div>
                  <p>
                    {[suggestions.grade, suggestions.subjects, suggestions.teachers]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {editable && (
                    <Button
                      variant="outlined"
                      disabled={busy}
                      onClick={() =>
                        update({
                          grade: profile.grade || suggestions.grade.slice(0, 160),
                          subjects: profile.subjects || suggestions.subjects.slice(0, 160),
                          teachers: profile.teachers || suggestions.teachers.slice(0, 160),
                        })
                      }
                    >
                      {t.fill}
                    </Button>
                  )}
                </div>
              )}
              <div className="crm-grid">
                {(['grade', 'track', 'subjects', 'teachers', 'guardian'] as const).map((k) => (
                  <TextField
                    size="small"
                    disabled={!editable || busy}
                    key={k}
                    label={t[k]}
                    value={profile[k]}
                    onChange={(e) => update({ [k]: e.target.value })}
                    slotProps={{ htmlInput: { maxLength: 160 } }}
                  />
                ))}
              </div>
            </>
          )}
          {tab === 'loyalty' && (
            <>
              <div className="crm-subtle crm-row">
                <strong>
                  {t.balance} · {count(c.points)}
                </strong>
                <span className="crm-info">
                  {t.pointCostMinor} ·{' '}
                  <bdi dir="ltr">{money(settings.pointCostMinor, settings.currency)}</bdi>
                </span>
              </div>
              {editable && (
                <>
                  <p className="crm-info">{t.redeemHint}</p>
                  <TextField
                    size="small"
                    type="number"
                    required
                    label={t.amount}
                    value={points}
                    error={!!points && invalidPoints}
                    disabled={busy || c.points <= 0}
                    slotProps={{ htmlInput: { min: 1, max: c.points, step: 1 } }}
                    onChange={(e) => {
                      setPoints(e.target.value);
                      setSaved(false);
                    }}
                  />
                  <TextField
                    size="small"
                    label={t.body}
                    disabled={busy}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    slotProps={{ htmlInput: { maxLength: 2000 } }}
                  />
                </>
              )}
            </>
          )}

          {tab === 'follow' && (
            <>
              <div className="crm-grid">
                <TextField
                  size="small"
                  select
                  disabled={!editable || busy}
                  label={t.assigned}
                  value={profile.assigneeId ?? ''}
                  onChange={(e) => update({ assigneeId: e.target.value || null })}
                >
                  <MenuItem value="">{t.unassigned}</MenuItem>
                  {members
                    .filter((m) => canManage || m.id === userId || m.id === owner)
                    .map((m) => (
                      <MenuItem key={m.id} value={m.id}>
                        {m.name}
                      </MenuItem>
                    ))}
                </TextField>
                <TextField
                  size="small"
                  disabled={!editable || busy}
                  type="datetime-local"
                  label={t.due}
                  value={localTime(profile.nextAt)}
                  slotProps={{ inputLabel: { shrink: true } }}
                  onChange={(e) =>
                    update({
                      nextAt: e.target.value ? new Date(e.target.value).toISOString() : null,
                    })
                  }
                />
                <TextField
                  className="crm-wide"
                  size="small"
                  label={t.tags}
                  disabled={!editable || busy}
                  value={tags}
                  error={badTags}
                  helperText={t.tagsHint}
                  onChange={(e) => {
                    setTags(e.target.value);
                    setSaved(false);
                  }}
                />
              </div>
              {claim && profile.assigneeId !== userId && (
                <div className="crm-row">
                  <p className="crm-info">{t.ownerHint}</p>
                  <Button disabled={busy} onClick={() => update({ assigneeId: userId })}>
                    {t.own}
                  </Button>
                </div>
              )}
              <div className="crm-subtle">
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={profile.optedOut}
                      disabled={!editable || busy || (c.profile.optedOut && !canManage)}
                      onChange={(e) => {
                        update({ optedOut: e.target.checked });
                        if (e.target.checked && contact) setKind('update');
                      }}
                    />
                  }
                  label={t.optedOut}
                />
                <p className="crm-info">
                  {t.optHint} {c.profile.optedOut && !canManage && t.adminHint}
                </p>
              </div>
              {editable && (
                <>
                  <div className="crm-grid">
                    <TextField
                      size="small"
                      select
                      disabled={busy}
                      label={t.action}
                      value={kind}
                      onChange={(e) => {
                        setKind(e.target.value as typeof kind);
                        setSaved(false);
                      }}
                    >
                      {(['update', 'note', 'call', 'whatsapp'] as const).map((k) => (
                        <MenuItem
                          key={k}
                          value={k}
                          disabled={(k === 'call' || k === 'whatsapp') && !canContact}
                        >
                          {t.actions[k]}
                        </MenuItem>
                      ))}
                    </TextField>
                    {contact && (
                      <TextField
                        size="small"
                        required
                        disabled={busy}
                        label={t.outcome}
                        value={outcome}
                        onChange={(e) => setOutcome(e.target.value)}
                        slotProps={{ htmlInput: { maxLength: 120 } }}
                      />
                    )}
                    <TextField
                      className="crm-wide"
                      multiline
                      minRows={2}
                      maxRows={6}
                      required={kind === 'note'}
                      disabled={busy}
                      label={t.body}
                      value={body}
                      onChange={(e) => {
                        setBody(e.target.value);
                        setSaved(false);
                      }}
                      slotProps={{ htmlInput: { maxLength: 2000 } }}
                    />
                  </div>
                  {canContact && (
                    <WhatsAppHandoff
                      customer={c}
                      path={path}
                      disabled={busy}
                      choose={() => setKind('whatsapp')}
                    />
                  )}
                </>
              )}
            </>
          )}
          {!editable && owner && owner !== userId && tab !== 'summary' && tab !== 'timeline' && (
            <Alert severity="info">{t.errors.CRM_ASSIGNED}</Alert>
          )}
        </div>
      </DialogContent>
      {error && (
        <Alert severity="error" action={<Button onClick={reload}>{t.refresh}</Button>}>
          {error}
        </Alert>
      )}
      {saved && <Alert severity="success">{t.saved}</Alert>}
      <DialogActions>
        <Button disabled={busy} onClick={close}>
          {t.close}
        </Button>
        {displaySave && (
          <Button variant="contained" disabled={busy || invalid} onClick={save}>
            {tab === 'loyalty' ? t.redeem : t.save}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function WhatsAppHandoff({
  customer,
  path,
  disabled,
  choose,
}: {
  customer: CrmCustomer;
  path: string;
  disabled: boolean;
  choose: () => void;
}) {
  const { settings, t, request, userId } = useCrm();
  const [template, setTemplate] = useState(settings.template);
  const [book, setBook] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const message = crmMessage(template, customer, book.trim());
  const phone = crmPhone(customer.phone);
  async function open() {
    if (working || !phone || disabled || !message.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setWorking(true);
    setError('');
    // Open synchronously for popup blockers. Do not send a phone or message until CRM rechecks permission.
    const win = window.open('about:blank', '_blank');
    if (win) win.opener = null;
    try {
      const { customer: fresh } = await request<CrmDetail>(path, { signal: controller.signal });
      controller.signal.throwIfAborted();
      if (fresh.profile.optedOut) throw Error('CRM_OPTED_OUT');
      if (fresh.profile.assigneeId !== userId) throw Error('CRM_ASSIGNED');
      if (fresh.revision !== customer.revision || crmPhone(fresh.phone) !== phone)
        throw Error('CRM_CONFLICT');
      if (!win || win.closed) throw Error('CRM_UNAVAILABLE');
      win.location.replace('https://wa.me/' + phone + '?text=' + encodeURIComponent(message));
      choose();
    } catch (e) {
      win?.close();
      setError(errorCopy(t, e));
    } finally {
      setWorking(false);
    }
  }
  return (
    <div className="crm-subtle crm-stack">
      <div className="crm-row">
        <strong>{t.actions.whatsapp}</strong>
        <bdi dir="ltr">{phone ? '+' + phone : t.phoneInvalid}</bdi>
      </div>
      <TextField
        size="small"
        label={t.book}
        value={book}
        disabled={working || disabled}
        onChange={(e) => setBook(e.target.value)}
        slotProps={{ htmlInput: { maxLength: 160 } }}
      />
      <TextField
        size="small"
        multiline
        minRows={2}
        maxRows={5}
        label={t.template}
        helperText={t.templateHint}
        value={template}
        disabled={working || disabled}
        onChange={(e) => setTemplate(e.target.value)}
        slotProps={{ htmlInput: { maxLength: 1000 } }}
      />
      <div>
        <strong>{t.preview}</strong>
        <p dir="auto" className="crm-memo">
          {message}
        </p>
      </div>
      <p className="crm-info">{t.contactHint}</p>
      {error && <Alert severity="error">{error}</Alert>}
      <Button
        variant="outlined"
        color="success"
        startIcon={<WhatsApp />}
        disabled={!phone || !message.trim() || working || disabled}
        onClick={open}
      >
        {t.whatsapp}
      </Button>
    </div>
  );
}
