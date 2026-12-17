'use client';
import { useState } from 'react';
import { Field, Input, Select } from './ui';
import { ENTITY_TYPES } from '@/lib/constants.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

type Org = Partial<{
  name: string; trading_name: string | null; entity_type: string; registration_number: string | null; tax_reference: string | null; vat_number: string | null;
  paye_reference: string | null; financial_year_end_month: number; vat_period_months: number | null; address: string | null; contact_email: string | null; contact_phone: string | null;
}>;

/** Organisation details form fields; shows only what applies to the chosen entity type. */
export function OrgFields({ org = {}, lockType = false }: { org?: Org; lockType?: boolean }) {
  const [type, setType] = useState(org.entity_type ?? 'private_company');
  const [vat, setVat] = useState(org.vat_number ?? '');
  const person = type === 'individual';
  const practice = type === 'accounting_practice';
  return (
    <>
      <Field label="Type">
        {lockType ? (
          <><input type="hidden" name="entity_type" value={type} /><Input value={ENTITY_TYPES[type as keyof typeof ENTITY_TYPES] ?? type} disabled /></>
        ) : (
          <Select name="entity_type" value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(ENTITY_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        )}
      </Field>
      <Field label={person ? 'Your full name' : 'Registered name'}><Input name="name" defaultValue={org.name ?? ''} required /></Field>
      {!person && <Field label="Trading name (optional)"><Input name="trading_name" defaultValue={org.trading_name ?? ''} /></Field>}
      {!person && !practice && <Field label="CIPC registration number (optional)"><Input name="registration_number" defaultValue={org.registration_number ?? ''} placeholder="2019/123456/07" /></Field>}
      {!practice && (
        <>
          <Field label="SARS income tax reference" hint="10 digits. Leave blank if you don't have it yet."><Input name="tax_reference" defaultValue={org.tax_reference ?? ''} inputMode="numeric" /></Field>
          <Field label="Financial year end">
            <Select name="financial_year_end_month" defaultValue={String(org.financial_year_end_month ?? 2)} disabled={person}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </Select>
            {person && <input type="hidden" name="financial_year_end_month" value="2" />}
          </Field>
          {!person && (
            <>
              <Field label="VAT number (if VAT registered)" hint="10 digits starting with 4."><Input name="vat_number" value={vat} onChange={(e) => setVat(e.target.value)} inputMode="numeric" /></Field>
              {vat.trim() && (
                <Field label="VAT period" hint="Category A/B returns are every 2 months; category C monthly.">
                  <Select name="vat_period_months" defaultValue={String(org.vat_period_months ?? 2)}>
                    <option value="1">Monthly</option><option value="2">Every two months</option><option value="4">Every four months</option><option value="6">Every six months</option><option value="12">Annually</option>
                  </Select>
                </Field>
              )}
              <Field label="PAYE reference (if you have employees)" hint="10 digits starting with 7."><Input name="paye_reference" defaultValue={org.paye_reference ?? ''} inputMode="numeric" /></Field>
            </>
          )}
        </>
      )}
      <Field label="Contact email (optional)"><Input name="contact_email" type="email" defaultValue={org.contact_email ?? ''} /></Field>
      <Field label="Contact phone (optional)"><Input name="contact_phone" defaultValue={org.contact_phone ?? ''} /></Field>
      <Field label="Address (optional)" wide><Input name="address" defaultValue={org.address ?? ''} /></Field>
    </>
  );
}
