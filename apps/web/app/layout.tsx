import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from 'next-themes';
import { Inter } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });

export const metadata: Metadata = {
  title: 'Velix',
  description: 'Controle. Continuidade. Disponibilidade.',
  manifest: '/manifest.webmanifest',
  applicationName: 'Velix',
  appleWebApp: { capable: true, title: 'Velix', statusBarStyle: 'black-translucent' },
  // Declarar `icons` aqui substitui o app/icon.png automático — por isso o
  // favicon vai junto, explícito.
  icons: { icon: [{ url: '/favicon.png', type: 'image/png' }], apple: '/pwa/icon-180.png' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f5f6fb' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0c15' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning className={inter.variable}>
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
