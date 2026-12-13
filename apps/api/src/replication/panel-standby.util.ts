/**
 * Painel reserva (cluster): o que vai pro nó par do servidor do painel pra ele
 * conseguir subir o painel numa queda — funções puras, testáveis sem servidor.
 * Ver docs/superpowers/specs/2026-10-14-painel-reserva-design.md (seção 4).
 */

/**
 * Fora do pacote de código, por nome no topo de /opt/velix: dados, segredos e
 * o que é do próprio nó. `apps` também — dele só vão `api` e `web`, o resto
 * são os projetos implantados (15 GB no NS1), que têm a replicação deles.
 */
export const PANEL_CODE_EXCLUDES = [
  'apps',
  'data',
  'backups',
  'marketing',
  'iso-build',
  '.git',
  '.claude',
  '.superpowers',
  'traefik',
  '.env',
  '.env.*',
  '.velix-local-key',
  '.velix-local-key.pub',
  'docker-compose.override.yml',
  '.panel-*',
  '*.log',
  '.velix-update*',
];

/** Dentro de apps/api e apps/web: dependências e builds, que estão nas imagens. */
const BUILD_EXCLUDES = ['node_modules', '.next', 'dist', '.env', '.env.*'];

const globToRe = (g: string) => g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');

export function panelCodeTarCommand(root: string, out: string): string {
  const skip = PANEL_CODE_EXCLUDES.map(globToRe).join('|');
  const ex = BUILD_EXCLUDES.map((e) => `--exclude='${e}'`).join(' ');
  return `cd ${root} && tar ${ex} -czf ${out} $(ls -A | grep -vxE '${skip}') apps/api apps/web`;
}

const NODE_VARS = ['VELIX_LOCAL_SERVER_ID', 'VELIX_LOCAL_PUBLIC_IP', 'VELIX_LOCAL_NAME', 'VELIX_PANEL_STANDBY'] as const;

/** `.env` do painel com a identidade trocada pela do nó reserva (fase 1). */
export function standbyEnv(env: string, node: { serverId: string; publicIp: string | null; name: string }): string {
  const values: Record<(typeof NODE_VARS)[number], string> = {
    VELIX_LOCAL_SERVER_ID: node.serverId,
    VELIX_LOCAL_PUBLIC_IP: node.publicIp ?? '',
    VELIX_LOCAL_NAME: node.name,
    VELIX_PANEL_STANDBY: 'true',
  };
  let out = env.endsWith('\n') ? env : `${env}\n`;
  for (const k of NODE_VARS) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    out = re.test(out) ? out.replace(re, `${k}=${values[k]}`) : `${out}${k}=${values[k]}\n`;
  }
  return out;
}

/**
 * Override do painel no reserva: sem Traefik próprio (o nó já tem o dele, que
 * serve os projetos), o `web` entra na rede do proxy do nó e o Postgres usa a
 * cópia que a replicação mantém em @live/velix-postgres.
 */
export function renderStandbyOverride(): string {
  return `# Gerado pelo painel (painel reserva do cluster) — não editar à mão.
services:
  web:
    networks:
      - velix_internal
      - velix-proxy
    labels:
      - "traefik.enable=true"
      - "traefik.docker.network=velix-proxy"
      - "traefik.http.routers.velix-http.rule=Host(\`\${VELIX_DOMAIN}\`)"
      - "traefik.http.routers.velix-http.entrypoints=web"
      - "traefik.http.routers.velix-http.middlewares=velix-force-https"
      - "traefik.http.middlewares.velix-force-https.redirectscheme.scheme=https"
      - "traefik.http.middlewares.velix-force-https.redirectscheme.permanent=true"
      - "traefik.http.routers.velix.rule=Host(\`\${VELIX_DOMAIN}\`)"
      - "traefik.http.routers.velix.entrypoints=websecure"
      - "traefik.http.routers.velix.tls=true"
      - "traefik.http.routers.velix.tls.certresolver=velix-le"
      - "traefik.http.routers.velix.middlewares=velix-panel-error-fallback@file"
      - "traefik.http.services.velix.loadbalancer.server.port=3000"

volumes:
  velix_postgres_data:
    driver: local
    driver_opts:
      type: none
      o: bind
      device: /var/lib/velix/repl/@live/velix-postgres/data

networks:
  velix-proxy:
    name: velix-proxy
    external: true
`;
}

/** Rota do domínio do painel no Traefik do nó reserva (arquivo dinâmico).
 * Com a página "Recuperando os serviços" (velix-system-pages.yml, gravado
 * pelo mesmo preparo do vigia) enquanto o painel sobe aqui na queda. */
export function renderPanelRoute(domain: string): string {
  return `http:
  routers:
    velix-panel:
      rule: "Host(\`${domain}\`)"
      entryPoints:
        - websecure
      service: velix-panel
      middlewares:
        - velix-panel-error-fallback
      tls:
        certResolver: velix-le
  services:
    velix-panel:
      loadBalancer:
        servers:
          - url: "http://velix-web:3000"
`;
}

export const STANDBY_UPDATE_SCRIPT = '/usr/local/sbin/velix-self-update';

/**
 * Atualizador do painel no nó reserva — o mesmo pedido do botão "Atualizar"
 * (`.velix-update-request`, ver SelfUpdateService), mas sem rodar o install.sh:
 * aqui /opt/velix é a cópia do painel num nó que já tem Traefik e projetos
 * próprios, e o instalador faria uma instalação completa por cima. Troca só o
 * código do painel (o que PANEL_CODE_EXCLUDES não protege) e reconstrói api e
 * web; o banco fica, as migrações rodam quando a api sobe. Na volta, a origem
 * recebe código e imagens desta versão (PanelStandbyService.syncToOrigin).
 */
export function renderStandbySelfUpdate(installDir = '/opt/velix'): string {
  const skip = PANEL_CODE_EXCLUDES.filter((e) => e !== 'apps').join('|');
  return `#!/usr/bin/env bash
# Gerado pelo painel Velix (painel reserva do cluster) — disparado pelo velix-updater.path.
set -Eeuo pipefail
INSTALL_DIR="${installDir}"
REQUEST="$INSTALL_DIR/.velix-update-request"
STATUS="$INSTALL_DIR/.velix-update-status"
UPDATE_LOG="$INSTALL_DIR/.velix-update.log"
[ -f "$REQUEST" ] || exit 0
requested_by="$(tr ',' '\\n' <"$REQUEST" | grep '"requestedBy"' | cut -d'"' -f4 | head -n1)"
[ -n "$requested_by" ] || requested_by="painel"
requested_at="$(tr ',' '\\n' <"$REQUEST" | grep '"requestedAt"' | cut -d'"' -f4 | head -n1)"
[ -n "$requested_at" ] || requested_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
from_version="$(cat "$INSTALL_DIR/apps/api/VERSION" 2>/dev/null || echo '')"
write_status() {
  printf '{"state":"%s","requestedBy":"%s","fromVersion":"%s","startedAt":"%s","message":"%s","updatedAt":"%s"}\\n' \\
    "$1" "$requested_by" "$from_version" "$requested_at" "$2" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >"$STATUS"
  chmod 644 "$STATUS"
}
fail() { write_status error "$1"; rm -rf "\${package:-}" "\${extract_dir:-}"; exit 1; }
write_status running "Iniciando a atualização"
rm -f "$REQUEST"
: >"$UPDATE_LOG"; chmod 644 "$UPDATE_LOG"

write_status running "Baixando a nova versão"
admin_url="$(awk -F= '$1 == "VELIX_ADMIN_URL" { sub(/^[^=]*=/, ""); print; exit }' "$INSTALL_DIR/.env" 2>/dev/null)"
admin_url="\${admin_url:-https://velix.needbr.com}"
admin_url="\${admin_url%/}"
package="$(mktemp)"
extract_dir="$(mktemp -d)"
curl -fsSL "$admin_url/api/v1/download/latest" -o "$package" >>"$UPDATE_LOG" 2>&1 || fail "Falha ao baixar a nova versão do Velix Cloud"
tar -xzf "$package" -C "$extract_dir" --strip-components=1 >>"$UPDATE_LOG" 2>&1 || fail "Falha ao extrair a nova versão"

# só o código do painel: traefik, apps dos projetos, dados e segredos são do nó
shopt -s dotglob nullglob
for e in "$extract_dir"/*; do
  n="$(basename "$e")"
  case "$n" in apps|${skip}) continue;; esac
  cp -a "$e" "$INSTALL_DIR/" >>"$UPDATE_LOG" 2>&1 || fail "Falha ao aplicar $n"
done
for sub in apps/api apps/web; do
  [ -d "$extract_dir/$sub" ] || continue
  mkdir -p "$INSTALL_DIR/$sub"
  rsync -a --delete --exclude='.env' --exclude='node_modules/' --exclude='.next/' --exclude='dist/' \\
    "$extract_dir/$sub/" "$INSTALL_DIR/$sub/" >>"$UPDATE_LOG" 2>&1 || fail "Falha ao aplicar os arquivos de $sub"
done
rm -rf "$package" "$extract_dir"

write_status running "Reconstruindo e reiniciando os serviços"
cd "$INSTALL_DIR"
docker compose -p velix-system build api web >>"$UPDATE_LOG" 2>&1 || fail "Falha ao reconstruir o painel — veja .velix-update.log"
docker compose -p velix-system up -d --no-deps api web >>"$UPDATE_LOG" 2>&1 || fail "Falha ao reiniciar o painel — veja .velix-update.log"
write_status success "Atualização concluída"
`;
}

/** Units do atualizador (iguais às do install.sh, apontando pro script do reserva). */
export function renderUpdaterUnits(installDir = '/opt/velix'): { path: string; service: string } {
  return {
    path: `[Unit]
Description=Observa pedidos de atualização do painel Velix

[Path]
PathExists=${installDir}/.velix-update-request
Unit=velix-updater.service

[Install]
WantedBy=multi-user.target
`,
    service: `[Unit]
Description=Aplica a atualização do Velix pedida pelo painel
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=${STANDBY_UPDATE_SCRIPT}
TimeoutStartSec=0
`,
  };
}

export interface PanelReady {
  version: string;
  configHash: string;
  preparedAt: string;
}

/** Marcador `/opt/velix/.panel-ready` do reserva. */
export function parsePanelReady(raw: string): PanelReady | null {
  try {
    const j = JSON.parse(raw);
    if (typeof j?.version === 'string' && typeof j.configHash === 'string' && typeof j.preparedAt === 'string') {
      return { version: j.version, configHash: j.configHash, preparedAt: j.preparedAt };
    }
  } catch {
    // marcador ausente ou corrompido: reserva não está pronto
  }
  return null;
}

/**
 * Painel no reserva vira a casa dele (servidor de origem excluído depois da
 * queda — não há pra onde devolver). No nó: sai do modo reserva no `.env`, e
 * o vigia daqui esquece o painel — sem a marca de "assumido" ele não pede
 * devolução nem o painel recria a queda (recordAgentTakeovers); sem manifesto
 * e sem `.panel-ready` ele nunca tenta "assumir" o painel que já é dele. O
 * banco do painel fica marcado como deste nó: a replicação leva ele pro outro.
 * Sem reiniciar — ver adoptRestartCommand.
 */
export function adoptPanelCommand(p: { panelRoot: string; nodeDir: string; mount: string }): string {
  return [
    'set -e',
    `sudo test -f ${p.panelRoot}/.env`,
    `if sudo grep -q '^VELIX_PANEL_STANDBY=' ${p.panelRoot}/.env; then sudo sed -i.velix-bak 's/^VELIX_PANEL_STANDBY=.*/VELIX_PANEL_STANDBY=false/' ${p.panelRoot}/.env && sudo rm -f ${p.panelRoot}/.env.velix-bak; else echo VELIX_PANEL_STANDBY=false | sudo tee -a ${p.panelRoot}/.env >/dev/null; fi`,
    `sudo rm -rf ${p.nodeDir}/taken/velix-system ${p.nodeDir}/apps/velix-system.env ${p.nodeDir}/apps/velix-system.dns ${p.nodeDir}/routes/velix-system ${p.panelRoot}/.panel-ready`,
    `sudo rm -f ${p.mount}/.fenced-velix-postgres && sudo touch ${p.mount}/.own-velix-postgres`,
  ].join('\n');
}

/** api e web de novo com o `.env` novo — em segundo plano: a api que pediu cai junto. */
export function adoptRestartCommand(panelRoot: string): string {
  return `sudo setsid nohup sh -c 'sleep 3; cd ${panelRoot} && docker compose -p velix-system up -d --no-deps --force-recreate api web' >/dev/null 2>&1 < /dev/null &`;
}

/** O que vai pro reserva — postgres junto: sem ele o reserva baixava a imagem na queda (~4 min). */
export const PANEL_IMAGES = ['velix-system-api:latest', 'velix-system-web:latest', 'postgres:16-alpine'] as const;

/**
 * ID de cada imagem do painel ("<imagem> <id>", id vazio = não existe).
 * `docker save`/`load` mantém o ID: reserva em dia tem os mesmos do painel.
 */
export function imageIdsCommand(sudo = false): string {
  const d = sudo ? 'sudo docker' : 'docker';
  return PANEL_IMAGES.map((i) => `echo "${i} $(${d} image inspect -f '{{.Id}}' ${i} 2>/dev/null)"`).join('; ');
}

/** null = a saída não trouxe as imagens (sem docker ou sem acesso) — não dá pra comparar. */
export function parseImageIds(stdout: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const [img, id = ''] = line.trim().split(/\s+/);
    if ((PANEL_IMAGES as readonly string[]).includes(img)) out[img] = id;
  }
  return Object.keys(out).length ? out : null;
}

/** Uma ida só ao reserva: marcador e imagens. */
export function standbyProbeCommand(readyPath: string): string {
  return `sudo cat ${readyPath} 2>/dev/null; echo; echo '##img'; ${imageIdsCommand(true)}`;
}

export function parseStandbyProbe(stdout: string): { ready: PanelReady | null; images: Record<string, string> | null } {
  const [ready, images] = stdout.split(/^##img$/m);
  return { ready: parsePanelReady(ready.trim()), images: images === undefined ? null : parseImageIds(images) };
}

export interface StandbyInspect {
  ready: PanelReady | null;
  /** Versão do painel (a deste nó). */
  version: string;
  configHash: string;
  panelImages: Record<string, string> | null;
  peerImages: Record<string, string> | null;
}

export type StandbyNeed = { kind: 'skip' } | { kind: 'config' | 'full'; reason: string };

const imgName = (i: string) => i.replace(/^velix-system-/, '').replace(/:latest$/, '');

/**
 * O que falta no reserva. Completo quando não tem marcador, está noutra
 * versão ou as imagens não são as do painel (sumiram numa limpeza do Docker,
 * ou o painel foi reconstruído); só a configuração quando ela mudou.
 */
export function standbyNeed(i: StandbyInspect): StandbyNeed {
  if (!i.ready) return { kind: 'full', reason: 'ainda não preparado' };
  if (i.ready.version !== i.version) return { kind: 'full', reason: `na versão ${i.ready.version}, painel na ${i.version}` };
  if (i.panelImages && i.peerImages) {
    const missing = PANEL_IMAGES.filter((img) => i.panelImages![img] && !i.peerImages![img]);
    if (missing.length) return { kind: 'full', reason: `imagens do painel faltando no reserva (${missing.map(imgName).join(', ')})` };
    const old = PANEL_IMAGES.filter((img) => i.panelImages![img] && i.peerImages![img] !== i.panelImages![img]);
    if (old.length) return { kind: 'full', reason: `imagens do reserva diferentes das do painel (${old.map(imgName).join(', ')})` };
  }
  if (i.ready.configHash !== i.configHash) return { kind: 'config', reason: 'configuração do painel mudou' };
  return { kind: 'skip' };
}

/** Identifica o que a tentativa automática foi consertar: mudou, ela tenta de novo. */
export function standbyNeedKey(need: StandbyNeed, i: StandbyInspect): string {
  if (need.kind === 'skip') return '';
  const imgs = PANEL_IMAGES.map((img) => i.panelImages?.[img] ?? '').join(',');
  return `${need.kind}|${i.version}|${i.configHash}|${imgs}`;
}

/**
 * Preparo automático (a cada 5 min e logo depois de atualizar): uma tentativa
 * por situação. Se ela falha, não repete — daí em diante quem tenta é a
 * auto-correção (regra panel-standby), com o limite, o intervalo crescente, o
 * registro e o alerta dela. `pending` = esta tentativa ainda vai acontecer.
 */
export function autoPrepareStep(o: { need: StandbyNeed; key: string; failedKey: string | null; running: boolean }): { run: boolean; pending: boolean } {
  if (o.need.kind === 'skip') return { run: false, pending: false };
  if (o.key === o.failedKey) return { run: false, pending: false };
  return { run: !o.running, pending: true };
}
