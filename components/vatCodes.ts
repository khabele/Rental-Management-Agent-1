// VAT codes offered in forms. Kept out of client modules so server components can use the list too.
export const VAT_CODES = [
  ['S', 'S – Standard 15% (sales)'], ['Z', 'Z – Zero-rated'], ['ZE', 'ZE – Zero-rated export'], ['E', 'E – Exempt'],
  ['IS', 'IS – Standard input 15%'], ['IC', 'IC – Capital goods input 15%'], ['IN', 'IN – No VAT / not claimable'], ['ID', 'ID – Disallowed input (e.g. entertainment)'], ['NA', 'NA – Outside the VAT system'],
] as const;
