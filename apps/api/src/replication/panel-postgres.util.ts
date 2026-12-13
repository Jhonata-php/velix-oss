import { PrepStep } from './btrfs-prep.util';

const DEFAULT_MOUNT = '/var/lib/velix/repl';
// Valor real no host — o shell remoto resolve a env; cai em /opt/velix quando não setada.
const DEFAULT_INSTALL_DIR = '${VELIX_INSTALL_DIR:-/opt/velix}';
const PANEL_VOLUME = 'velix_postgres_data';

/**
 * Passos idempotentes pra mover o datadir do Postgres do próprio painel
 * (volume `velix_postgres_data`, projeto compose `velix-system`) pra um
 * subvolume btrfs `@live/velix-postgres` e bindá-lo via
 * `docker-compose.override.yml`. Rodados por SSH a partir de `enableMirror`
 * quando o espelho parte do servidor local — o usuário não marca nada.
 *
 * ponytail: se o replay de WAL a partir do snapshot btrfs crash-consistente
 * se mostrar instável sob carga, promover SÓ este volume pra replicação por
 * streaming do Postgres — não implementado agora.
 */
export function buildPanelPgMigrateSteps(opts?: {
  installDir?: string;
  mountPath?: string;
}): PrepStep[] {
  const installDir = opts?.installDir ?? DEFAULT_INSTALL_DIR;
  const mount = opts?.mountPath ?? DEFAULT_MOUNT;
  const sub = `${mount}/@live/velix-postgres`;
  const data = `${sub}/data`;

  // Entrada de volume a inserir no override — NUNCA o arquivo inteiro.
  const entry = [
    `  ${PANEL_VOLUME}:`,
    '    driver: local',
    '    driver_opts:',
    '      type: none',
    '      o: bind',
    `      device: ${data}`,
  ];
  // `awk -v` (e não `sed -i`): o `0,/re/` e o `\n` na substituição do sed são
  // extensões do GNU, e a inserção precisa funcionar em qualquer awk POSIX.
  const awkInsert = entry.join('\\n');
  const printfArgs = ['', 'volumes:', ...entry].map((l) => `'${l}'`).join(' ');
  const override = `${installDir}/docker-compose.override.yml`;

  return [
    {
      label: 'parar o Postgres do painel',
      command: `cd ${installDir} && sudo docker compose -p velix-system stop postgres`,
    },
    {
      // Container parado continua SEGURANDO o volume, e o `docker volume rm`
      // mais adiante falharia. Removê-lo não perde nada: o `up -d` do fim
      // recria a partir do compose.
      label: 'remover o container do Postgres do painel',
      command: `sudo docker rm -f velix-postgres 2>/dev/null || true`,
    },
    {
      label: 'criar subvolume do Postgres do painel',
      command: `sudo btrfs subvolume show ${sub} >/dev/null 2>&1 || sudo btrfs subvolume create ${sub}`,
    },
    {
      // no dir VAZIO, antes de qualquer dado: os arquivos herdam. Sem compressão,
      // com CoW — sem CoW (chattr +C) travou o kernel no btrfs (ver nocow.util)
      label: 'datadir sem compressão',
      command: `sudo mkdir -p ${data} && sudo btrfs property set ${data} compression none`,
    },
    {
      // ANTES da cópia e ANTES de remover o volume, de propósito: este passo
      // tem caminho de abort próprio, e se ele falhasse DEPOIS do
      // `docker volume rm`, o `up -d postgres` do finally do enableMirror
      // subiria sem bind e sem volume antigo — o Docker criaria um
      // velix_postgres_data VAZIO, o entrypoint da api rodaria
      // `prisma migrate deploy` + seed, e o painel voltaria como instalação
      // NOVA (servidores/apps/usuários sumidos da visão do painel, dados reais
      // parados no subvolume).
      //
      // MERGE, nunca truncar: este arquivo é do instalador (serviço traefik,
      // portas 80/443, labels do painel, velix_letsencrypt, rede velix-proxy).
      // Sobrescrever deixava o painel inacessível no próximo `up -d`. Append
      // cru também não serve — daria uma segunda chave `volumes:` de topo.
      label: 'gravar docker-compose.override.yml',
      command: [
        'set -e',
        `OV="${override}"`,
        `sudo mkdir -p ${installDir}`,
        'sudo touch "$OV"',
        `if sudo grep -q '^  ${PANEL_VOLUME}:' "$OV"; then`,
        `  echo 'bind do Postgres do painel já está no override'`,
        `elif sudo grep -q '^volumes:' "$OV"; then`,
        `  sudo awk -v ins='${awkInsert}' '{ print } /^volumes:[[:space:]]*$/ && !d { print ins; d=1 }' "$OV" | sudo tee "$OV.velix-tmp" >/dev/null`,
        // Só troca o arquivo se a versão nova for MAIOR que a original e tiver
        // a entrada — awk que falhou no meio deixaria um tmp curto, e um `mv`
        // cego aí em cima é exatamente o truncamento que este passo evita.
        // `sudo wc -l "$OV"` e não `sudo wc -l < "$OV"`: o redirecionamento é
        // do shell do CHAMADOR, não do sudo — com o override em 600 root:root
        // e o usuário do SSH sem ser root, ele nem abre o arquivo.
        `  [ "$(sudo wc -l "$OV.velix-tmp" | awk '{print $1}')" -gt "$(sudo wc -l "$OV" | awk '{print $1}')" ] && sudo grep -q '^  ${PANEL_VOLUME}:' "$OV.velix-tmp" || { sudo rm -f "$OV.velix-tmp"; echo 'falha ao mesclar o override, nada foi alterado'; exit 1; }`,
        `  sudo mv "$OV.velix-tmp" "$OV"`,
        'else',
        `  printf '%s\\n' ${printfArgs} | sudo tee -a "$OV" >/dev/null`,
        'fi',
        'sudo chmod 600 "$OV"',
        'sudo chown root:root "$OV"',
      ].join('\n'),
    },
    {
      // Copia, CONFERE que o destino não ficou vazio e SÓ ENTÃO destrói o
      // volume Docker antigo — o compose ignora `driver_opts` num volume que
      // já existe, então sem remover, o Postgres voltaria no volume velho e o
      // bind (e a replicação) nunca valeriam. A remoção ainda é condicionada a
      // o override REALMENTE ter o bind agora: sem essa checagem, qualquer
      // caminho que deixe o override sem a entrada transforma o `up -d` num
      // banco vazio.
      //
      // Origem vem do próprio Docker (`{{.Mountpoint}}`), não de
      // /var/lib/docker/volumes/... chutado — com `data-root` customizado o
      // caminho fixo não existe e a cópia seria pulada em silêncio.
      label: 'copiar o datadir do Postgres do painel',
      command: [
        'set -e',
        `SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' ${PANEL_VOLUME} 2>/dev/null || true)`,
        `[ -n "$SRC" ] || { echo 'volume ${PANEL_VOLUME} não existe, nada a copiar'; exit 0; }`,
        `sudo rsync -aH --delete "$SRC/" ${data}/`,
        `[ -n "$(sudo ls -A ${data})" ] || { echo 'datadir copiado ficou vazio, abortando antes de remover o volume'; exit 1; }`,
        `sudo grep -q '^  ${PANEL_VOLUME}:' "${override}" || { echo 'override sem o bind do Postgres, mantendo o volume Docker'; exit 1; }`,
        `sudo docker volume rm ${PANEL_VOLUME}`,
      ].join('\n'),
    },
    {
      label: 'subir o Postgres do painel no subvolume',
      command: `cd ${installDir} && sudo docker compose -p velix-system up -d postgres`,
    },
  ];
}
