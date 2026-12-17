// Configurable reference data: roles, permissions, entity types, tax types and plans.

export const ROLES = {
  owner: 'Business owner',
  individual: 'Individual taxpayer',
  bookkeeper: 'Bookkeeper',
  accountant: 'Accountant',
  tax_practitioner: 'Tax practitioner',
  approver: 'Approver',
  read_only: 'Read-only',
} as const;
export type Role = keyof typeof ROLES;

export const PERMISSIONS = {
  view: 'View records and reports',
  capture: 'Upload documents, capture transactions, draft journals, reconcile',
  post: 'Approve and post journal entries, create reversals',
  prepare_tax: 'Prepare tax calculations and returns',
  approve_tax: 'Approve tax returns and sign the declaration',
  submit_tax: 'Record submission to SARS and acknowledgements',
  manage_org: 'Edit organisation details, banking, members and client access',
  manage_clients: 'Manage practice clients and staff assignments',
  export: 'Export reports and data',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ['view', 'capture', 'post', 'prepare_tax', 'approve_tax', 'submit_tax', 'manage_org', 'manage_clients', 'export'],
  individual: ['view', 'capture', 'post', 'prepare_tax', 'approve_tax', 'submit_tax', 'manage_org', 'export'],
  accountant: ['view', 'capture', 'post', 'prepare_tax', 'manage_clients', 'export'],
  bookkeeper: ['view', 'capture', 'export'],
  tax_practitioner: ['view', 'capture', 'prepare_tax', 'approve_tax', 'submit_tax', 'export'],
  approver: ['view', 'approve_tax', 'submit_tax', 'export'],
  read_only: ['view'],
};

/** Roles whose approval counts as the taxpayer's own declaration (they may approve a return they prepared). */
export const TAXPAYER_ROLES: Role[] = ['owner', 'individual'];

export const ENTITY_TYPES = {
  individual: 'Individual taxpayer',
  sole_proprietor: 'Sole proprietor',
  private_company: 'Private company (Pty) Ltd',
  public_company: 'Public company (Ltd)',
  close_corporation: 'Close corporation (CC)',
  trust: 'Trust',
  partnership: 'Partnership',
  npo: 'Non-profit organisation',
  accounting_practice: 'Accounting / tax practice',
} as const;
export type EntityType = keyof typeof ENTITY_TYPES;
export const COMPANY_TYPES: EntityType[] = ['private_company', 'public_company', 'close_corporation'];
export const PERSON_TYPES: EntityType[] = ['individual', 'sole_proprietor'];

export const RETURN_TYPES = {
  ITR12: { name: 'ITR12 – Individual income tax', entity: 'person' },
  ITR14: { name: 'ITR14 – Company income tax', entity: 'company' },
  IRP6: { name: 'IRP6 – Provisional tax', entity: 'any' },
  VAT201: { name: 'VAT201 – VAT return', entity: 'any' },
  EMP201: { name: 'EMP201 – Monthly employer declaration', entity: 'any' },
  EMP501: { name: 'EMP501 – Employer reconciliation', entity: 'any' },
} as const;
export type ReturnType = keyof typeof RETURN_TYPES;

export const RETURN_STATUSES = {
  draft: 'Draft',
  validation: 'Validation',
  awaiting_approval: 'Awaiting approval',
  approved: 'Approved',
  ready_for_submission: 'Ready for submission',
  submitted: 'Submitted',
  acknowledged: 'Acknowledged',
  rejected: 'Rejected by SARS – correction needed',
} as const;
export type ReturnStatus = keyof typeof RETURN_STATUSES;

export const DOCUMENT_TYPES = {
  supplier_invoice: 'Supplier invoice',
  customer_invoice: 'Customer invoice',
  receipt: 'Receipt / till slip',
  bank_statement: 'Bank statement',
  irp5: 'IRP5 / IT3(a) certificate',
  medical_aid_certificate: 'Medical aid tax certificate',
  retirement_annuity_certificate: 'Retirement annuity certificate',
  donation_certificate: 'Section 18A donation certificate',
  investment_certificate: 'IT3(b) / investment income certificate',
  loan_statement: 'Loan statement',
  sars_assessment: 'SARS assessment',
  other: 'Other supporting document',
  unknown: 'Not yet classified',
} as const;
export type DocumentType = keyof typeof DOCUMENT_TYPES;

export const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
};
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export const PLANS = [
  { code: 'starter', name: 'Starter', price: 0, max_members: 1, docs: 50, clients: 0,
    features: ['One individual or business', 'Basic bookkeeping', '50 documents processed / month', 'Financial reports'] },
  { code: 'small_business', name: 'Small Business', price: null, max_members: 10, docs: 500, clients: 0,
    features: ['Multiple users', 'Bank reconciliation', 'Tax preparation', 'AI bookkeeping', 'Monthly reports'] },
  { code: 'practice', name: 'Accounting Practice', price: null, max_members: 50, docs: 5000, clients: 500,
    features: ['Multiple clients', 'Staff assignments', 'Approval workflows', 'Client dashboards', 'Portfolio management'] },
  { code: 'enterprise', name: 'Enterprise', price: null, max_members: null, docs: null, clients: null,
    features: ['Advanced permissions', 'Custom workflows', 'Higher processing limits', 'Integration capabilities'] },
] as const;
