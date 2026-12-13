/** Funções puras do backup de volume Docker — sem I/O, testáveis sem
 * servidor. Irmã de `database-backup.util.ts` (dump de banco); aqui o
 * "dump" é o volume inteiro, arquivo por arquivo, via tar. */
import { randomBytes } from 'crypto';
import { shellSingleQuote } from '../database/mysql.util';

export type MountType = 'volume' | 'bind';

export interface ContainerVolumeMount {
  /** Identidade estável (nome do volume, ou caminho do host sanitizado pra
   * bind mount) — usada em nome de arquivo e como chave de configuração. */
  name: string;
  /** O que de fato entra em `docker run -v <source>:...` — nome do volume
   * ou o caminho absoluto no host, sem sanitizar. */
  source: string;
  /** Caminho onde está montado dentro do container — só informativo pra UI. */
  destination: string;
  type: MountType;
}

/** Bind mount vira nome de arquivo/chave a partir do caminho do host —
 * `/opt/app/data` -> `opt-app-data`. Sem isto, o caminho inteiro (com `/`)
 * quebraria tanto o nome do arquivo de backup quanto a chave única no banco. */
function sanitizeBindPath(hostPath: string): string {
  const clean = hostPath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (clean || 'bind').slice(0, 80);
}

/**
 * `docker inspect <container> --format '{{json .Mounts}}'` devolve todos os
 * mounts. Cobre os dois tipos que fazem sentido pra backup: volume Docker de
 * verdade (`Name`, anônimos incluídos — têm Name também, um hash, funcionam
 * igual) e bind mount (`Source`, o caminho no host) — muito serviço
 * implantado por Dockerfile/compose próprio guarda dado persistente em bind
 * mount, não em volume nomeado, e ficava de fora até agora.
 */
export function parseContainerVolumeMounts(inspectJson: string): ContainerVolumeMount[] {
  let mounts: Array<{ Type?: string; Name?: string; Source?: string; Destination?: string }>;
  try {
    mounts = JSON.parse(inspectJson);
  } catch {
    return [];
  }
  if (!Array.isArray(mounts)) return [];

  const result: ContainerVolumeMount[] = [];
  for (const m of mounts) {
    if (m.Type === 'volume' && m.Name) {
      result.push({ name: m.Name, source: m.Name, destination: m.Destination ?? '', type: 'volume' });
    } else if (m.Type === 'bind' && m.Source) {
      result.push({ name: sanitizeBindPath(m.Source), source: m.Source, destination: m.Destination ?? '', type: 'bind' });
    }
  }
  return result;
}

/** Nome de arquivo com timestamp completo — mesmo padrão de
 * `database-backup.util.ts#backupFileName`, extensão .tar.gz em vez de .sql.gz. */
export function backupFileName(volumeName: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(3).toString('hex');
  return `${volumeName}-${stamp}-${suffix}.tar.gz`;
}

/**
 * Comando completo executado por SSH pra tarear o volume/bind mount inteiro:
 * sobe um container Alpine descartável (`--rm`), monta a origem só-leitura
 * em `/velix-backup-src`, empacota tudo com tar+gzip e grava no tmp remoto.
 *
 * A guarda antes do `docker run` muda por tipo:
 * - volume: `docker volume inspect` primeiro — montar um volume que não
 *   existe cria um novo volume ANÔNIMO vazio na hora, silenciosamente — sem
 *   essa checagem o backup "funcionaria" (exit 0) e geraria um .tar.gz vazio
 *   pra sempre, sem nenhum sinal de erro.
 * - bind: `test -d` no caminho do host — sem volume nenhum criado à toa
 *   nesse caso (bind mount de origem inexistente só falharia o `docker run`
 *   com erro claro), mas confere de qualquer forma pelo mesmo motivo: um
 *   erro cedo e explícito é melhor que um .tar.gz vazio sem pista nenhuma.
 *
 * `set -o pipefail` seria inútil aqui sozinho (não há pipe entre dois
 * comandos que possam falhar independente — o `>` já falha o `bash -c` se o
 * docker run falhar), mas mantido por consistência com `dumpPipelineCommand`.
 */
export function tarPipelineCommand(source: string, mountType: MountType, remoteTmp: string): string {
  const quotedSource = shellSingleQuote(source);
  const guard = mountType === 'bind' ? `test -d ${quotedSource} && ` : `sudo docker volume inspect ${quotedSource} >/dev/null && `;
  const inner =
    `set -o pipefail; umask 077; ` +
    guard +
    `sudo docker run --rm -v ${quotedSource}:/velix-backup-src:ro alpine:3.20 ` +
    `sh -c 'tar czf - -C /velix-backup-src .' > ${remoteTmp} && chmod 600 ${remoteTmp}`;
  return `bash -c ${shellSingleQuote(inner)}`;
}

/** Move o backup do /tmp pra pasta persistente do projeto — mesmo padrão de
 * `moveToBackupDirCommand` do backup de banco, pasta compartilhada
 * (`backups/`) reaproveitada pelos dois tipos de backup. */
export function moveToBackupDirCommand(backupDir: string, remoteTmp: string, fileName: string): string {
  const target = `${backupDir}/${fileName}`;
  return `sudo mkdir -p ${shellSingleQuote(backupDir)} && sudo mv ${shellSingleQuote(remoteTmp)} ${shellSingleQuote(target)}`;
}

/** Retenção por dias, restrita aos backups DESTE volume — mesmo raciocínio de
 * âncora no timestamp ISO que `pruneBackupsCommand` do backup de banco usa,
 * pra não confundir `dados` com `dados-2` num glob por prefixo. */
export function pruneBackupsCommand(backupDir: string, volumeName: string, retentionDays: number): string {
  const pattern = `${volumeName}-????-??-??T*.tar.gz`;
  const quotedDir = shellSingleQuote(backupDir);
  return `test -d ${quotedDir} && sudo find ${quotedDir} -name ${shellSingleQuote(pattern)} -mtime +${Math.trunc(retentionDays)} -delete`;
}
