import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { FeedbackProvider } from '../components/ui';
import './globals.css';

const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' });

export const metadata: Metadata = {
  title: { default: 'Water Refill Operations', template: '%s · Water Refill' },
  description: 'Operations dashboard for the Water Refill Machine fleet',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-slate-50 font-sans text-slate-900 antialiased">
        <FeedbackProvider>{children}</FeedbackProvider>
      </body>
    </html>
  );
}
