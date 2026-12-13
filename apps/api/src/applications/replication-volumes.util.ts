import { validateVolumeName } from './git-source.util';

import { REPL_LIVE_ROOT } from '../replication/repl-paths';

export { REPL_LIVE_ROOT };

export function bindVolumesToSubvolume(volumeNames: string[], slug: string): string {
  return volumeNames
    .map((vol) =>
      [
        `  ${slug}_${vol}:`,
        `    driver: local`,
        `    driver_opts:`,
        `      type: none`,
        `      o: bind`,
        `      device: ${REPL_LIVE_ROOT}/${slug}/${vol}`,
      ].join('\n'),
    )
    .join('\n');
}

export function subvolumeDirsFor(volumeNames: string[], slug: string): string[] {
  return volumeNames.map((vol) => `${REPL_LIVE_ROOT}/${slug}/${vol}`);
}

/**
 * Move os dados de um volume Docker nomeado pro subvolume btrfs e REMOVE o
 * volume antigo, nesta ordem — o `docker compose` ignora mudança de
 * `driver_opts` num volume que já existe, então sem a remoção o container
 * voltaria no volume velho e o bind nunca valeria (a replicação levaria dados
 * mortos).
 *
 * O caminho de origem sai do PRÓPRIO Docker (`volume inspect -f
 * '{{.Mountpoint}}'`), nunca de `/var/lib/docker/volumes/<real>/_data` chutado:
 * com `data-root` customizado (Docker movido pra outro disco, comum em VPS) o
 * caminho fixo não existe, e um `[ -d ]` em cima dele pulava silenciosamente a
 * cópia e a conferência — o `docker volume rm` no fim destruía o volume vivo.
 *
 * Guardas, nesta ordem:
 *  - sem volume no Docker (já migrado, ou nunca criado) → sai 0 sem tocar em
 *    nada, deixando um toggle que falhou adiante ser tentado de novo;
 *  - destino não-vazio (com o volume ainda existindo) aborta ANTES do
 *    `--delete`: é o segundo disparo do toggle, que apagaria os dados vivos
 *    com a cópia congelada do volume antigo;
 *  - destino vazio com origem não-vazia aborta ANTES do `docker volume rm`
 *    (nunca destruir o único lugar que tem os dados).
 */
export function buildMigrateVolumeCommand(realVolumeName: string, slug: string, vol: string): string {
  const dst = `${REPL_LIVE_ROOT}/${slug}/${vol}/`;
  const marker = precopyMarker(slug, vol);
  return [
    'set -e',
    `SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' ${realVolumeName} 2>/dev/null || true)`,
    `[ -n "$SRC" ] || { echo 'volume Docker ${realVolumeName} não existe, nada a migrar'; exit 0; }`,
    `sudo mkdir -p ${dst}`,
    // Com a pré-cópia (marcador presente) o destino já tem quase tudo — é
    // esperado; sem marcador, destino com dados é segundo disparo do toggle.
    `[ -z "$(sudo ls -A ${dst} 2>/dev/null)" ] || sudo test -e ${marker} || { echo 'destino ${dst} já tem dados e o volume Docker ${realVolumeName} ainda existe — migração anterior interrompida; verifique/limpe ${dst} antes de tentar de novo'; exit 1; }`,
    `sudo rsync -aH --numeric-ids --delete "$SRC/" ${dst}`,
    `[ -n "$(sudo ls -A ${dst})" ] || [ -z "$(sudo ls -A "$SRC")" ] || { echo 'cópia do volume ${realVolumeName} falhou (destino vazio), abortando antes de remover o volume'; exit 1; }`,
    `sudo docker volume rm ${realVolumeName}`,
    `sudo rm -f ${marker}`,
  ].join('\n');
}

/** Marcador de "pré-cópia feita" (fora do diretório do volume, pro `--delete`
 * do rsync não apagá-lo). */
export function precopyMarker(slug: string, vol: string): string {
  return `${REPL_LIVE_ROOT}/${slug}/.velix-precopy-${vol}`;
}

/**
 * Pré-cópia com o serviço AINDA RODANDO: leva o grosso dos dados pro
 * subvolume antes de parar o container, e a cópia final (parado, em
 * `buildMigrateVolumeCommand`) só passa a diferença. Num banco de 37 GB a
 * parada cai de vários minutos pra segundos. A pré-cópia de um banco em uso é
 * inconsistente de propósito — quem vale é a final, feita com ele parado.
 */
export function buildPrecopyVolumeCommand(realVolumeName: string, slug: string, vol: string): string {
  const dst = `${REPL_LIVE_ROOT}/${slug}/${vol}/`;
  const marker = precopyMarker(slug, vol);
  return [
    'set -e',
    `SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' ${realVolumeName} 2>/dev/null || true)`,
    `[ -n "$SRC" ] || { echo 'volume Docker ${realVolumeName} não existe, nada a copiar'; exit 0; }`,
    `sudo mkdir -p ${dst}`,
    `[ -z "$(sudo ls -A ${dst} 2>/dev/null)" ] || sudo test -e ${marker} || { echo 'destino ${dst} já tem dados que não vieram de uma pré-cópia — nada foi mexido'; exit 1; }`,
    `sudo touch ${marker}`,
    // código 24 = arquivo sumiu durante a cópia (normal com o serviço rodando)
    `sudo rsync -aH --numeric-ids --delete "$SRC/" ${dst} || [ $? -eq 24 ]`,
  ].join('\n');
}

/** Tamanho em bytes dos dados de um volume Docker (0 se não existe). */
export function volumeSizeCommand(realVolumeName: string): string {
  return `SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' ${realVolumeName} 2>/dev/null || true); [ -n "$SRC" ] && sudo du -sb "$SRC" | cut -f1 || echo 0`;
}

export interface TopLevelVolume {
  /** Nome curto (`<vol>`) — chave do bind e diretório do subvolume. */
  vol: string;
  /** Nome REAL do volume no Docker, pra achar `/var/lib/docker/volumes/<real>/_data`.
   * Git (`renderGitCompose`) emite `name: <slug>_<vol>` explícito → sem duplo
   * prefixo. Catálogo (`renderCompose`) não emite `name:` → o `-p <slug>` do
   * compose prefixa de novo a chave `<slug>_<vol>` → `<slug>_<slug>_<vol>`. */
  realName: string;
}

/**
 * Volumes nomeados de um compose já renderizado — lê as chaves do bloco
 * top-level `volumes:` (formato `<slug>_<vol>`, ver `renderCompose`/
 * `renderGitCompose`/`mergeComposeFragments`). Ignora linhas mais indentadas
 * exceto um `name:` filho (que fixa o nome real do volume) e para na primeira
 * chave de topo seguinte (`networks:`).
 */
export function topLevelVolumes(composeYaml: string, slug: string): TopLevelVolume[] {
  const lines = composeYaml.split('\n');
  const start = lines.findIndex((l) => l === 'volumes:');
  if (start === -1) return [];
  const out: TopLevelVolume[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (!l.startsWith('  ')) break;
    const key = l.match(/^ {2}(\S+?):\s*$/);
    if (key && key[1].startsWith(`${slug}_`)) {
      const vol = key[1].slice(slug.length + 1);
      const nameLine = (lines[i + 1] ?? '').match(/^ {4}name:\s*(\S+)\s*$/);
      const realName = nameLine ? nameLine[1] : `${slug}_${slug}_${vol}`;
      // Defesa em profundidade: `vol`/`realName` viram caminho em `sudo mkdir`
      // e `sudo rsync` sem aspas. O nome já é validado na entrada (Git) ou vem
      // do manifesto (catálogo); um compose adulterado não passa daqui.
      // LANÇA, não pula: pular deixaria o volume fora do bloco reescrito e o
      // serviço apontando pra um volume que não existe mais no compose.
      if (!validateVolumeName(vol) || !validateVolumeName(realName)) {
        throw new Error(`Nome de volume inválido no compose: "${key[1]}". Corrija o compose desta aplicação antes de replicá-la.`);
      }
      out.push({ vol, realName });
    }
  }
  return out;
}

/**
 * Nomes curtos dos volumes referenciados por UM serviço no compose renderizado.
 * Lê o bloco `  <serviceName>:` e, dentro dele, os itens de `    volumes:` no
 * formato `- <slug>_<vol>:<path>` (ver `renderVolumes` do catálogo e
 * `renderGitCompose`). É a fonte da granularidade por serviço da replicação.
 */
export function serviceVolumeNames(composeYaml: string, slug: string, serviceName: string): string[] {
  const lines = composeYaml.split('\n');
  const startIdx = lines.findIndex((l) => l === `  ${serviceName}:`);
  if (startIdx === -1) return [];
  const out: string[] = [];
  let inVolumes = false;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (!l.startsWith('    ')) break; // dedent → fim do bloco deste serviço
    // O catálogo emite os itens da lista no MESMO recuo da chave
    // (`    volumes:` / `    - <slug>_data:/caminho`) — YAML válido. Tratar
    // esse `-` como sub-chave nova zerava a lista e o serviço parecia não ter
    // volume nenhum (a replicação não migrava os dados do banco).
    if (inVolumes && /^ {4}- /.test(l)) {
      const m = l.match(new RegExp(`^\\s+- ${slug}_(\\S+?):`));
      if (m && validateVolumeName(m[1])) out.push(m[1]);
      continue;
    }
    if (/^ {4}\S/.test(l)) {
      // sub-chave do serviço (`    image:`, `    volumes:`, `    networks:`...)
      inVolumes = l.trim() === 'volumes:';
      continue;
    }
    if (inVolumes) {
      const m = l.match(new RegExp(`^\\s+- ${slug}_(\\S+?):`));
      if (m && validateVolumeName(m[1])) out.push(m[1]);
    }
  }
  return Array.from(new Set(out));
}

/**
 * Converte um compose renderizado pra variante replicada, MAS só os volumes
 * top-level cujos nomes curtos estão em `volumeNames` — os demais ficam como
 * estavam (volume Docker nomeado). É o que dá a granularidade por serviço:
 * migrar só o banco de um projeto deixa o cache do mesmo projeto intacto.
 * Idempotente: reexecutar num compose que já tem o bind reemite o mesmo bloco.
 */
export function rewriteComposeForReplication(composeYaml: string, volumeNames: string[], slug: string): string {
  if (volumeNames.length === 0) return composeYaml;
  const repl = new Set(volumeNames);
  const lines = composeYaml.split('\n');
  const start = lines.findIndex((l) => l === 'volumes:');
  if (start === -1) return composeYaml;

  const out = lines.slice(0, start + 1); // inclui a linha `volumes:`
  let i = start + 1;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') {
      out.push(l);
      continue;
    }
    if (!l.startsWith('  ')) break; // próxima chave de topo (`networks:`) → fim do bloco
    const key = l.match(/^ {2}(\S+?):\s*$/);
    if (!key) {
      out.push(l);
      continue;
    }
    // consome o corpo indentado desta entrada (linhas com 4+ espaços)
    const body: string[] = [];
    while (i + 1 < lines.length && lines[i + 1].startsWith('    ')) {
      body.push(lines[i + 1]);
      i++;
    }
    const short = key[1].startsWith(`${slug}_`) ? key[1].slice(slug.length + 1) : null;
    if (short && repl.has(short)) {
      out.push(bindVolumesToSubvolume([short], slug));
    } else {
      out.push(l, ...body);
    }
  }
  return [...out, ...lines.slice(i)].join('\n');
}

/**
 * Nomes curtos dos volumes top-level que JÁ estão bindados no subvolume btrfs
 * (`device: /var/lib/velix/repl/@live/<slug>/<vol>`) num compose renderizado.
 * É o que diz "os dados deste volume moram no subvolume" — vale mesmo depois
 * de a replicação do serviço ser desligada (os dados não voltam sozinhos pro
 * volume Docker), então um re-render NÃO pode largar esse bind.
 */
export function boundSubvolumeNames(composeYaml: string, slug: string): string[] {
  const prefix = `${REPL_LIVE_ROOT}/${slug}/`;
  const out: string[] = [];
  for (const line of composeYaml.split('\n')) {
    const m = line.match(/^\s+device:\s*(\S+)\s*$/);
    if (m && m[1].startsWith(prefix)) {
      const vol = m[1].slice(prefix.length).replace(/\/$/, '');
      if (vol && !vol.includes('/') && validateVolumeName(vol)) out.push(vol);
    }
  }
  return Array.from(new Set(out));
}

/**
 * Re-render de um fragmento de compose (porta publicada, volume novo, serviço
 * novo na mesma implantação...) parte do manifesto, que não sabe nada de
 * replicação — sem isto o fragmento novo voltava com volume Docker comum e o
 * `up -d --force-recreate` subia o serviço replicado num volume VAZIO (os
 * dados de verdade ficavam parados no subvolume).
 *
 * Mantém bindado: tudo que já estava bindado no fragmento anterior + todos os
 * volumes dos serviços com replicação ligada (inclusive volume recém-criado).
 */
export function preserveSubvolumeBinds(
  prevCompose: string | null | undefined,
  nextCompose: string,
  slug: string,
  replicatedServiceNames: string[],
): { compose: string; boundVolumes: string[] } {
  const bound = new Set(prevCompose ? boundSubvolumeNames(prevCompose, slug) : []);
  for (const name of replicatedServiceNames) {
    for (const vol of serviceVolumeNames(nextCompose, slug, name)) bound.add(vol);
  }
  // só o que ainda existe no compose novo (volume removido sai do bind também)
  const present = new Set(topLevelVolumes(nextCompose, slug).map((v) => v.vol));
  const boundVolumes = Array.from(bound).filter((v) => present.has(v));
  return { compose: rewriteComposeForReplication(nextCompose, boundVolumes, slug), boundVolumes };
}
