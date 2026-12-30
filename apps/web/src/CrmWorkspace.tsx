import './PlusCommon.css';
import './CrmWorkspace.css';
import { useMemo, useState } from 'react';
import { Alert, Button, LinearProgress, Paper, Tab, Tabs, Typography } from '@mui/material';
import LockOutlined from '@mui/icons-material/LockOutlined';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import HistoryOutlined from '@mui/icons-material/HistoryOutlined';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import InsightsOutlined from '@mui/icons-material/InsightsOutlined';
import TuneOutlined from '@mui/icons-material/TuneOutlined';
import type { CrmFilter } from '@woo-ops/contracts';
import { crmCopy } from './CrmCopy';
import { crmPreviewRequest } from './CrmPreview';
import { getFinanceAccessCopy } from './i18n';
import {
  CrmContext,
  useCrmApi,
  useCrmQuery,
  count,
  errorCopy,
  type CrmProps,
  type Config,
  type Results,
} from './CrmState';
import { CrmFilters, CrmDirectory } from './CrmAudience';
import { CrmMetrics, CrmAnalyticsView, CrmSettingsDialog } from './CrmReports';
import { CrmProfileDialog } from './CrmProfileDialog';
import { CrmExports } from './CrmExports';

export default function CrmWorkspace(props: CrmProps) {
  const t = crmCopy(props.locale);
  const api = useCrmApi();
  const preview = !!props.onPlans;
  const copy = getFinanceAccessCopy(props.locale);
  const request = useMemo(
    () => (preview ? crmPreviewRequest(props.locale) : api),
    [preview, props.locale, api],
  );
  const config = useCrmQuery<Config>(request, 'config');
  const [tab, tabTo] = useState<'customers' | 'analytics'>('customers');
  const [filter, setFilter] = useState<CrmFilter>({});
  const [draft, setDraft] = useState<CrmFilter>({});
  const [segmentId, setSegmentId] = useState('');
  const pending = JSON.stringify(filter) !== JSON.stringify(draft);
  const [pages, setPages] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [profile, openProfile] = useState('');
  const [dialog, setDialog] = useState<'export' | 'history' | 'settings' | null>(null);
  const results = useCrmQuery<Results>(request, 'search', {
    filter,
    cursor: pages.at(-1),
    limit: 30,
  });
  function apply(next: CrmFilter, id = '') {
    if (props.onPlans) return props.onPlans();
    setSegmentId(id);
    setFilter(next);
    setDraft(next);
    setPages([]);
    setSelected([]);
    if (!pages.length && JSON.stringify(filter) === JSON.stringify(next)) results.reload();
  }
  function refresh() {
    setPages([]);
    setSelected([]);
    results.reload();
  }
  function changed() {
    config.reload();
    refresh();
  }
  const error = config.error ?? results.error;
  const metrics = results.data && (
    <CrmMetrics
      analytics={results.data.analytics}
      total={results.data.total}
      showOverdue={
        props.onPlans ??
        (() => {
          apply({ ...filter, due: 'overdue' });
          tabTo('customers');
        })
      }
    />
  );
  return (
    <section className="crm-stack crm-workspace" data-testid="crm-workspace" data-preview={preview}>
      <div className="crm-row">
        <Typography component="h1" variant="h4">
          {t.title}
        </Typography>
        <div className="crm-actions">
          {props.canManage && config.data && (
            <Button
              data-testid="crm-settings"
              startIcon={<TuneOutlined />}
              onClick={props.onPlans ?? (() => setDialog('settings'))}
            >
              {t.settings}
            </Button>
          )}
          <Button variant="outlined" startIcon={<LockOutlined />} onClick={props.onLock}>
            {preview ? copy.backToPin : t.lock}
          </Button>
        </div>
      </div>
      {props.onPlans && (
        <Paper className="crm-preview-banner crm-row" variant="outlined">
          <div>
            <strong>{props.locale === 'ar' ? 'تجربة CRM المجانية' : 'Free CRM preview'}</strong>
            <p className="crm-info">
              {props.locale === 'ar'
                ? 'استكشف شرائح العملاء ومواعيد المتابعة وتقارير المبيعات ببيانات تجريبية مموّهة.'
                : 'Explore customer segments, follow-ups and sales reports with blurred sample data.'}
            </p>
          </div>
          <Button variant="outlined" aria-haspopup="dialog" onClick={props.onPlans}>
            {copy.viewPlans}
          </Button>
        </Paper>
      )}
      {!!error && (
        <Alert severity="warning" action={<Button onClick={changed}>{t.retry}</Button>}>
          {errorCopy(t, error)}
        </Alert>
      )}
      {!config.data && !error && <LinearProgress aria-label={t.loading} />}
      {config.data && (
        <CrmContext.Provider
          value={{
            ...props,
            ...config.data,
            t,
            request,
            refresh,
            openProfile: props.onPlans ?? openProfile,
          }}
        >
          <Paper className="crm-tabs-bar crm-row" variant="outlined">
            <Tabs
              className="crm-tabs"
              value={tab}
              variant="scrollable"
              scrollButtons="auto"
              allowScrollButtonsMobile
              aria-label={t.title}
              onChange={(_, value: 'customers' | 'analytics') => tabTo(value)}
            >
              <Tab
                icon={<GroupsOutlined fontSize="small" />}
                iconPosition="start"
                value="customers"
                label={t.audience}
              />
              <Tab
                data-testid="crm-analytics"
                icon={<InsightsOutlined fontSize="small" />}
                iconPosition="start"
                value="analytics"
                label={t.analytics}
              />
            </Tabs>
            {props.canExport && (
              <div className="crm-actions">
                <Button
                  data-testid="crm-history"
                  startIcon={<HistoryOutlined />}
                  onClick={props.onPlans ?? (() => setDialog('history'))}
                >
                  {t.history}
                </Button>
                <Button
                  variant="contained"
                  data-testid="crm-export"
                  disabled={!preview && (pending || !results.data?.total)}
                  startIcon={<FileDownloadOutlined />}
                  onClick={props.onPlans ?? (() => setDialog('export'))}
                >
                  {t.export}
                  {selected.length ? ' (' + count(selected.length) + ')' : ''}
                </Button>
              </div>
            )}
          </Paper>
          {preview && metrics}
          <CrmFilters
            form={draft}
            setForm={setDraft}
            pending={pending}
            segmentId={segmentId}
            apply={apply}
            changed={changed}
          />
          {!results.data && !results.error && <LinearProgress aria-label={t.loading} />}
          {results.data && (
            <>
              {!preview && metrics}
              {tab === 'analytics' ? (
                <CrmAnalyticsView analytics={results.data.analytics} />
              ) : (
                <CrmDirectory
                  results={results.data}
                  page={pages.length + 1}
                  previous={() => setPages((p) => p.slice(0, -1))}
                  next={(cursor: string) => setPages((p) => [...p, cursor])}
                  selected={selected}
                  setSelected={props.onPlans ?? setSelected}
                />
              )}
            </>
          )}
          {profile && (
            <CrmProfileDialog key={profile} customerKey={profile} close={() => openProfile('')} />
          )}
          {dialog === 'settings' && props.canManage && (
            <CrmSettingsDialog close={() => setDialog(null)} changed={changed} />
          )}
          {(dialog === 'export' || dialog === 'history') && props.canExport && (
            <CrmExports
              initial={dialog}
              selected={selected}
              total={results.data?.total ?? 0}
              filter={filter}
              close={() => setDialog(null)}
            />
          )}
        </CrmContext.Provider>
      )}
    </section>
  );
}
