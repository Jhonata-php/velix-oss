export interface PrepStep {
  label: string;
  command: string;
}

import { REPL_MOUNT, REPL_IMAGE, RECEIVE_WRAPPER_PATH } from './repl-paths';

const DEFAULT_MOUNT = REPL_MOUNT;
const DEFAULT_IMAGE = REPL_IMAGE;
export { RECEIVE_WRAPPER_PATH };

export function buildPrepSteps(opts: {
  imageSizeGb: number;
  mountPath?: string;
  imagePath?: string;
}): PrepStep[] {
  const mount = opts.mountPath ?? DEFAULT_MOUNT;
  const image = opts.imagePath ?? DEFAULT_IMAGE;
  const size = `${opts.imageSizeGb}G`;
  return [
    {
      // Debian/Ubuntu mínimos (e imagens de VPS enxutas) não trazem
      // `mkfs.btrfs` nem `rsync` — sem isto o "formatar btrfs" falhava com
      // "command not found" e o espelho ficava em ERRO sem explicação útil.
      label: 'instalar btrfs-progs e rsync',
      command:
        'if command -v mkfs.btrfs >/dev/null 2>&1 && command -v rsync >/dev/null 2>&1; then echo "btrfs-progs e rsync já instalados"; ' +
        'elif command -v apt-get >/dev/null 2>&1; then sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq btrfs-progs rsync; ' +
        'elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y -q btrfs-progs rsync; ' +
        'elif command -v yum >/dev/null 2>&1; then sudo yum install -y -q btrfs-progs rsync; ' +
        'else echo "instale btrfs-progs e rsync manualmente (gerenciador de pacotes não reconhecido)"; exit 1; fi',
    },
    {
      // A imagem é esparsa (não ocupa nada ao criar), mas vai enchendo com as
      // cópias — num servidor de produção sem folga isso lotaria o disco e
      // derrubaria as apps de lá. Recusa antes de criar qualquer coisa.
      label: 'verificar espaço em disco',
      command:
        `if [ -f ${image} ]; then echo "imagem já existe, espaço já reservado"; exit 0; fi; ` +
        `FREE=$(df -BG --output=avail "$(dirname ${image})" 2>/dev/null | tail -n 1 | tr -dc '0-9'); ` +
        `[ -z "$FREE" ] && FREE=$(df -BG --output=avail /var/lib 2>/dev/null | tail -n 1 | tr -dc '0-9'); ` +
        `NEED=${opts.imageSizeGb + 5}; ` +
        `if [ -n "$FREE" ] && [ "$FREE" -lt "$NEED" ]; then echo "espaço livre insuficiente: $FREE GB disponíveis, precisa de $NEED GB (${opts.imageSizeGb} GB da cópia + 5 GB de folga). Libere espaço ou escolha um tamanho menor."; exit 1; fi; ` +
        `echo "espaço livre: \${FREE:-?} GB"`,
    },
    { label: 'criar diretório base', command: `sudo mkdir -p ${mount} "$(dirname ${image})"` },
    { label: 'criar imagem loopback', command: `[ -f ${image} ] || sudo truncate -s ${size} ${image}` },
    {
      label: 'formatar btrfs',
      command: `sudo blkid ${image} | grep -q 'TYPE="btrfs"' || sudo mkfs.btrfs -q ${image}`,
    },
    {
      label: 'montar',
      command: `mountpoint -q ${mount} || sudo mount -o loop,compress=zstd:1 ${image} ${mount}`,
    },
    {
      label: 'registrar no fstab',
      command: `grep -qF ${image} /etc/fstab || echo '${image} ${mount} btrfs loop,nofail,compress=zstd:1 0 0' | sudo tee -a /etc/fstab`,
    },
    {
      label: 'criar subvolumes de trabalho',
      command:
        `sudo btrfs subvolume show ${mount}/@live >/dev/null 2>&1 || sudo btrfs subvolume create ${mount}/@live; ` +
        `sudo btrfs subvolume show ${mount}/@snapshots >/dev/null 2>&1 || sudo btrfs subvolume create ${mount}/@snapshots`,
    },
  ];
}


/**
 * Linha do `authorized_keys` do STANDBY pra chave de replicação do primário.
 *
 * `command=` com um caminho FIXO: o que o primário manda nunca vira comando,
 * só chega ao wrapper em `$SSH_ORIGINAL_COMMAND`, que valida o nome do
 * subvolume antes de tocar em qualquer coisa. A versão anterior casava um
 * prefixo e fazia `eval "$SSH_ORIGINAL_COMMAND"` — `sudo btrfs receive
 * /var/lib/velix/repl/; rm -rf /` passava no prefixo e rodava como root.
 */
export function restrictedAuthorizedKeysLine(pubKey: string): string {
  return `command="${RECEIVE_WRAPPER_PATH}",no-port-forwarding,no-agent-forwarding,no-pty,no-X11-forwarding ${pubKey.trim()}`;
}

export function buildGrowImageCommand(
  newSizeGb: number,
  imagePath = DEFAULT_IMAGE,
  mountPath = DEFAULT_MOUNT,
): string {
  return (
    `sudo truncate -s ${newSizeGb}G ${imagePath} && ` +
    `sudo losetup -c "$(sudo losetup -j ${imagePath} | cut -d: -f1)" && ` +
    `sudo btrfs filesystem resize max ${mountPath}`
  );
}

/** Lê, numa linha só: espaço livre estimado dentro do btrfs, espaço usado
 * nele, tamanho da imagem e espaço livre no disco que guarda a imagem. */
export function capacityProbeCommand(imagePath = DEFAULT_IMAGE, mountPath = DEFAULT_MOUNT): string {
  return (
    `U=$(sudo btrfs filesystem usage -b ${mountPath} 2>/dev/null); ` +
    `FREE=$(echo "$U" | awk '/Free \\(estimated\\)/{print $3; exit}'); ` +
    `USED=$(echo "$U" | awk '/^ *Used:/{print $2; exit}'); ` +
    `IMG=$(sudo stat -c %s ${imagePath} 2>/dev/null || echo 0); ` +
    `HOST=$(df -B1 --output=avail "$(dirname ${imagePath})" | tail -n 1 | tr -dc '0-9'); ` +
    `echo "VELIX_CAP \${FREE:-0} \${USED:-0} \${IMG:-0} \${HOST:-0}"`
  );
}

export interface CapacityProbe {
  fsFree: number;
  fsUsed: number;
  imageSize: number;
  hostAvail: number;
}

export function parseCapacityProbe(out: string): CapacityProbe | null {
  const m = out.match(/VELIX_CAP (\d+) (\d+) (\d+) (\d+)/);
  if (!m) return null;
  return { fsFree: Number(m[1]), fsUsed: Number(m[2]), imageSize: Number(m[3]), hostAvail: Number(m[4]) };
}

const GiB = 1024 ** 3;
/** Folga mínima que fica livre no disco do servidor depois de tudo — encher
 * o disco derruba as apps de lá. */
export const HOST_RESERVE_BYTES = 5 * GiB;

/**
 * Decide se cabe `needBytes` a mais no btrfs. A imagem é esparsa: aumentar o
 * tamanho dela não ocupa nada na hora, mas os dados que entrarem ocupam o
 * disco de verdade — por isso a conta que vale é o livre do disco do
 * servidor, não o tamanho da imagem.
 */
export function planCapacity(
  probe: CapacityProbe,
  needBytes: number,
): { ok: true; growToGb: number | null } | { ok: false; missingBytes: number } {
  const want = Math.ceil(needBytes * 1.1) + 2 * GiB; // 10% + 2 GB de folga pro histórico
  // Espaço "livre" dentro da imagem esparsa ainda não existe no disco: tudo
  // que entrar ocupa o disco do servidor, então a conta é sempre contra ele.
  const hostNeeded = want + HOST_RESERVE_BYTES;
  if (probe.hostAvail < hostNeeded) {
    return { ok: false, missingBytes: hostNeeded - probe.hostAvail };
  }
  if (probe.fsFree >= want) return { ok: true, growToGb: null };
  const growToGb = Math.ceil((probe.imageSize + (want - probe.fsFree)) / GiB);
  return { ok: true, growToGb };
}

export function formatGb(bytes: number): string {
  return `${(bytes / GiB).toFixed(bytes < 10 * GiB ? 1 : 0).replace('.', ',')} GB`;
}

/** Pouco livre DENTRO da imagem: menos de 15% (mínimo 3 GB). */
export function imageLow(probe: CapacityProbe): boolean {
  return probe.imageSize > 0 && probe.fsFree < Math.max(probe.imageSize * 0.15, 3 * GiB);
}

/**
 * Crescimento automático da imagem btrfs: quando o espaço livre DENTRO dela cai abaixo de 15% (mínimo 3 GB),
 * aumenta em 50% (mínimo 10 GB), limitado ao que o disco do servidor aguenta sem passar da folga de segurança.
 * A imagem é esparsa, então aumentar não ocupa nada na hora — só os dados que entrarem. Devolve o novo
 * tamanho em GB, ou null quando não precisa (ou quando o disco não tem folga pra crescer).
 */
export function planAutoGrow(probe: CapacityProbe): number | null {
  if (!imageLow(probe)) return null;
  const headroom = probe.hostAvail - HOST_RESERVE_BYTES;
  const step = Math.min(Math.max(probe.imageSize * 0.5, 10 * GiB), headroom);
  if (step < 1 * GiB) return null;
  return Math.ceil((probe.imageSize + step) / GiB);
}
