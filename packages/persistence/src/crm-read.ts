import { createHash } from 'node:crypto';
import {
  crmPhone,
  emptyCrmProfile,
  type CrmAnalytics,
  type CrmCustomer,
  type CrmDetail,
  type CrmEvent,
  type CrmFilter,
  type CrmOrder,
  type CrmPeriod,
  type CrmProfile,
  type CrmResult,
  type CrmSegment,
  type CrmSettings,
} from '@woo-ops/contracts';
import { egyptianGovernorate } from '@woo-ops/domain';
import type { SqliteDatabase } from './sqlite.js';
import { publicCatalogFilter } from './woo-plus.js';

const day = 86_400_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const normalize = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[ـً-ْ]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/ى/gu, 'ي');
const contains = (value: string, query: string) => normalize(value).includes(normalize(query));
type Row = Record<string, unknown>;
const object = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const labels = (value: unknown) =>
  array(value)
    .map((entry) => text(object(entry).name ?? entry))
    .filter(Boolean);
const average = (total: bigint, count: number) =>
  count ? String((total + BigInt(Math.floor(count / 2))) / BigInt(count)) : '0';
const moneyDescending = (a: { spentMinor: string }, b: { spentMinor: string }) =>
  Number(BigInt(b.spentMinor) - BigInt(a.spentMinor));

type Contact = { id: string; registered: string; email: string; phone: string; owner: string };
type ProfileRow = { revision: number; profile: CrmProfile };

// One shared email or telephone must not bridge two distinct account holders.
// Null means the alias is ambiguous. An order without any contact stays independent.
function claim<T>(aliases: Map<string, T | null>, alias: string, value: T) {
  if (alias) aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== value ? null : value);
}

function identities(db: SqliteDatabase, accountId: string, profiles: Map<string, ProfileRow>) {
  const emails = new Map<string, string | null>();
  const phones = new Map<string, string | null>();
  const contacts: Contact[] = [];
  for (const row of db.native
    .prepare(
      `SELECT id, connection_id, external_customer_id, customer_phone, customer_email
  FROM orders WHERE account_id=? AND remote_deleted_at IS NULL ORDER BY created_at,id`,
    )
    .iterate(accountId)) {
    const registered =
      row.connection_id && text(row.external_customer_id) && text(row.external_customer_id) !== '0'
        ? 'woo:' + row.connection_id + ':' + text(row.external_customer_id)
        : '';
    const email = text(row.customer_email).toLowerCase();
    const phone = crmPhone(text(row.customer_phone));
    if (registered) claim(emails, email, registered);
    contacts.push({ id: text(row.id), registered, email, phone, owner: '' });
  }
  for (const c of contacts) {
    c.owner = c.registered || emails.get(c.email) || (c.email ? 'email:' + c.email : '');
    if (c.owner) claim(phones, c.phone, c.owner);
  }
  const groups = new Map<string, Contact[]>();
  for (const c of contacts) {
    const owner =
      c.owner || phones.get(c.phone) || (c.phone ? 'phone:' + c.phone : 'order:' + c.id);
    const group = groups.get(owner) ?? [];
    group.push(c);
    groups.set(owner, group);
  }
  const result = new Map<string, Contact[]>();
  const keyFor = (alias: string) => hash(accountId + '\0' + alias);
  for (const [owner, group] of groups) {
    // Preserve a phone-only or guest profile when an unambiguous email or
    // registered order is subsequently imported. Never silently merge profiles.
    const aliases = (c: Contact) =>
      unique([
        c.registered,
        c.email && (!c.registered || emails.get(c.email) === owner) ? 'email:' + c.email : '',
        c.phone && (phones.get(c.phone) === owner || owner === 'phone:' + c.phone)
          ? 'phone:' + c.phone
          : '',
        'order:' + c.id,
      ]);
    if (!profiles.size) {
      result.set(keyFor(aliases(group[0]!)[0] ?? owner), group);
      continue;
    }
    const candidates = group.map(aliases);
    const known = new Map<string, string>();
    for (const alias of new Set(candidates.flat())) {
      const key = keyFor(alias);
      if (profiles.has(key)) known.set(alias, key);
    }
    const defaultKey = known.values().next().value ?? keyFor(candidates[0]?.[0] ?? owner);
    if (known.size <= 1) {
      result.set(defaultKey, group);
      continue;
    }
    for (const [index, c] of group.entries()) {
      const alias = candidates[index]?.find((item) => known.has(item));
      const key = alias ? known.get(alias)! : defaultKey;
      const cohort = result.get(key) ?? [];
      cohort.push(c);
      result.set(key, cohort);
    }
  }
  return result;
}

type Book = {
  key: string;
  name: string;
  sku: string;
  inStock: boolean;
  teachers: string[];
  categories: string[];
};

function catalogIndex(db: SqliteDatabase, accountId: string) {
  const byId = new Map<string, Book | null>();
  const bySku = new Map<string, Book | null>();
  for (const row of db.native
    .prepare(
      `SELECT connection_id,external_id,name,sku,source_json FROM catalog_items
    WHERE account_id=? AND remote_deleted_at IS NULL AND kind IN ('product','variation') AND ` +
        publicCatalogFilter,
    )
    .iterate(accountId)) {
    const data = object(JSON.parse(String(row.source_json)));
    const source = object(data.source);
    const sku = text(row.sku);
    const key = row.connection_id + ':' + String(row.external_id);
    const book = {
      key,
      sku,
      name: text(row.name),
      inStock: (source.stock_status ?? data.stock_status) === 'instock',
      teachers: labels(data.authors ?? source.authors),
      categories: labels(data.categories ?? source.categories),
    };
    claim(byId, key, book);
    claim(byId, text(row.external_id), book);
    if (sku) claim(bySku, sku.toLowerCase(), book);
  }
  return (value: unknown, connection: string): Book => {
    const line = object(value);
    const snapshot = object(line.productSnapshot);
    const variation = text(line.variationId ?? line.variation_id);
    const id = variation && variation !== '0' ? variation : text(line.productId ?? line.product_id);
    const sku = text(line.sku) || text(snapshot.sku);
    const connectionId = connection || text(snapshot.connectionId);
    const current =
      id && id !== '0'
        ? byId.get(connectionId ? connectionId + ':' + id : id)
        : bySku.get(sku.toLowerCase());
    const name = text(line.name) || current?.name || sku;
    return {
      key: current?.key ?? (sku ? 'sku:' + sku : 'title:' + name),
      name,
      sku: sku || current?.sku || '',
      inStock: !!current?.inStock,
      teachers: current?.teachers ?? [],
      categories: current?.categories ?? [],
    };
  };
}

type Sale = CrmOrder & {
  at: number;
  paid: boolean;
  cancelled: boolean;
  returned: boolean;
  net: bigint;
  products: Book[];
  name: string;
  phone: string;
  email: string;
  governorate: string;
  addresses: string[];
  phones: string[];
  teachers: string[];
  categories: string[];
};
type Activity = CrmEvent & { actor: string; at: number };
type History = { orders: Sale[]; events: Activity[] };

function address(value: Row, detail: boolean, regions: Map<string, string>) {
  const state =
    text(value.governorateNameAr) ||
    text(value.stateCode) ||
    text(value.state) ||
    text(value.governorateNameEn);
  let governorate = regions.get(state);
  if (governorate === undefined) {
    governorate = state ? (egyptianGovernorate(state)?.ar ?? state) : '';
    regions.set(state, governorate);
  }
  const phone = value.phone ? crmPhone(text(value.phone)) : '';
  if (!detail) return { governorate, full: '', phone };
  const full = unique([
    text(value.address_1 ?? value.address1 ?? value.address),
    text(value.address_2 ?? value.address2),
    text(value.city),
    governorate,
    text(value.postcode),
  ]).join('، ');
  return { governorate, full, phone };
}

function readOrders(
  db: SqliteDatabase,
  accountId: string,
  targets: Map<string, History>,
  detail: boolean,
  targetingEducation: boolean,
) {
  const regions = new Map<string, string>();
  const book = catalogIndex(db, accountId);
  // Details only need the selected customer's payloads, regardless of total order count.
  const restriction = detail ? ' AND id IN (SELECT value FROM json_each(?))' : '';
  const params = detail ? [accountId, JSON.stringify([...targets.keys()])] : [accountId];
  for (const row of db.native
    .prepare(
      `SELECT id,connection_id,order_number,origin,local_status,remote_status,
    customer_name,customer_phone,customer_email,currency,grand_total_minor,refund_minor,
    COALESCE(remote_created_at,created_at) AS ordered_at, categories_json,authors_json,
    json_extract(normalized_json,'$.lines','$.billing','$.shipping') AS payload,
    ` +
        (detail ? 'notes_json' : 'NULL') +
        ` AS notes FROM orders WHERE account_id=? AND remote_deleted_at IS NULL` +
        restriction,
    )
    .iterate(...params)) {
    const target = targets.get(text(row.id));
    if (!target) continue;
    const [lines, billing, shipping] = array(JSON.parse(text(row.payload) || '[]'));
    const bill = address(object(billing), detail, regions),
      ship = address(object(shipping), detail, regions);
    const products = array(lines).map((value) => book(value, text(row.connection_id)));
    const status = text(row.origin === 'woo' ? row.remote_status : row.local_status)
      .toLowerCase()
      .replace(/^wc-/u, '');
    const amount = BigInt(text(row.grand_total_minor));
    const refund = BigInt(text(row.refund_minor).replace(/^-/u, ''));
    const net = amount > refund ? amount - refund : 0n;
    const success =
      row.origin === 'woo'
        ? status === 'processing' || status === 'completed'
        : status === 'confirmed';
    const date = text(row.ordered_at);
    const phone = crmPhone(text(row.customer_phone)) || bill.phone || ship.phone;
    target.orders.push({
      id: text(row.id),
      number: text(row.order_number),
      source: text(row.origin),
      status,
      date,
      at: Date.parse(date),
      name: text(row.customer_name),
      phone,
      email: text(row.customer_email).toLowerCase(),
      phones: unique([phone, bill.phone, ship.phone]),
      governorate: ship.governorate || bill.governorate,
      addresses: detail ? unique([ship.full, bill.full]) : [],
      currency: text(row.currency),
      totalMinor: String(amount),
      net,
      paid: success && (net > 0n || (amount === 0n && refund === 0n)),
      cancelled: status === 'cancelled' || status === 'failed',
      returned: status === 'refunded' || refund > 0n,
      products,
      books: unique(products.map((p) => p.name)),
      teachers:
        targetingEducation && row.authors_json !== '[]'
          ? labels(JSON.parse(text(row.authors_json)))
          : [],
      categories:
        targetingEducation && row.categories_json !== '[]'
          ? labels(JSON.parse(text(row.categories_json)))
          : [],
    });
    if (detail)
      for (const item of array(JSON.parse(text(row.notes)))) {
        const note = object(item);
        const createdAt = text(note.createdAt);
        target.events.push({
          id: text(note.id),
          actor: '',
          actorName: text(row.order_number),
          kind: 'note',
          body: text(note.text),
          outcome: '',
          points: 0,
          createdAt,
          at: Date.parse(createdAt),
        });
      }
  }
}

function load(db: SqliteDatabase, accountId: string, filter: CrmFilter, selected?: string) {
  // Keep orders, exclusions and activity on the same read snapshot, including
  // when called inside the write transaction for an update or point redemption.
  db.exec('SAVEPOINT crm_snapshot');
  try {
    const state = snapshot(db, accountId, filter, selected);
    db.exec('RELEASE crm_snapshot');
    return state;
  } catch (error) {
    db.exec('ROLLBACK TO crm_snapshot; RELEASE crm_snapshot');
    throw error;
  }
}

function audienceConsent(db: SqliteDatabase, accountId: string, includeAll: boolean) {
  const profiles = new Map<string, ProfileRow>();
  for (const row of db.native
    .prepare('SELECT customer_key,revision,data_json FROM crm_profiles WHERE account_id=?')
    .iterate(accountId)) {
    profiles.set(text(row.customer_key), {
      revision: Number(row.revision),
      profile: JSON.parse(text(row.data_json)) as CrmProfile,
    });
  }
  const excluded = new Set<string>();
  for (const row of db.native
    .prepare('SELECT phone_hash FROM crm_exclusions WHERE account_id=?')
    .iterate(accountId)) {
    excluded.add(text(row.phone_hash));
  }
  const grouped =
    includeAll || Array.from(profiles.values()).some((p) => p.profile.optedOut)
      ? identities(db, accountId, profiles)
      : new Map<string, Contact[]>();
  const excludedOrders: string[] = [];
  for (const [key, group] of grouped) {
    if (profiles.get(key)?.profile.optedOut) {
      for (const contact of group) {
        if (contact.phone) excluded.add(hash(contact.phone));
        excludedOrders.push(contact.id);
      }
    }
  }
  // A later order may introduce another billing/shipping number after the
  // original opt-out. Apply it to shared numbers even on single-profile reads.
  if (excludedOrders.length) {
    for (const row of db.native
      .prepare(
        `SELECT json_extract(normalized_json, '$.billing.phone') AS billing,
        json_extract(normalized_json, '$.shipping.phone') AS shipping FROM orders
        WHERE account_id=? AND id IN (SELECT value FROM json_each(?)) AND remote_deleted_at IS NULL`,
      )
      .iterate(accountId, JSON.stringify(excludedOrders))) {
      for (const raw of [row.billing, row.shipping]) {
        const phone = crmPhone(text(raw));
        if (phone) excluded.add(hash(phone));
      }
    }
  }
  return { grouped, profiles, excluded };
}

// Historical files also need phones first seen after the original opt-out.
export function crmExcludedPhones(db: SqliteDatabase, accountId: string) {
  return audienceConsent(db, accountId, false).excluded;
}

function snapshot(db: SqliteDatabase, accountId: string, filter: CrmFilter, selected?: string) {
  const { profiles, excluded, grouped } = audienceConsent(db, accountId, true);
  const histories = new Map<string, History>();
  const targets = new Map<string, History>();
  for (const [key, group] of grouped) {
    if (selected !== undefined && key !== selected) continue;
    const history: History = { orders: [], events: [] };
    histories.set(key, history);
    for (const contact of group) targets.set(contact.id, history);
  }
  if (histories.size) {
    const detail = selected !== undefined;
    readOrders(
      db,
      accountId,
      targets,
      detail,
      detail || !!(filter.teacher || filter.grade || filter.subject),
    );
    const restriction =
      selected !== undefined ? ' AND customer_key=?' : " AND kind IN ('call','whatsapp','redeem')";
    const params = selected !== undefined ? [accountId, selected] : [accountId];
    for (const row of db.native
      .prepare(
        `SELECT id,customer_key,actor_id,actor_name,kind,body,outcome,points,created_at
       FROM crm_events WHERE account_id=?` + restriction,
      )
      .iterate(...params)) {
      const history = histories.get(text(row.customer_key));
      if (!history) continue;
      const createdAt = text(row.created_at);
      history.events.push({
        id: text(row.id),
        actor: text(row.actor_id),
        actorName: text(row.actor_name),
        kind: text(row.kind),
        body: text(row.body),
        outcome: text(row.outcome),
        points: Number(row.points),
        createdAt,
        at: Date.parse(createdAt),
      });
    }
  }
  return { histories, profiles, excluded };
}

function totals(orders: Sale[]) {
  const currencies = new Map<string, { spent: bigint; purchaseCount: number }>();
  for (const order of orders) {
    if (!order.paid) continue;
    const total = currencies.get(order.currency) ?? { spent: 0n, purchaseCount: 0 };
    total.spent += order.net;
    total.purchaseCount++;
    currencies.set(order.currency, total);
  }
  return [...currencies].map(([currency, { spent, purchaseCount }]) => ({
    currency,
    spentMinor: String(spent),
    purchaseCount,
    averageMinor: average(spent, purchaseCount),
  }));
}

function classify(
  orders: Sale[],
  spent: bigint,
  purchases: number,
  daysSince: number | null,
  settings: CrmSettings,
  now: number,
) {
  const result: CrmSegment[] = [];
  if (spent >= BigInt(settings.vipMinor)) result.push('vip');
  if (purchases >= settings.loyalOrders) result.push('loyal');
  if (daysSince !== null && daysSince < settings.newDays && purchases === 1) result.push('new');
  if (daysSince !== null && daysSince >= settings.inactiveDays) result.push('inactive');
  const cancelled = orders.find((o) => o.cancelled);
  if (
    cancelled &&
    (!settings.recoveryDays || now - cancelled.at <= settings.recoveryDays * day) &&
    !orders.some((o) => o.paid && o.at > cancelled.at)
  )
    result.push('recovery');
  if (orders.filter((o) => o.returned || o.cancelled).length >= settings.reviewCount)
    result.push('review');
  return result;
}

function customerFor(
  key: string,
  history: History,
  state: ReturnType<typeof load>,
  settings: CrmSettings,
  now: number,
) {
  const { orders, events } = history;
  const latest = (a: { at: number; id: string }, b: { at: number; id: string }) =>
    b.at - a.at || b.id.localeCompare(a.id);
  orders.sort(latest);
  events.sort(latest);
  const purchases = orders.filter((o) => o.paid);
  const last = purchases[0];
  const daysSince = last ? Math.max(0, Math.floor((now - last.at) / day)) : null;
  const amounts = totals(purchases);
  const total = amounts.find((v) => v.currency === settings.currency);
  const spent = BigInt(total?.spentMinor ?? '0');
  const stored = state.profiles.get(key);
  const profile = stored?.profile ?? { ...emptyCrmProfile, tags: [] };
  const phones = unique(orders.flatMap((o) => o.phones));
  const optedOut =
    profile.optedOut ||
    (state.excluded.size > 0 && phones.some((value) => state.excluded.has(hash(value))));
  const redeemed = events.reduce(
    (sum, e) => (e.kind === 'redeem' ? sum + BigInt(e.points) : sum),
    0n,
  );
  const points = spent / BigInt(settings.pointCostMinor) - redeemed;
  const customer: CrmCustomer = {
    key,
    name: orders.find((o) => o.name)?.name ?? '',
    phone: phones[0] ?? '',
    email: orders.find((o) => o.email)?.email ?? '',
    governorate: orders.find((o) => o.governorate)?.governorate ?? '',
    currency: settings.currency,
    spentMinor: String(spent),
    averageMinor: total?.averageMinor ?? '0',
    orderCount: orders.length,
    purchaseCount: purchases.length,
    lastPurchase: last?.date ?? null,
    daysSince,
    books: unique(purchases.flatMap((o) => o.books)),
    segments: classify(orders, spent, purchases.length, daysSince, settings, now),
    revision: stored?.revision ?? 0,
    profile: { ...profile, optedOut },
    points: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Number(points))),
  };
  return { customer, phones, amounts, purchases };
}

const gradePattern =
  /(?:الصف\s+)?(?:الاول|الأول|الثاني|الثانى|الثالث|الرابع|الخامس|السادس)\s+(?:ال)?(?:ابتدائي|إبتدائي|اعدادي|إعدادي|ثانوي|ثانوى)|grade\s*\d{1,2}/iu;
const subjectPattern =
  /(?:ال)?(?:كيمياء|فيزياء|أحياء|احياء|رياضيات|دراسات|علوم|جغرافيا|تاريخ|عربي|انجليزي|إنجليزي|فلسفة|لغة عربية|لغة إنجليزية)|\b(?:maths?|chemistry|physics|biology|english|arabic|science|history)\b/giu;

function education(purchases: Sale[]) {
  const categories = unique(
    purchases.flatMap((o) => [...o.categories, ...o.products.flatMap((b) => b.categories)]),
  );
  const books = unique(purchases.flatMap((o) => o.books));
  const titles = [...categories, ...books];
  const teachers = unique(
    purchases.flatMap((o) => [...o.teachers, ...o.products.flatMap((b) => b.teachers)]),
  );
  const subjects = unique(titles.flatMap((value) => value.match(subjectPattern) ?? []));
  const grade = titles.map((value) => value.match(gradePattern)?.[0]).find(Boolean) ?? '';
  return {
    grade,
    teachers: teachers.join('، ').slice(0, 160),
    subjects: subjects.join('، ').slice(0, 160),
  };
}

export function crmDetails(
  db: SqliteDatabase,
  accountId: string,
  settings: CrmSettings,
  key: string,
  now: string,
): CrmDetail | null {
  const state = load(db, accountId, {}, key);
  const history = state.histories.get(key);
  if (!history?.orders.length) return null;
  const { customer, phones, purchases, amounts } = customerFor(
    key,
    history,
    state,
    settings,
    Date.parse(now),
  );
  return {
    customer,
    phones,
    totals: amounts,
    suggestions: education(purchases),
    addresses: unique(history.orders.flatMap((o) => o.addresses)),
    orders: history.orders.map(
      ({ id, number, source, status, date, totalMinor, currency, books }) => ({
        id,
        number,
        source,
        status,
        date,
        totalMinor,
        currency,
        books,
      }),
    ),
    events: history.events.map(({ id, actorName, kind, body, outcome, points, createdAt }) => ({
      id,
      actorName,
      kind,
      body,
      outcome,
      points,
      createdAt,
    })),
  };
}

function bookMatches(book: Book, query: string) {
  return book.sku.toLowerCase() === query.toLowerCase() || contains(book.name, query);
}

function restocked(orders: Sale[], query: string) {
  // Use the latest occurrence of each book. A later purchase closes earlier
  // interest, including a failed checkout in one channel followed by a manual sale.
  const purchased = new Set<string>();
  for (const order of orders) {
    for (const book of order.products) {
      if (!book.inStock || !bookMatches(book, query)) continue;
      if (!order.paid && !purchased.has(book.key)) return true;
      if (order.paid) purchased.add(book.key);
    }
  }
  return false;
}

function matches(
  customer: CrmCustomer,
  orders: Sale[],
  purchases: Sale[],
  filter: CrmFilter,
  now: number,
) {
  const { profile } = customer;
  if (filter.segment && !customer.segments.includes(filter.segment)) return false;
  if (filter.contact && (filter.contact === 'optedOut') !== profile.optedOut) return false;
  if (filter.assigneeId && (profile.assigneeId ?? 'unassigned') !== filter.assigneeId) return false;
  if (filter.tag && !profile.tags.some((tag) => normalize(tag) === normalize(filter.tag!)))
    return false;
  const due = profile.nextAt
    ? Date.parse(profile.nextAt) <= now
      ? 'overdue'
      : 'scheduled'
    : 'none';
  if (filter.due && filter.due !== due) return false;
  if (
    filter.governorate &&
    !contains(
      customer.governorate,
      egyptianGovernorate(filter.governorate)?.ar ?? filter.governorate,
    )
  )
    return false;
  if (filter.search) {
    const query = filter.search;
    const phone = crmPhone(query) || query.replace(/[\s()+.-]/gu, '');
    if (
      !orders.some(
        (o) =>
          contains(o.name, query) ||
          contains(o.email, query) ||
          contains(o.number, query) ||
          (phone && o.phones.some((value) => value.includes(phone))),
      )
    )
      return false;
  }
  const bought = (query: string) =>
    purchases.some((o) => o.products.some((book) => bookMatches(book, query)));
  if (filter.bought && !bought(filter.bought)) return false;
  if (filter.missing && bought(filter.missing)) return false;
  if (filter.restocked && !restocked(orders, filter.restocked)) return false;
  if (filter.teacher || filter.subject || filter.grade) {
    const byBook = (query: string, field: 'teachers' | 'categories') =>
      purchases.some(
        (o) =>
          o[field].some((value) => contains(value, query)) ||
          o.products.some(
            (p) => contains(p.name, query) || p[field].some((value) => contains(value, query)),
          ),
      );
    if (
      filter.teacher &&
      !(profile.teachers
        ? contains(profile.teachers, filter.teacher)
        : byBook(filter.teacher, 'teachers'))
    )
      return false;
    if (
      filter.subject &&
      !(profile.subjects
        ? contains(profile.subjects, filter.subject)
        : byBook(filter.subject, 'categories'))
    )
      return false;
    if (
      filter.grade &&
      !(profile.grade ? contains(profile.grade, filter.grade) : byBook(filter.grade, 'categories'))
    )
      return false;
  }
  return true;
}

const emptyPeriod = (): CrmPeriod => ({
  buyers: 0,
  newCustomers: 0,
  returning: 0,
  salesMinor: '0',
  recoveredMinor: '0',
});
type Range = { start: number; end: number };
const within = (at: number, range: Range) => at >= range.start && at < range.end;

// A single contact can earn one conversion. Scan purchases and outreach in
// chronological order so that neither an earlier call nor a later sale is double-counted.
function attribution(purchases: Sale[], contacts: Activity[], settings: CrmSettings) {
  const credit = new Map<Sale, Activity>();
  let index = contacts.length - 1;
  let candidate: Activity | undefined;
  for (let i = purchases.length - 1; i >= 0; i--) {
    const order = purchases[i]!;
    while (index >= 0 && contacts[index]!.at < order.at) candidate = contacts[index--];
    if (candidate && order.at - candidate.at <= settings.conversionDays * day)
      credit.set(order, candidate);
    candidate = undefined;
  }
  return credit;
}

function accumulate(period: CrmPeriod, range: Range, sales: Sale[], credit: Map<Sale, Activity>) {
  let salesMinor = 0n,
    recovered = 0n,
    bought = 0;
  for (const sale of sales) {
    if (!within(sale.at, range)) continue;
    bought++;
    salesMinor += sale.net;
    if (credit.has(sale)) recovered += sale.net;
  }
  if (!bought) return;
  period.buyers++;
  if (bought > 1 || sales.some((sale) => sale.at < range.start)) period.returning++;
  else period.newCustomers++;
  period.salesMinor = String(BigInt(period.salesMinor) + salesMinor);
  period.recoveredMinor = String(BigInt(period.recoveredMinor) + recovered);
}

type StaffRow = CrmAnalytics['staff'][number];
function staffResults(
  staff: Map<string, StaffRow>,
  range: Range,
  contacts: Activity[],
  credit: Map<Sale, Activity>,
) {
  const converted = new Map<Activity, Sale>();
  for (const [sale, contact] of credit) if (within(sale.at, range)) converted.set(contact, sale);
  for (const contact of contacts) {
    const sale = converted.get(contact);
    // Include qualifying contacts just before the period that led to a sale inside it.
    if (!sale && !within(contact.at, range)) continue;
    const id = contact.actor;
    const stat = staff.get(id) ?? { id, contacts: 0, converted: 0, recoveredMinor: '0' };
    stat.contacts++;
    if (sale) {
      stat.converted++;
      stat.recoveredMinor = String(BigInt(stat.recoveredMinor) + sale.net);
    }
    staff.set(id, stat);
  }
}

export function readCrm(
  db: SqliteDatabase,
  accountId: string,
  settings: CrmSettings,
  filter: CrmFilter,
  now: string,
): CrmResult {
  const timestamp = Date.parse(now);
  const range = {
    start: filter.from ? Date.parse(filter.from) : -Infinity,
    end: filter.to ? Date.parse(filter.to) + day : Infinity,
  };
  const previous =
    filter.from && filter.to
      ? { start: range.start - (range.end - range.start), end: range.start }
      : null;
  const state = load(db, accountId, filter);
  const items: CrmCustomer[] = [];
  const governorates = new Map<string, number>();
  const staff = new Map<string, StaffRow>();
  const recent = new Map<string, number>();
  const analytics: CrmAnalytics = {
    currency: settings.currency,
    current: emptyPeriod(),
    previous: previous ? emptyPeriod() : null,
    top: [],
    governorates: [],
    staff: [],
    overdue: 0,
  };
  for (const [key, history] of state.histories) {
    if (!history.orders.length) continue;
    const { customer, purchases } = customerFor(key, history, state, settings, timestamp);
    const orders = filter.source
      ? history.orders.filter((o) => o.source === filter.source)
      : history.orders;
    if (!orders.length || !matches(customer, history.orders, purchases, filter, timestamp))
      continue;
    const contacts = history.events.filter((e) => e.kind === 'call' || e.kind === 'whatsapp');
    const credit = contacts.length
      ? attribution(purchases, contacts, settings)
      : new Map<Sale, Activity>();
    const sales = orders.filter((o) => o.paid && o.currency === settings.currency);
    if (previous && analytics.previous) accumulate(analytics.previous, previous, sales, credit);
    if (!orders.some((o) => within(o.at, range)) && !contacts.some((e) => within(e.at, range)))
      continue;
    accumulate(analytics.current, range, sales, credit);
    if (contacts.length) {
      const included = new Map<Sale, Activity>();
      for (const sale of sales) {
        const contact = credit.get(sale);
        if (contact) included.set(sale, contact);
      }
      staffResults(staff, range, contacts, included);
    }
    items.push(customer);
    recent.set(key, orders[0]!.at);
    if (customer.profile.nextAt && Date.parse(customer.profile.nextAt) <= timestamp)
      analytics.overdue++;
    const region = customer.governorate;
    if (region) governorates.set(region, (governorates.get(region) ?? 0) + 1);
  }
  analytics.staff = [...staff.values()].sort(
    (a, b) => b.converted - a.converted || a.id.localeCompare(b.id),
  );
  analytics.governorates = [...governorates]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  analytics.top = items
    .filter((item) => item.spentMinor !== '0')
    .sort((a, b) => moneyDescending(a, b) || a.key.localeCompare(b.key))
    .slice(0, 10)
    .map(({ key, name, spentMinor }) => ({ key, name, spentMinor }));
  items.sort((a, b) => {
    const rank =
      filter.sort === 'spend'
        ? moneyDescending(a, b)
        : filter.sort === 'orders'
          ? b.orderCount - a.orderCount
          : filter.sort === 'due'
            ? (a.profile.nextAt ? Date.parse(a.profile.nextAt) : Infinity) -
              (b.profile.nextAt ? Date.parse(b.profile.nextAt) : Infinity)
            : 0;
    return rank || recent.get(b.key)! - recent.get(a.key)! || a.key.localeCompare(b.key);
  });
  return { items, analytics };
}
