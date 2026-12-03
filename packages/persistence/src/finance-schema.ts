export const financeMigration = {
  version: 29,
  name: 'local-finance-workspace',
  sql: `CREATE TABLE finance_accounts (
    id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL COLLATE NOCASE, kind TEXT NOT NULL CHECK(kind IN ('cash','bank','wallet')),
    currency TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(account_id,id), UNIQUE(account_id,name,currency)
  );
  CREATE TABLE finance_employees (
    id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL, external_ref TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(account_id,id), UNIQUE(account_id,external_ref)
  );
  CREATE TABLE finance_entries (
    id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
    request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('opening','income','expense','transfer','adjustment','settlement','payroll')),
    status TEXT NOT NULL CHECK(status IN ('draft','posted','reversed','discarded')),
    event_date TEXT NOT NULL, ledger_id TEXT NOT NULL, target_ledger_id TEXT, currency TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 1000000000000),
    fee INTEGER NOT NULL CHECK(fee BETWEEN 0 AND amount), received INTEGER CHECK(received BETWEEN 0 AND 1000000000000), direction TEXT,
    category TEXT NOT NULL, reference TEXT NOT NULL, notes TEXT NOT NULL,
    payment_method TEXT NOT NULL DEFAULT '',
    employee_id TEXT, period TEXT, lines_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, posted_at TEXT, reversed_at TEXT, reversal_reason TEXT,
    PRIMARY KEY(account_id,id), UNIQUE(account_id,request_id),
    FOREIGN KEY(account_id,ledger_id) REFERENCES finance_accounts(account_id,id),
    FOREIGN KEY(account_id,target_ledger_id) REFERENCES finance_accounts(account_id,id),
    FOREIGN KEY(account_id,employee_id) REFERENCES finance_employees(account_id,id)
  );
  CREATE INDEX finance_entries_date ON finance_entries(account_id,event_date DESC,id DESC);
  CREATE UNIQUE INDEX finance_opening_once ON finance_entries(account_id,ledger_id)
    WHERE kind='opening' AND status IN ('draft','posted');
  CREATE UNIQUE INDEX finance_payroll_once ON finance_entries(account_id,employee_id,period)
    WHERE kind='payroll' AND status IN ('draft','posted');
  CREATE UNIQUE INDEX finance_settlement_reference ON finance_entries(account_id,ledger_id,reference)
    WHERE kind='settlement' AND status IN ('draft','posted');
  CREATE TABLE finance_allocations (
    account_id TEXT NOT NULL, entry_id TEXT NOT NULL, order_id TEXT NOT NULL,
    order_number TEXT NOT NULL, source TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0),
    PRIMARY KEY(account_id,entry_id,order_id),
    FOREIGN KEY(account_id,entry_id) REFERENCES finance_entries(account_id,id)
  );
  CREATE INDEX finance_allocations_order ON finance_allocations(account_id,order_id,entry_id);
  CREATE TABLE finance_attachments (
    account_id TEXT NOT NULL, entry_id TEXT NOT NULL, mime TEXT NOT NULL,
    checksum TEXT NOT NULL, bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 2097152),
    PRIMARY KEY(account_id,entry_id),
    FOREIGN KEY(account_id,entry_id) REFERENCES finance_entries(account_id,id)
  );
  CREATE TABLE finance_pin_attempts (
    account_id TEXT NOT NULL REFERENCES accounts(id), user_id TEXT NOT NULL REFERENCES users(id),
    attempts INTEGER NOT NULL, locked_until INTEGER NOT NULL, PRIMARY KEY(account_id,user_id)
  );`,
} as const;

export const financeLookupMigration = {
  version: 31,
  name: 'finance-order-date-lookup',
  sql: `CREATE INDEX finance_orders_date ON orders(
    account_id, substr(COALESCE(remote_created_at,created_at),1,10) DESC, id DESC,
    currency, origin, remote_status, local_status, grand_total_minor, refund_minor
  ) WHERE remote_deleted_at IS NULL;`,
} as const;

export const financeGatewayMigration = {
  version: 32,
  name: 'finance-payment-gateway-collections',
  sql: `CREATE TABLE finance_gateway_collections (
    account_id TEXT NOT NULL REFERENCES accounts(id),
    currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
    amount INTEGER NOT NULL CHECK(amount >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(account_id,currency)
  );`,
} as const;
