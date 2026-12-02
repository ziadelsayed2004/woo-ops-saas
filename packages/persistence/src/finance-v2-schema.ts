export const financeV2LedgerMigration = {
  version: 30,
  name: 'finance-v2-ledger',
  sql: `
    CREATE TABLE finance_v2_categories (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      id TEXT NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      kind TEXT NOT NULL CHECK(kind IN ('income','expense','both')),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      PRIMARY KEY(account_id,id), UNIQUE(account_id,name)
    );

    CREATE TABLE finance_v2_entries (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      source_key TEXT,
      kind TEXT NOT NULL CHECK(kind IN (
        'income','expense','owner-contribution','owner-withdrawal','adjustment','transfer',
        'settlement','refund-payout','paymob-reclassification','payroll','opening','sale','refund'
      )),
      status TEXT NOT NULL CHECK(status IN ('draft','posted','reversed','discarded')),
      event_date TEXT NOT NULL,
      ledger_id TEXT,
      target_ledger_id TEXT,
      currency TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      input_amount_minor TEXT,
      category_id TEXT,
      category_name TEXT,
      reference TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT '',
      source TEXT CHECK(source IN ('woo','manual')),
      order_id TEXT,
      refund_id TEXT,
      allocations_json TEXT NOT NULL DEFAULT '[]',
      employee_id TEXT,
      period TEXT,
      lines_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      posted_at TEXT,
      reversed_at TEXT,
      reverses_id TEXT,
      reversal_reason TEXT,
      overdraft_reason TEXT,
      PRIMARY KEY(account_id,id),
      UNIQUE(account_id,request_id),
      UNIQUE(account_id,source_key),
      UNIQUE(account_id,reverses_id),
      FOREIGN KEY(account_id,ledger_id) REFERENCES finance_accounts(account_id,id),
      FOREIGN KEY(account_id,target_ledger_id) REFERENCES finance_accounts(account_id,id),
      FOREIGN KEY(account_id,category_id) REFERENCES finance_v2_categories(account_id,id),
      FOREIGN KEY(account_id,employee_id) REFERENCES finance_employees(account_id,id),
      FOREIGN KEY(account_id,reverses_id) REFERENCES finance_v2_entries(account_id,id)
    );
    CREATE INDEX finance_v2_entries_date
      ON finance_v2_entries(account_id,event_date DESC,id DESC);
    CREATE INDEX finance_v2_entries_category
      ON finance_v2_entries(account_id,category_id,event_date DESC,id DESC);
    CREATE INDEX finance_v2_entries_order
      ON finance_v2_entries(account_id,order_id,kind,status);
    CREATE UNIQUE INDEX finance_v2_settlement_reference
      ON finance_v2_entries(account_id,ledger_id,reference COLLATE NOCASE)
      WHERE kind='settlement' AND status='posted' AND reverses_id IS NULL AND reference<>'';
    CREATE UNIQUE INDEX finance_v2_payroll_period
      ON finance_v2_entries(account_id,employee_id,period)
      WHERE kind='payroll' AND status='posted' AND reverses_id IS NULL;

    CREATE TABLE finance_v2_legs (
      account_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      ledger_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor <> 0),
      PRIMARY KEY(account_id,entry_id,ledger_id),
      FOREIGN KEY(account_id,entry_id) REFERENCES finance_v2_entries(account_id,id),
      FOREIGN KEY(account_id,ledger_id) REFERENCES finance_accounts(account_id,id)
    );
    CREATE INDEX finance_v2_legs_ledger ON finance_v2_legs(account_id,ledger_id,entry_id);

    CREATE TABLE finance_v2_attachments (
      account_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      mime TEXT NOT NULL CHECK(mime IN ('application/pdf','image/jpeg','image/png')),
      checksum TEXT NOT NULL,
      bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 2097152),
      PRIMARY KEY(account_id,entry_id),
      FOREIGN KEY(account_id,entry_id) REFERENCES finance_v2_entries(account_id,id) ON DELETE CASCADE
    );

    CREATE TABLE finance_v2_settlement_allocations (
      account_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor <> 0),
      PRIMARY KEY(account_id,entry_id,order_id),
      FOREIGN KEY(account_id,entry_id) REFERENCES finance_v2_entries(account_id,id)
    );
    CREATE INDEX finance_v2_settlement_allocations_order
      ON finance_v2_settlement_allocations(account_id,order_id,entry_id);
  `,
} as const;
