import type { Metadata } from 'next';

/** Manifesto próprio (servido pela API com o título escolhido): instalar
 * a partir daqui cria o app "Status", que abre direto nesta página. */
export const metadata: Metadata = {
  title: 'Status',
  manifest: '/api/status-page/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'Status', statusBarStyle: 'black-translucent' },
};

export default function StatusLayout({ children }: { children: React.ReactNode }) {
  return children;
}
