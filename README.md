# TaxPilot SA

AI-assisted bookkeeping, accounting and tax compliance for South African businesses, individuals and accounting practices.

**The AI prepares; people decide.** The assistant can read documents, draft journals and invoices, suggest bank matches, prepare return
drafts and explain figures. It cannot post entries, approve or submit returns, sign declarations, change banking details or tax references,
or delete posted records. The server enforces these limits, not the prompt.

## Stack

| Part | Choice |
|---|---|
| Web app | Next.js 16 (App Router, server actions), React 19, Tailwind |
| Data | SQLite via Node's built-in `node:sqlite` (one file in `DATA_DIR`); money stored as integer cents |
| AI | Claude API (`@anthropic-ai/sdk`): a supervisor agent with six specialists (document, bookkeeping, reconciliation, tax, compliance, reporting) |
| Tax calculations | Deterministic engine (`lib/tax/engine.ts`) driven by versioned rule sets with effective dates; the AI never calculates tax |
| Exports | Excel (`.xlsx`) and CSV; print-to-PDF for every report and return |

## Run it

Requires Node 22.13 or later.

```bash
npm install
cp .env.example .env.local     # optional: add ANTHROPIC_API_KEY, SMTP settings
npm run dev                    # http://localhost:3000
```

Production: `npm run build && npm start`. Put it behind HTTPS. Back up `DATA_DIR` (the database and uploaded documents).

### Demo data

```bash
npm run demo
```

This creates a fictional company and a fictional practice, both flagged as demo organisations. Every page in them shows a banner saying the figures are not real.
Sign in as `owner@demo.taxpilot.local`, `bookkeeper@demo.taxpilot.local` or `practitioner@demo.taxpilot.local`; the password is `DemoPassword1`.

### Platform admin

Tax rule versions ship **unverified**. A return cannot be approved until a tax practitioner who is a platform admin has checked the rule
against the SARS source and marked it verified (Tax returns → Tax rules). To grant admin rights on the server:

```bash
npm run admin -- person@example.com            # add --revoke to remove
```

## Tests

```bash
npm test        # service-layer integration tests + tax engine + agent tools (no API key needed)
npm run lint    # TypeScript check
```

## What is in it

- **Workspaces:** business owners, individuals and accounting practices. One login can belong to many organisations.
  A practice reaches a client's records only after the client enters the practice's code, and only for staff the practice assigns (with an optional expiry). Either side can end access at once.
- **Roles:** owner, individual, accountant, bookkeeper, tax practitioner, approver and read-only (see `lib/constants.ts`).
  Bookkeepers draft but cannot post. Whoever prepares a return cannot also approve it, unless they are the taxpayer.
- **Documents:** PDF, image, CSV and XLSX uploads (`.xls` is not supported). The file type is checked from its contents, duplicates are detected, and optional AI extraction needs the organisation's consent and goes to human review.
- **Books:** chart of accounts, double-entry journals (draft → posted), immutable posted entries with reversals, sales and purchase invoices with VAT, expenses, fixed assets and depreciation.
- **Bank:** statement import (CSV/XLSX, column detection), duplicate protection, exact-match auto-reconciliation, suggestions and categorisation. A reconciliation with an unexplained difference cannot be completed.
- **Reports:** income statement, balance sheet, cash flow, trial balance, aged debtors and creditors, fixed asset register and general ledger. All export to Excel or CSV.
- **Tax:** ITR12, ITR14, IRP6, VAT201, EMP201 and EMP501 drafts, plus a deadline calendar. The workflow runs Draft → Awaiting approval → Approved → Ready for submission → Submitted → Acknowledged, with a correction path.
  Approval requires a declaration and a password re-check, and is tied to a hash of the calculation, so any later change voids it.
  Submission to SARS is **recorded manually** after you file on eFiling. TaxPilot stores no SARS credentials, passwords or OTPs and does not automate eFiling.
- **Compliance and insights:** deadline tracking, missing tax invoices, unreconciled items, registration prompts and financial trends. Notifications appear in-app and, if SMTP is set, by email.
- **Audit trail:** append-only, enforced by database triggers. Every action records who did it (person, AI or system) and when.
- **POPIA:** AI consent switch per organisation, ID and account numbers masked before text reaches the AI, bank account numbers stored as the last 4 digits only, data-subject request log, privacy notice.
- **Plans:** Starter, Small Business, Practice and Enterprise limits. No payment is collected in this version.

## Before using it for real returns

- **Verify every tax rule version** (Tax returns → Tax rules) against current SARS publications. The values in `lib/reference.ts` were entered from public sources and must be checked. The 2027 individual table is a placeholder copied from 2026 until the Budget is published.
- Check the VAT201 field mapping, filing-season dates and due-date rules against SARS's current guides. Public holidays are not modelled.
- AI extraction and the assistant are disabled until `ANTHROPIC_API_KEY` is set. Their output is always a draft for a person to review.
