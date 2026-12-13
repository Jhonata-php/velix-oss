import type { HostInstallManifest } from './catalog.util';
import { unifiOsServerManifest } from './manifests/unifi-os-server';

/** Catálogo "instalação oficial no servidor" — separado de OFFICIAL_MANIFESTS
 * (que são todos compose) pra quem só precisa destes não puxar o catálogo inteiro. */
export const HOST_INSTALL_MANIFESTS: HostInstallManifest[] = [unifiOsServerManifest];

export function hostManifest(slug: string): HostInstallManifest | null {
  return HOST_INSTALL_MANIFESTS.find((m) => m.slug === slug) ?? null;
}
