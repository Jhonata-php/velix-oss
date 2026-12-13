/** Funções puras do faxineiro — sem I/O. Ver janitor.util.spec.ts
 * (`npx ts-node src/janitor/janitor.util.spec.ts`). */

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const VOLUME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function isSafeSlug(s: string): boolean {
  return SLUG_RE.test(s);
}

export function isSafeVolumeName(s: string): boolean {
  return VOLUME_RE.test(s);
}

/** Pastas em /opt/velix/apps que não pertencem a nenhum app conhecido nem a
 * um project name reservado. Nome fora do padrão de slug é ignorado — não é
 * pasta que o Velix criou, então não é nossa pra remover. */
export function orphanDirs(lsOutput: string, knownSlugs: Set<string>): string[] {
  return lsOutput
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((name) => isSafeSlug(name) && !knownSlugs.has(name));
}

/** Prune de imagens: `allUnused` = também imagem com tag que nenhum
 * container (nem parado) usa, não só as dangling. Sem filtro `until`: ele
 * compara a data de CRIAÇÃO da imagem (a do build upstream, quase sempre
 * antiga), não a do pull — não protegeria nada. Quem protege a imagem de um
 * deploy em andamento é o chamador, pedindo `allUnused = false`. */
export function imagePruneCommand(allUnused: boolean): string {
  return allUnused ? 'sudo docker image prune -a -f' : 'sudo docker image prune -f';
}

/** "Total reclaimed space: 1.2GB" da saída de `docker ... prune`. */
export function reclaimedSpace(pruneOutput: string): string {
  const m = pruneOutput.match(/Total reclaimed space:\s*(.+)/);
  return m ? m[1].trim() : '';
}

/** diskPercent de server.metrics (ex.: "83%") acima do limite? */
export function diskOverThreshold(diskPercent: unknown, threshold: number): boolean {
  const n = Number(String(diskPercent ?? '').replace('%', ''));
  return Number.isFinite(n) && n > threshold;
}

/** Log de container acima disto é zerado na faxina. */
export const CONTAINER_LOG_MAX_MB = 100;

/**
 * Faxina do SISTEMA (fora do Docker): o que mais enche o disco pequeno de VPS
 * (Oracle, Hetzner, DigitalOcean) depois das imagens.
 *  - logs json dos containers acima de CONTAINER_LOG_MAX_MB — sem rotação
 *    configurada eles crescem pra sempre (um app verboso enche 40 GB);
 *  - journal do systemd acima de 300 MB;
 *  - cache de pacotes do apt/dnf.
 * Cada parte é independente (`;`) e tolera ausência da ferramenta.
 * Saída: linha `logs-truncated=<n>` pra contar quantos logs foram zerados.
 */
export function systemCleanupCommand(): string {
  return [
    `ROOT=$(sudo docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)`,
    `N=0; for f in $(sudo find "$ROOT/containers" -name '*-json.log' -size +${CONTAINER_LOG_MAX_MB}M 2>/dev/null); do sudo truncate -s 0 "$f" && N=$((N+1)); done; echo "logs-truncated=$N"`,
    `command -v journalctl >/dev/null 2>&1 && sudo journalctl --vacuum-size=300M >/dev/null 2>&1`,
    `if command -v apt-get >/dev/null 2>&1; then sudo apt-get clean >/dev/null 2>&1; elif command -v dnf >/dev/null 2>&1; then sudo dnf clean all >/dev/null 2>&1; fi`,
    'true',
  ].join('; ');
}

/**
 * Rotação de log padrão do Docker (10 MB × 3 por container) — só CRIA o
 * /etc/docker/daemon.json quando ele não existe: mesclar num arquivo de
 * terceiro arriscaria quebrar o Docker. Vale pra containers criados depois do
 * próximo restart do Docker (não reiniciamos nada aqui).
 * Saída: `log-rotation=created|exists`.
 */
export function ensureLogRotationCommand(): string {
  return (
    `if sudo test -f /etc/docker/daemon.json; then echo log-rotation=exists; else ` +
    `sudo mkdir -p /etc/docker && echo '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json >/dev/null && echo log-rotation=created; fi`
  );
}

/** `df -B1 --output=used,size /` → bytes usados/total da raiz. */
export const DISK_USAGE_COMMAND = `df -B1 --output=used,size / 2>/dev/null | tail -n 1`;

export function parseDiskUsage(out: string): { used: number; size: number } | null {
  const [used, size] = out.trim().split(/\s+/).map(Number);
  return Number.isFinite(used) && Number.isFinite(size) && size > 0 ? { used, size } : null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.max(0, n)}B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)}KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)}MB`;
  return `${(n / 1024 ** 3).toFixed(1)}GB`;
}

/**
 * Volume que pertence a um projeto do Velix que ainda existe (`<slug>_…`,
 * com ou sem o prefixo duplo do compose). Mesmo sem container nenhum usando
 * — deploy que falhou no meio, `compose down` feito à mão — ele guarda os
 * dados do projeto e NUNCA é apagado pela limpeza.
 */
export function isProtectedVolume(name: string, knownSlugs: Set<string>): boolean {
  for (const slug of knownSlugs) {
    if (name === slug || name.startsWith(`${slug}_`)) return true;
  }
  return false;
}

export interface DockerDfRow {
  type: 'images' | 'containers' | 'volumes' | 'buildCache';
  total: number;
  active: number;
  size: string;
  reclaimable: string;
}

/** `docker system df --format '{{json .}}'` → uma linha por tipo. */
export function parseSystemDf(out: string): DockerDfRow[] {
  const map: Record<string, DockerDfRow['type']> = {
    Images: 'images',
    Containers: 'containers',
    'Local Volumes': 'volumes',
    'Build Cache': 'buildCache',
  };
  const rows: DockerDfRow[] = [];
  for (const line of out.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const j = JSON.parse(t) as { Type?: string; TotalCount?: string | number; Active?: string | number; Size?: string; Reclaimable?: string };
      const type = j.Type ? map[j.Type] : undefined;
      if (!type) continue;
      rows.push({
        type,
        total: Number(j.TotalCount ?? 0) || 0,
        active: Number(j.Active ?? 0) || 0,
        size: j.Size ?? '0B',
        // "1.2GB (45%)" → "1.2GB"
        reclaimable: (j.Reclaimable ?? '0B').replace(/\s*\(.*\)\s*$/, ''),
      });
    } catch {
      /* linha que não é JSON: ignora */
    }
  }
  return rows;
}

/**
 * Prune do cache de build por TAMANHO: mantém só `keepGb` GB dos mais recentes (builds seguintes continuam
 * rápidos) e apaga o resto. O filtro antigo (`until=168h`) só apagava cache com mais de 7 dias, e como o
 * painel se atualiza e faz deploy toda hora, tudo era "recente": o cache chegou a 100 GB e a faxina dizia
 * "0B". `--reserved-space` é o nome atual (Docker 28+); `--keep-storage` o das versões antigas.
 */
export function buildCachePruneCommand(keepGb = 10): string {
  return `sudo docker builder prune -f --reserved-space ${keepGb}GB 2>/dev/null || sudo docker builder prune -f --keep-storage ${keepGb}GB`;
}
