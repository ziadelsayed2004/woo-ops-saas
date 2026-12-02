export const financeV2ReportMigration = {
  version: 32,
  name: 'finance-v2-workbook-reports',
  sql: `
    CREATE TABLE finance_v2_reports (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      request_json TEXT NOT NULL,
      snapshot_json TEXT,
      row_count INTEGER NOT NULL DEFAULT 0 CHECK(row_count BETWEEN 0 AND 10000),
      filename TEXT,
      file_path TEXT,
      checksum TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      PRIMARY KEY(account_id,id), UNIQUE(account_id,request_id)
    );
  `,
} as const;
