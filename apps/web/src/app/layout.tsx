import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { Providers } from '@/components/providers';
import './globals.css';

// Kept in the repo (src/fonts), so a build doesn't depend on Google Fonts.
// All UI text.
const inter = localFont({
  src: '../fonts/inter-latin.woff2',
  weight: '300 600',
  style: 'normal',
  variable: '--font-inter',
  display: 'swap',
});

// Logo (600) and landing hero (300) only.
const fraunces = localFont({
  src: '../fonts/fraunces-italic-latin.woff2',
  weight: '300 600',
  style: 'italic',
  variable: '--font-fraunces',
  display: 'swap',
  adjustFontFallback: 'Times New Roman',
});

export const metadata: Metadata = {
  title: {
    default: 'Stackd: receipt cashback, paid in stock',
    template: '%s · Stackd',
  },
  description:
    "Upload a receipt from McDonald's, Amazon, Nike, Costco and more, and get tokenized shares of the brand back. Up to 4% of every purchase, paid in stock.",
  openGraph: {
    title: 'Stackd: receipt cashback, paid in stock',
    description:
      'Upload a receipt and get tokenized shares of the brand you bought from, sent to your own wallet.',
    type: 'website',
  },
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180' }],
  },
};

export const viewport: Viewport = {
  themeColor: '#F7F5F0',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${fraunces.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
