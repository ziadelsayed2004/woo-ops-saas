import {
  crmDefaults,
  emptyCrmProfile,
  type CrmCustomer,
  type CrmSegment,
} from '@woo-ops/contracts';
import type { CrmLocale } from './CrmCopy';
import type { Config, Request, Results } from './CrmState';

// Keep preview data entirely local, even when a new CRM action is added.
export function crmPreviewRequest(locale: CrmLocale): Request {
  const ar = locale === 'ar';
  const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
  const cairo = ar ? 'القاهرة' : 'Cairo';
  const giza = ar ? 'الجيزة' : 'Giza';
  const config: Config = {
    settings: crmDefaults,
    members: [{ id: 'demo', name: ar ? 'فريق المتابعة' : 'Follow-up team' }],
    segments: [
      {
        id: 'readers',
        name: ar ? 'القرّاء الدائمون' : 'Regular readers',
        filter: { segment: 'loyal' },
      },
    ],
  };
  function customer(
    name: string,
    governorate: string,
    segments: CrmSegment[],
    purchaseCount: number,
    spentMinor: number,
    daysSince: number,
    followUp: number,
  ): CrmCustomer {
    return {
      key: name,
      name,
      governorate,
      segments,
      phone: '01• •••• ••••',
      email: '',
      orderCount: purchaseCount + (segments.includes('recovery') ? 1 : 0),
      purchaseCount,
      spentMinor: String(spentMinor),
      averageMinor: String(BigInt(spentMinor) / BigInt(purchaseCount)),
      currency: 'EGP',
      lastPurchase: date(-daysSince),
      daysSince,
      books: [],
      revision: 0,
      profile: { ...emptyCrmProfile, assigneeId: 'demo', nextAt: date(followUp) },
      points: 0,
    };
  }
  const items = [
    customer(ar ? 'نور سامي' : 'Nour Sami', cairo, ['vip', 'loyal'], 8, 540000, 5, 1),
    customer(ar ? 'عمر طارق' : 'Omar Tarek', giza, ['loyal'], 4, 238000, 12, 2),
    customer(ar ? 'هالة عادل' : 'Hala Adel', cairo, ['new'], 1, 38000, 1, 3),
    customer(ar ? 'علي حسن' : 'Ali Hassan', giza, ['inactive', 'recovery'], 1, 24000, 72, -1),
  ];
  const results: Results = {
    items,
    total: items.length,
    nextCursor: null,
    analytics: {
      currency: 'EGP',
      current: {
        newCustomers: 1,
        returning: 2,
        buyers: 3,
        salesMinor: '168000',
        recoveredMinor: '60000',
      },
      previous: {
        newCustomers: 1,
        returning: 1,
        buyers: 2,
        salesMinor: '112000',
        recoveredMinor: '32000',
      },
      top: items.slice(0, 3),
      staff: [{ id: 'demo', contacts: 4, converted: 1, recoveredMinor: '60000' }],
      governorates: [
        { name: cairo, count: 2 },
        { name: giza, count: 2 },
      ],
      overdue: 1,
    },
  };
  return async <T>(path: string) => {
    if (path === 'config') return config as T;
    if (path === 'search') return results as T;
    throw Error('CRM_LOCKED');
  };
}
