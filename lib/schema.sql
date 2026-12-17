-- TaxPilot SA database schema (SQLite via node:sqlite).
-- Money is stored as INTEGER cents (ZAR). IDs are UUID text. Times are ISO-8601 UTC text.
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- users & auth
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  phone TEXT,
  preferred_language TEXT NOT NULL DEFAULT 'en',
  password_hash TEXT NOT NULL,
  email_verified_at TEXT,
  is_platform_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  last_verified_at TEXT, -- last password re-confirmation (step-up for sensitive actions)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('verify_email','reset_password')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS practitioner_profiles (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  practitioner_number TEXT,          -- SARS tax practitioner registration number
  controlling_body TEXT,             -- recognised controlling body (e.g. SAIT, SAICA, SAIPA)
  controlling_body_number TEXT,
  registration_status TEXT NOT NULL DEFAULT 'unverified' CHECK (registration_status IN ('unverified','registered','lapsed')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- organisations
CREATE TABLE IF NOT EXISTS plans (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_price_cents INTEGER,       -- informational only; no billing is collected yet
  max_members INTEGER,               -- NULL = unlimited
  monthly_document_limit INTEGER,    -- NULL = unlimited
  max_clients INTEGER,
  features TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                -- legal name (or the person's full name for an individual)
  trading_name TEXT,
  entity_type TEXT NOT NULL,         -- see lib/constants ENTITY_TYPES (configurable, not a CHECK)
  registration_number TEXT,          -- CIPC / trust / other
  tax_reference TEXT,                -- income tax reference
  vat_number TEXT,
  paye_reference TEXT,
  financial_year_end_month INTEGER NOT NULL DEFAULT 2 CHECK (financial_year_end_month BETWEEN 1 AND 12),
  vat_period_months INTEGER CHECK (vat_period_months IN (1,2,4,6,12)),
  address TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  is_practice INTEGER NOT NULL DEFAULT 0,
  plan_code TEXT NOT NULL DEFAULT 'small_business' REFERENCES plans(code),
  ai_document_consent INTEGER NOT NULL DEFAULT 0,  -- POPIA: may documents be sent to the AI processor?
  invite_code TEXT UNIQUE,           -- practices: code a client enters to authorise the practice
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS organisation_members (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','individual','bookkeeper','accountant','tax_practitioner','approver','read_only')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (organisation_id, user_id, role)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON organisation_members(user_id);

-- A practice's engagement with a client organisation. Created only when the client's owner authorises it.
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  practice_organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  client_organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  client_type TEXT,
  engagement_status TEXT NOT NULL DEFAULT 'active' CHECK (engagement_status IN ('active','ended')),
  authorised_by TEXT NOT NULL REFERENCES profiles(id),
  authorised_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_by TEXT REFERENCES profiles(id),
  ended_at TEXT,
  UNIQUE (practice_organisation_id, client_organisation_id)
);

-- Practice staff assigned to a client. Valid only while the engagement is active, not revoked and not expired.
CREATE TABLE IF NOT EXISTS client_authorisations (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  authorised_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  permission_type TEXT NOT NULL CHECK (permission_type IN ('bookkeeper','accountant','tax_practitioner','approver','read_only')),
  granted_by TEXT NOT NULL REFERENCES profiles(id),
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES profiles(id)
);
CREATE INDEX IF NOT EXISTS idx_client_auth_user ON client_authorisations(authorised_user_id);

CREATE TABLE IF NOT EXISTS tax_profiles (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  tax_type TEXT NOT NULL,            -- INCOME_TAX, VAT, PAYE, PROVISIONAL ...
  tax_reference TEXT,
  registration_status TEXT NOT NULL DEFAULT 'registered' CHECK (registration_status IN ('registered','not_registered','pending','deregistered')),
  effective_date TEXT,
  UNIQUE (organisation_id, tax_type)
);

-- ---------------------------------------------------------------- accounting
CREATE TABLE IF NOT EXISTS chart_of_accounts (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  account_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','income','expense')),
  subtype TEXT,                      -- bank, receivable, payable, vat_input, vat_output, fixed_asset, ...
  tax_treatment TEXT NOT NULL DEFAULT 'review' CHECK (tax_treatment IN ('deductible','non_deductible','capital','review','not_applicable')),
  is_system INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (organisation_id, account_code)
);

CREATE TABLE IF NOT EXISTS tax_codes (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  tax_type TEXT NOT NULL DEFAULT 'VAT',
  treatment TEXT NOT NULL,           -- standard / zero / export / exempt / capital / no_vat / non_claimable
  direction TEXT NOT NULL CHECK (direction IN ('output','input','none')),
  rate_bp INTEGER NOT NULL,          -- basis points; resolved against tax_rule_versions for the transaction date
  effective_from TEXT NOT NULL,
  effective_to TEXT
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  entry_number INTEGER NOT NULL,
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual', -- manual, invoice, expense, bank, depreciation, reversal, agent
  source_reference TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','reversed','discarded')),
  created_by TEXT REFERENCES profiles(id),
  created_by_agent TEXT,             -- set when an AI agent drafted it
  posted_by TEXT REFERENCES profiles(id),
  posted_at TEXT,
  reverses_entry_id TEXT REFERENCES journal_entries(id),
  reversed_by_entry_id TEXT REFERENCES journal_entries(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (organisation_id, entry_number)
);
CREATE INDEX IF NOT EXISTS idx_je_org_date ON journal_entries(organisation_id, entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
  description TEXT,
  debit INTEGER NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0),
  tax_code TEXT REFERENCES tax_codes(code),
  line_no INTEGER NOT NULL DEFAULT 0,
  CHECK (NOT (debit > 0 AND credit > 0)),
  CHECK (debit > 0 OR credit > 0)
);
CREATE INDEX IF NOT EXISTS idx_jl_entry ON journal_lines(journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_jl_account ON journal_lines(account_id);

-- Posted entries are immutable: corrections are made with reversal entries.
CREATE TRIGGER IF NOT EXISTS trg_je_posted_immutable
BEFORE UPDATE ON journal_entries
WHEN OLD.status IN ('posted','reversed') AND (
  NEW.entry_date IS NOT OLD.entry_date OR NEW.description IS NOT OLD.description OR
  NEW.organisation_id IS NOT OLD.organisation_id OR NEW.entry_number IS NOT OLD.entry_number OR
  NEW.posted_by IS NOT OLD.posted_by OR NEW.posted_at IS NOT OLD.posted_at OR
  NOT ((OLD.status = 'posted' AND NEW.status IN ('posted','reversed')) OR (OLD.status = 'reversed' AND NEW.status = 'reversed'))
)
BEGIN SELECT RAISE(ABORT, 'Posted journal entries cannot be changed. Create a reversal instead.'); END;

CREATE TRIGGER IF NOT EXISTS trg_je_posted_nodelete
BEFORE DELETE ON journal_entries WHEN OLD.status IN ('posted','reversed')
BEGIN SELECT RAISE(ABORT, 'Posted journal entries cannot be deleted. Create a reversal instead.'); END;

CREATE TRIGGER IF NOT EXISTS trg_jl_posted_noupdate
BEFORE UPDATE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = OLD.journal_entry_id) IN ('posted','reversed')
BEGIN SELECT RAISE(ABORT, 'Lines of a posted journal entry cannot be changed.'); END;

CREATE TRIGGER IF NOT EXISTS trg_jl_posted_nodelete
BEFORE DELETE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = OLD.journal_entry_id) IN ('posted','reversed')
BEGIN SELECT RAISE(ABORT, 'Lines of a posted journal entry cannot be deleted.'); END;

CREATE TRIGGER IF NOT EXISTS trg_jl_posted_noinsert
BEFORE INSERT ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = NEW.journal_entry_id) IN ('posted','reversed')
BEGIN SELECT RAISE(ABORT, 'Lines cannot be added to a posted journal entry.'); END;

-- Database-level double-entry check at the moment of posting.
CREATE TRIGGER IF NOT EXISTS trg_je_post_balanced
BEFORE UPDATE OF status ON journal_entries
WHEN NEW.status = 'posted' AND OLD.status = 'draft' AND (
  (SELECT COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0) FROM journal_lines WHERE journal_entry_id = NEW.id) != 0
  OR (SELECT COUNT(*) FROM journal_lines WHERE journal_entry_id = NEW.id) < 2)
BEGIN SELECT RAISE(ABORT, 'Journal entry does not balance: total debits must equal total credits.'); END;

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  vat_number TEXT,
  contact_details TEXT,
  default_account_id TEXT REFERENCES chart_of_accounts(id),
  UNIQUE (organisation_id, name)
);
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  vat_number TEXT,
  contact_details TEXT,
  UNIQUE (organisation_id, name)
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL DEFAULT 'unknown',
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  file_path TEXT NOT NULL,           -- relative to DATA_DIR/uploads, never served directly
  file_hash TEXT NOT NULL,           -- sha256 of the original bytes
  uploaded_by TEXT REFERENCES profiles(id),
  upload_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  processing_status TEXT NOT NULL DEFAULT 'uploaded' CHECK (processing_status IN ('uploaded','extracting','needs_review','processed','failed','archived')),
  processing_error TEXT,
  tax_year INTEGER,
  UNIQUE (organisation_id, file_hash)
);

CREATE TABLE IF NOT EXISTS document_extractions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('ai','parser','manual')),
  extracted_data TEXT NOT NULL,      -- JSON, with per-field confidence and page/location
  confidence_score REAL,
  reviewed_data TEXT,                -- JSON after human review/correction
  reviewed_by TEXT REFERENCES profiles(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('sales','purchase')),
  supplier_id TEXT REFERENCES suppliers(id),
  customer_id TEXT REFERENCES customers(id),
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  due_date TEXT,
  subtotal INTEGER NOT NULL,
  vat_amount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  is_valid_tax_invoice INTEGER NOT NULL DEFAULT 0, -- supports an input VAT claim
  document_id TEXT REFERENCES documents(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('draft','open','paid','void')),
  created_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (total = subtotal + vat_amount)
);
CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(organisation_id, kind, status);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL,
  line_total INTEGER NOT NULL,       -- excl VAT
  vat_code TEXT NOT NULL REFERENCES tax_codes(code),
  vat_amount INTEGER NOT NULL DEFAULT 0,
  account_id TEXT NOT NULL REFERENCES chart_of_accounts(id)
);

CREATE TABLE IF NOT EXISTS invoice_payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  paid_on TEXT NOT NULL
);

-- Receipts / slips paid directly (no supplier account).
CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  supplier_id TEXT REFERENCES suppliers(id),
  expense_date TEXT NOT NULL,
  description TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
  paid_from_account_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
  amount INTEGER NOT NULL,           -- incl VAT
  vat_amount INTEGER NOT NULL DEFAULT 0,
  vat_code TEXT NOT NULL REFERENCES tax_codes(code),
  document_id TEXT REFERENCES documents(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  created_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS fixed_assets (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  acquisition_date TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost > 0),
  asset_account_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0), -- accounting depreciation
  wear_and_tear_years REAL,          -- tax allowance period (e.g. SARS Interpretation Note 47); NULL = not claimed
  disposal_date TEXT,
  document_id TEXT REFERENCES documents(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS depreciation_runs (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  period TEXT NOT NULL,              -- YYYY-MM
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  UNIQUE (organisation_id, period)
);

-- ---------------------------------------------------------------- banking
CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  bank_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  masked_account_number TEXT,        -- only the last 4 digits are stored
  ledger_account_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
  UNIQUE (ledger_account_id)
);

CREATE TABLE IF NOT EXISTS bank_transactions (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  bank_account_id TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  transaction_date TEXT NOT NULL,
  description TEXT NOT NULL,
  reference TEXT,
  amount INTEGER NOT NULL,           -- positive = money in, negative = money out
  balance INTEGER,                   -- running balance from the statement, if given
  fingerprint TEXT NOT NULL,         -- for duplicate-import detection
  document_id TEXT REFERENCES documents(id),
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','matched','excluded')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (bank_account_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_bt_account_date ON bank_transactions(bank_account_id, transaction_date);

CREATE TABLE IF NOT EXISTS reconciliations (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  bank_account_id TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  statement_closing_balance INTEGER NOT NULL,
  ledger_balance INTEGER NOT NULL,
  difference INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
  completed_by TEXT REFERENCES profiles(id),
  completed_at TEXT,
  report TEXT                        -- JSON snapshot of reconciling items
);

CREATE TABLE IF NOT EXISTS reconciliation_matches (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  bank_transaction_id TEXT NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
  journal_line_id TEXT REFERENCES journal_lines(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  match_status TEXT NOT NULL CHECK (match_status IN ('suggested','awaiting_post','confirmed','rejected')),
  match_type TEXT NOT NULL DEFAULT 'manual', -- auto, suggested, manual, created
  score REAL,
  confirmed_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_rm_bt ON reconciliation_matches(bank_transaction_id);
CREATE INDEX IF NOT EXISTS idx_rm_line ON reconciliation_matches(journal_line_id);

-- ---------------------------------------------------------------- tax
CREATE TABLE IF NOT EXISTS tax_rule_versions (
  id TEXT PRIMARY KEY,
  tax_type TEXT NOT NULL,            -- INDIVIDUAL, COMPANY, SBC, VAT, PAYE
  tax_year INTEGER,                  -- SA year of assessment, e.g. 2026 = 1 Mar 2025 – 28 Feb 2026
  rule_version INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  parameters TEXT NOT NULL,          -- JSON consumed by the deterministic engine
  legislative_reference TEXT,
  source_url TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified','superseded')),
  verified_by TEXT REFERENCES profiles(id),
  verified_at TEXT,
  notes TEXT,
  created_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tax_type, tax_year, rule_version)
);

CREATE TRIGGER IF NOT EXISTS trg_rules_verified_immutable
BEFORE UPDATE OF parameters ON tax_rule_versions WHEN OLD.verification_status = 'verified'
BEGIN SELECT RAISE(ABORT, 'A verified tax rule version cannot be edited. Create a new version.'); END;

CREATE TABLE IF NOT EXISTS tax_returns (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  tax_type TEXT NOT NULL,            -- ITR12, ITR14, IRP6, VAT201, EMP201, EMP501
  tax_year INTEGER,
  tax_period TEXT NOT NULL,          -- human label, e.g. "2026", "2026-P1", "2026-03/04"
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validation','awaiting_approval','approved','ready_for_submission','submitted','acknowledged','rejected')),
  inputs TEXT NOT NULL DEFAULT '{}', -- user-confirmed inputs (JSON)
  rule_version_id TEXT REFERENCES tax_rule_versions(id),
  validation TEXT,                   -- JSON {errors:[], warnings:[]}
  prepared_by TEXT REFERENCES profiles(id),
  assigned_practitioner_id TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tr_org ON tax_returns(organisation_id, tax_type);

CREATE TABLE IF NOT EXISTS tax_return_items (
  id TEXT PRIMARY KEY,
  tax_return_id TEXT NOT NULL REFERENCES tax_returns(id) ON DELETE CASCADE,
  field_code TEXT NOT NULL,          -- SARS field / source code where applicable
  label TEXT NOT NULL,
  amount INTEGER NOT NULL,
  schedule TEXT,
  source_reference TEXT,             -- e.g. "journal lines on 4000-4999 for 2025-03-01..2026-02-28"
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tax_calculations (
  id TEXT PRIMARY KEY,
  tax_return_id TEXT NOT NULL REFERENCES tax_returns(id) ON DELETE CASCADE,
  calculation_type TEXT NOT NULL,
  rule_version_id TEXT REFERENCES tax_rule_versions(id),
  engine_version TEXT NOT NULL,
  inputs TEXT NOT NULL,
  results TEXT NOT NULL,
  created_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS tax_payments (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  tax_type TEXT NOT NULL,
  tax_return_id TEXT REFERENCES tax_returns(id),
  payment_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  reference TEXT,
  recorded_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS tax_deadlines (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  tax_type TEXT NOT NULL,
  tax_period TEXT NOT NULL,
  due_date TEXT,
  basis TEXT,                        -- how the date was derived
  notification_status TEXT NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending','notified','done')),
  UNIQUE (organisation_id, tax_type, tax_period)
);

CREATE TABLE IF NOT EXISTS sars_submissions (
  id TEXT PRIMARY KEY,
  tax_return_id TEXT NOT NULL REFERENCES tax_returns(id) ON DELETE CASCADE,
  submission_method TEXT NOT NULL CHECK (submission_method IN ('efiling_manual','branch','isv_api')),
  submission_reference TEXT,
  submission_status TEXT NOT NULL CHECK (submission_status IN ('submitted','acknowledged','rejected')),
  response TEXT,
  submitted_by TEXT NOT NULL REFERENCES profiles(id),
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS tax_assessments (
  id TEXT PRIMARY KEY,
  tax_return_id TEXT NOT NULL REFERENCES tax_returns(id) ON DELETE CASCADE,
  assessment_reference TEXT,
  assessed_amount INTEGER NOT NULL,  -- positive = payable, negative = refund
  assessment_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','disputed')),
  document_id TEXT REFERENCES documents(id),
  recorded_by TEXT REFERENCES profiles(id)
);

-- ---------------------------------------------------------------- AI, approvals, audit
CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES profiles(id),
  agent TEXT NOT NULL,
  task_type TEXT NOT NULL,
  input_reference TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  result TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_recommendations (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  agent_task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
  source TEXT NOT NULL,              -- agent name or 'insights'
  kind TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  basis TEXT NOT NULL DEFAULT 'fact' CHECK (basis IN ('fact','estimate','assumption')),
  confidence REAL,
  record_refs TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT,
  review_status TEXT NOT NULL DEFAULT 'open' CHECK (review_status IN ('open','accepted','dismissed')),
  reviewed_by TEXT REFERENCES profiles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (organisation_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS approval_records (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  approver_id TEXT NOT NULL REFERENCES profiles(id),
  approver_role TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  comments TEXT,
  declaration TEXT,
  resource_hash TEXT,                -- hash of what was approved (e.g. the tax calculation); a later change invalidates it
  approved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS trg_approvals_immutable BEFORE UPDATE ON approval_records
BEGIN SELECT RAISE(ABORT, 'Approval records are immutable.'); END;
CREATE TRIGGER IF NOT EXISTS trg_approvals_nodelete BEFORE DELETE ON approval_records
WHEN (SELECT COUNT(*) FROM organisations WHERE id = OLD.organisation_id) > 0
BEGIN SELECT RAISE(ABORT, 'Approval records cannot be deleted.'); END;

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  organisation_id TEXT,
  user_id TEXT,
  actor TEXT NOT NULL DEFAULT 'user' CHECK (actor IN ('user','agent','system')),
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_logs(organisation_id, created_at);
CREATE TRIGGER IF NOT EXISTS trg_audit_immutable BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit logs are append-only.'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_nodelete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit logs are append-only.'); END;

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  organisation_id TEXT REFERENCES organisations(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','error')),
  message TEXT NOT NULL,
  link TEXT,
  dedupe_key TEXT,
  read_at TEXT,
  emailed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS integration_connections (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_connected',
  configuration_reference TEXT,      -- name of a server-side secret, never the secret itself
  UNIQUE (organisation_id, provider)
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  messages TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS data_requests (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES profiles(id),
  kind TEXT NOT NULL CHECK (kind IN ('access','deletion','correction')),
  details TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','declined')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
