import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'TaxPilot SA', template: '%s · TaxPilot SA' },
  description: 'AI-assisted bookkeeping, reconciliation and SARS tax compliance for South African businesses, individuals and accounting practices.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#123826' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">{children}</body>
    </html>
  );
}
