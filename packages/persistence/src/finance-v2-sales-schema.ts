export const financePaymobCondition = (alias: string): string =>
  "(lower(coalesce(%s.payment_method_id,'') || ' ' || coalesce(%s.payment_method_title,'')) LIKE '%paymob%' OR coalesce(%s.payment_method_title,'') LIKE '%باي موب%')".replaceAll(
    '%s',
    alias,
  );

export const financePaymentMethod = (alias: string): string =>
  "coalesce(nullif(trim(%s.payment_method_id),''),nullif(trim(%s.payment_method_title),''),'')".replaceAll(
    '%s',
    alias,
  );

const triggerRecognition = `CASE WHEN NEW.remote_deleted_at IS NULL
  AND (NEW.origin='manual' OR NEW.remote_status IN ('processing','completed'))
  THEN json_object('grandTotalMinor',NEW.grand_total_minor,'currency',NEW.currency,
                   'paymentMethod',${financePaymentMethod('NEW')},
                   'paymob',${financePaymobCondition('NEW')})
  END`;

export const financeV2SalesMigration = {
  version: 31,
  name: 'finance-v2-opening-and-order-recognition',
  sql: `
    CREATE TABLE finance_v2_sales_setup (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id),
      state TEXT NOT NULL CHECK(state IN ('opening','active')),
      cutoff TEXT NOT NULL,
      processed INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL
    );
    CREATE TABLE finance_v2_sales_routes (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      currency TEXT NOT NULL,
      company_account_id TEXT NOT NULL,
      paymob_pending_account_id TEXT NOT NULL,
      paymob_bank_account_id TEXT NOT NULL,
      PRIMARY KEY(account_id,currency),
      FOREIGN KEY(account_id,company_account_id) REFERENCES finance_accounts(account_id,id),
      FOREIGN KEY(account_id,paymob_pending_account_id) REFERENCES finance_accounts(account_id,id),
      FOREIGN KEY(account_id,paymob_bank_account_id) REFERENCES finance_accounts(account_id,id)
    );
    CREATE TABLE finance_v2_sales_payment_routes (
      account_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      method TEXT NOT NULL COLLATE NOCASE,
      ledger_id TEXT NOT NULL,
      PRIMARY KEY(account_id,currency,method),
      FOREIGN KEY(account_id,currency) REFERENCES finance_v2_sales_routes(account_id,currency),
      FOREIGN KEY(account_id,ledger_id) REFERENCES finance_accounts(account_id,id)
    );
    CREATE TABLE finance_v2_sales (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      order_id TEXT NOT NULL,
      order_number TEXT NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('woo','manual')),
      event_date TEXT NOT NULL,
      currency TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      payment_route TEXT NOT NULL CHECK(payment_route IN ('company','paymob-pending','paymob-bank')),
      ledger_id TEXT NOT NULL,
      gross_minor INTEGER NOT NULL CHECK(gross_minor>=0),
      booked_minor INTEGER NOT NULL CHECK(booked_minor>=0 AND booked_minor<=gross_minor),
      opening INTEGER NOT NULL CHECK(opening IN (0,1)),
      posted INTEGER NOT NULL DEFAULT 0 CHECK(posted IN (0,1)),
      review_json TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY(account_id,order_id),
      FOREIGN KEY(account_id,ledger_id) REFERENCES finance_accounts(account_id,id)
    );
    CREATE INDEX finance_v2_sales_pending ON finance_v2_sales(account_id,posted,order_id);
    CREATE INDEX finance_v2_sales_date ON finance_v2_sales(account_id,event_date DESC,order_id DESC);
    CREATE TABLE finance_v2_refund_credits (
      account_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      refund_id TEXT NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('woo','manual')),
      event_date TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
      baseline INTEGER NOT NULL CHECK(baseline IN (0,1)),
      reason TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(account_id,order_id,refund_id),
      FOREIGN KEY(account_id,order_id) REFERENCES finance_v2_sales(account_id,order_id)
    );
    CREATE UNIQUE INDEX finance_v2_manual_refund_request
      ON finance_v2_refund_credits(account_id,refund_id) WHERE origin='manual';
    CREATE INDEX finance_v2_refund_credits_date
      ON finance_v2_refund_credits(account_id,event_date DESC,order_id DESC,refund_id DESC);
    CREATE TABLE finance_v2_order_changes (
      account_id TEXT NOT NULL REFERENCES finance_v2_sales_setup(account_id) ON DELETE CASCADE,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      recognition_json TEXT,
      deferred INTEGER NOT NULL DEFAULT 0 CHECK(deferred IN (0,1)),
      PRIMARY KEY(account_id,order_id)
    );
    CREATE INDEX finance_v2_order_changes_pending
      ON finance_v2_order_changes(account_id,deferred,order_id);
    CREATE TRIGGER finance_v2_order_insert AFTER INSERT ON orders
    WHEN EXISTS(SELECT 1 FROM finance_v2_sales_setup WHERE account_id=NEW.account_id)
    BEGIN
      INSERT INTO finance_v2_order_changes(account_id,order_id,recognition_json)
      VALUES(NEW.account_id,NEW.id,${triggerRecognition})
      ON CONFLICT(account_id,order_id) DO UPDATE SET deferred=0,
        recognition_json=coalesce(finance_v2_order_changes.recognition_json,excluded.recognition_json);
    END;
    CREATE TRIGGER finance_v2_order_update AFTER UPDATE OF remote_status,local_status,remote_deleted_at,
      grand_total_minor,currency,payment_method_id,payment_method_title,refund_minor ON orders
    WHEN EXISTS(SELECT 1 FROM finance_v2_sales_setup WHERE account_id=NEW.account_id)
      AND (OLD.remote_status IS NOT NEW.remote_status OR OLD.local_status IS NOT NEW.local_status
        OR OLD.remote_deleted_at IS NOT NEW.remote_deleted_at OR OLD.grand_total_minor IS NOT NEW.grand_total_minor
        OR OLD.currency IS NOT NEW.currency OR OLD.payment_method_id IS NOT NEW.payment_method_id
        OR OLD.payment_method_title IS NOT NEW.payment_method_title OR OLD.refund_minor IS NOT NEW.refund_minor)
    BEGIN
      INSERT INTO finance_v2_order_changes(account_id,order_id,recognition_json)
      VALUES(NEW.account_id,NEW.id,${triggerRecognition})
      ON CONFLICT(account_id,order_id) DO UPDATE SET deferred=0,
        recognition_json=coalesce(finance_v2_order_changes.recognition_json,excluded.recognition_json);
    END;
    CREATE TRIGGER finance_v2_refund_insert AFTER INSERT ON order_refunds
    WHEN EXISTS(SELECT 1 FROM finance_v2_sales_setup WHERE account_id=NEW.account_id)
    BEGIN
      INSERT INTO finance_v2_order_changes(account_id,order_id) VALUES(NEW.account_id,NEW.order_id)
      ON CONFLICT(account_id,order_id) DO UPDATE SET deferred=0;
    END;
    CREATE TRIGGER finance_v2_refund_update AFTER UPDATE OF amount_minor ON order_refunds
    WHEN OLD.amount_minor IS NOT NEW.amount_minor
      AND EXISTS(SELECT 1 FROM finance_v2_sales_setup WHERE account_id=NEW.account_id)
    BEGIN
      INSERT INTO finance_v2_order_changes(account_id,order_id) VALUES(NEW.account_id,NEW.order_id)
      ON CONFLICT(account_id,order_id) DO UPDATE SET deferred=0;
    END;
    CREATE TRIGGER finance_v2_refund_delete AFTER DELETE ON order_refunds
    WHEN EXISTS(SELECT 1 FROM finance_v2_sales_setup WHERE account_id=OLD.account_id)
      AND EXISTS(SELECT 1 FROM orders WHERE account_id=OLD.account_id AND id=OLD.order_id)
    BEGIN
      INSERT INTO finance_v2_order_changes(account_id,order_id) VALUES(OLD.account_id,OLD.order_id)
      ON CONFLICT(account_id,order_id) DO UPDATE SET deferred=0;
    END;
  `,
} as const;
