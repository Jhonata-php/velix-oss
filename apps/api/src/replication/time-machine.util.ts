/**
 * Máquina do tempo da replicação: os snapshots que o ciclo já tira a cada
 * minuto em `@snapshots/<projeto>` (ver pruneFunctions) viram pontos de
 * restauração. Daqui saem:
 *  - o script `velix-tm` que roda NO servidor (listar, clonar um ponto,
 *    descartar a cópia, restaurar o projeto guardando o estado atual antes);
 *  - o `docker run` da cópia isolada (montado a partir do `docker inspect` do
 *    container de verdade, só com os dados trocados pelo clone);
 *  - a checagem "o banco subiu e responde" e a consulta da cópia.
 */
import { REPL_MOUNT, TM_SCRIPT_PATH } from './repl-paths';
import { UNDO_KEEP_DAYS } from './replication-daemon.template';

export { TM_SCRIPT_PATH };
/** Prefixo dos containers temporários — o `gc_sandboxes` do ciclo só mexe nestes. */
export const SANDBOX_PREFIX = 'velix-tm-';
/** Nome AAAAMMDDTHHMMSSZ dos snapshots. */
export const SNAP_RE = /^\d{8}T\d{6}Z$/;

/**
 * `velix-tm.sh <comando> ...` — roda como root no servidor.
 *
 *  list <sub>                   → "OWN 1|0", "S <ts>" (pontos), "U <ts>" (desfazer), "R <ts>" (cópia recebida)
 *  clone <sub> <ponto> <id>     → @sandbox/<id> gravável a partir do ponto (sem tocar em produção)
 *  drop <id>                    → remove o container velix-tm-<id> e o clone
 *  restore <sub> <ponto> <dir>  → para o projeto, guarda o estado atual em @undo, troca os dados, sobe;
 *                                 se não subir, volta sozinho pro estado de antes. Última linha: OK/ERRO.
 *
 * `<ponto>`: `<ts>` (snapshot do ciclo), `undo-<ts>` (estado guardado antes
 * de uma restauração) ou `recv-<ts>` (cópia recebida do outro nó — só pra
 * clonar, usado na verificação).
 */
export function renderTmScript(mountPath = REPL_MOUNT): string {
  return `#!/usr/bin/env bash
set -uo pipefail
MOUNT="${mountPath}"
CMD="\${1:-}"; shift || true
fail() { echo "ERRO $*"; exit 1; }
name_ok() { case "$1" in ''|*[!A-Za-z0-9_-]*) return 1;; esac; return 0; }
# resolve <ponto> num caminho de subvolume (nada de barra/ponto vindo de fora)
src_of() {
  local SUB="$1" P="$2" TS
  TS="\${P#undo-}"; TS="\${TS#recv-}"
  echo "$TS" | grep -qE '^[0-9]{8}T[0-9]{6}Z$' || return 1
  case "$P" in
    undo-*) echo "$MOUNT/@undo/$SUB/$TS";;
    recv-*) echo "$MOUNT/@recv/$SUB/$TS";;
    *) echo "$MOUNT/@snapshots/$SUB/$TS";;
  esac
}
snaps() { ls -1 "$1" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort || true; }
case "$CMD" in
  list)
    SUB="\${1:-}"; name_ok "$SUB" || fail "projeto inválido"
    [ -e "$MOUNT/.own-$SUB" ] && echo "OWN 1" || echo "OWN 0"
    snaps "$MOUNT/@snapshots/$SUB" | sed 's/^/S /'
    snaps "$MOUNT/@undo/$SUB" | sed 's/^/U /'
    snaps "$MOUNT/@recv/$SUB" | sed 's/^/R /'
    ;;
  clone)
    SUB="\${1:-}"; P="\${2:-}"; ID="\${3:-}"
    name_ok "$SUB" && name_ok "$ID" || fail "parâmetro inválido"
    SRC=$(src_of "$SUB" "$P") || fail "ponto inválido: $P"
    btrfs subvolume show "$SRC" >/dev/null 2>&1 || fail "o ponto $P não existe mais (a poda pode ter levado)"
    mkdir -p "$MOUNT/@sandbox"
    [ -e "$MOUNT/@sandbox/$ID" ] && fail "cópia $ID já existe"
    btrfs subvolume snapshot "$SRC" "$MOUNT/@sandbox/$ID" >/dev/null || fail "não consegui criar a cópia"
    echo "OK $MOUNT/@sandbox/$ID"
    ;;
  drop)
    ID="\${1:-}"; name_ok "$ID" || fail "parâmetro inválido"
    docker rm -f "${SANDBOX_PREFIX}$ID" >/dev/null 2>&1 || true
    if [ -e "$MOUNT/@sandbox/$ID" ]; then btrfs subvolume delete "$MOUNT/@sandbox/$ID" >/dev/null 2>&1 || fail "não consegui apagar a cópia"; fi
    echo "OK"
    ;;
  restore)
    SUB="\${1:-}"; P="\${2:-}"; DIR="\${3:-}"
    name_ok "$SUB" || fail "projeto inválido"
    case "$P" in recv-*) fail "restauração só a partir dos pontos deste servidor";; esac
    case "$DIR" in /*) ;; *) fail "pasta do projeto inválida";; esac
    SRC=$(src_of "$SUB" "$P") || fail "ponto inválido: $P"
    LIVE="$MOUNT/@live/$SUB"
    # só onde o projeto roda: num nó cercado ou que guarda a cópia, a
    # restauração seria apagada pelo próximo recebimento (ou apagaria o dono)
    [ -e "$MOUNT/.own-$SUB" ] || fail "este servidor não é onde o projeto roda agora — nada foi mexido"
    btrfs subvolume show "$SRC" >/dev/null 2>&1 || fail "o ponto $P não existe mais — nada foi mexido"
    btrfs subvolume show "$LIVE" >/dev/null 2>&1 || fail "os dados do projeto não estão no armazenamento replicado — nada foi mexido"
    # o ciclo de replicação não pode tirar snapshot no meio da troca
    exec 9>"$MOUNT/.cycle.lock"
    echo "▸ esperando o ciclo de replicação terminar"
    flock -w 900 9 || fail "a replicação está ocupada há 15 min — nada foi mexido, tente de novo"
    start() { (cd "$DIR" && docker compose -p "$SUB" start) 2>&1 | tail -n 5; }
    echo "▸ parando o projeto"
    (cd "$DIR" && docker compose -p "$SUB" stop) 2>&1 | tail -n 5
    [ "\${PIPESTATUS[0]}" -eq 0 ] || { start; fail "não consegui parar o projeto — nada foi mexido"; }
    NOW=$(date -u +%Y%m%dT%H%M%SZ)
    mkdir -p "$MOUNT/@undo/$SUB"
    echo "▸ guardando o estado atual (desfazer: undo-$NOW)"
    btrfs subvolume snapshot -r "$LIVE" "$MOUNT/@undo/$SUB/$NOW" >/dev/null || { start; fail "não consegui guardar o estado atual — nada foi mexido"; }
    echo "UNDO $NOW"
    ASIDE="$MOUNT/@live/.$SUB.antes-$NOW"
    mv "$LIVE" "$ASIDE" || { start; fail "não consegui tirar os dados atuais do lugar — nada foi mexido"; }
    echo "▸ trocando os dados pelo ponto $P"
    if ! btrfs subvolume snapshot "$SRC" "$LIVE" >/dev/null; then
      mv "$ASIDE" "$LIVE"; start; fail "não consegui criar os dados a partir do ponto — voltei pro estado de antes"
    fi
    echo "▸ subindo o projeto"
    start
    sleep "\${VELIX_TM_SETTLE:-15}"
    BAD=$(docker ps -a --filter "label=com.docker.compose.project=$SUB" --format '{{.Names}} {{.State}}' 2>/dev/null | awk '$2=="exited"||$2=="restarting"||$2=="dead"{print $1}')
    if [ -n "$BAD" ]; then
      echo "✗ não ficou de pé nesse ponto: $BAD"
      (cd "$DIR" && docker compose -p "$SUB" stop) >/dev/null 2>&1
      btrfs subvolume delete "$LIVE" >/dev/null 2>&1 || mv "$LIVE" "$MOUNT/@live/.$SUB.falhou-$NOW"
      mv "$ASIDE" "$LIVE"; start
      fail "o projeto não subiu com os dados desse ponto — voltei pro estado de antes"
    fi
    btrfs subvolume delete "$ASIDE" >/dev/null 2>&1 || true
    echo "OK restaurado para $P — o estado de antes ficou em undo-$NOW por ${UNDO_KEEP_DAYS} dias"
    ;;
  *) fail "comando desconhecido: $CMD";;
esac
`;
}

export interface TmListing {
  own: boolean;
  snapshots: string[];
  undo: string[];
  received: string[];
}

export function parseTmList(stdout: string): TmListing {
  const out: TmListing = { own: false, snapshots: [], undo: [], received: [] };
  for (const raw of stdout.split('\n')) {
    const [k, v] = raw.trim().split(/\s+/);
    if (k === 'OWN') out.own = v === '1';
    else if (v && SNAP_RE.test(v)) {
      if (k === 'S') out.snapshots.push(v);
      else if (k === 'U') out.undo.push(v);
      else if (k === 'R') out.received.push(v);
    }
  }
  for (const l of [out.snapshots, out.undo, out.received]) l.sort().reverse();
  return out;
}

/** `20261019T140305Z` → Date (null se não for um nome de snapshot). */
export function snapDate(ts: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(ts);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

export type PointTier = 'minute' | 'hour' | 'day' | 'older';

/** Em que faixa da retenção um ponto está (pra agrupar na linha do tempo). */
export function pointTier(ts: string, now: number, keep: { minutes: number; hours: number }): PointTier {
  const d = snapDate(ts);
  if (!d) return 'older';
  const age = (now - d.getTime()) / 1000;
  if (age < keep.minutes * 60) return 'minute';
  if (age < keep.hours * 3600) return 'hour';
  return 'day';
}

/** Ponto válido vindo da tela: `<ts>` ou `undo-<ts>`. */
export function validPoint(p: string): boolean {
  const ts = p.startsWith('undo-') ? p.slice(5) : p;
  return SNAP_RE.test(ts);
}

export type DbEngine = 'postgres' | 'mysql' | 'redis' | 'mongo' | 'other';

export function engineOf(image: string): DbEngine {
  const i = image.toLowerCase();
  if (/(^|\/)(postgres(ql)?|postgis|timescaledb)\b/.test(i)) return 'postgres';
  if (/(^|\/)(mysql|mariadb|percona)\b/.test(i)) return 'mysql';
  if (/(^|\/)(redis|valkey)\b/.test(i)) return 'redis';
  if (/(^|\/)mongo\b/.test(i)) return 'mongo';
  return 'other';
}

/** O pedaço do `docker inspect` que a cópia isolada usa. */
export interface InspectInfo {
  Config?: { Image?: string; Env?: string[] | null; Cmd?: string[] | null; User?: string; WorkingDir?: string };
  Mounts?: { Type?: string; Name?: string; Source?: string; Destination?: string; RW?: boolean }[];
}

export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * `docker run` da cópia isolada: mesma imagem, variáveis, comando e usuário
 * do container de verdade; os dados que vinham de `@live/<sub>/...` passam a
 * vir do clone; volumes nomeados ficam DE FORA (seriam os dados de produção).
 * Sem rede (`--network none`): nada de fora fala com ela e ela não fala com
 * nada. CPU limitada e primeira a morrer se faltar memória — produção primeiro.
 */
export function buildSandboxRun(o: {
  inspect: InspectInfo;
  id: string;
  sub: string;
  liveRoot: string;
  clonePath: string;
  expiresAt: number;
  point: string;
  service: string;
  envFile: string;
  /** Volume nomeado → pasta de destino (`Options.device` do driver local com
   * bind). Os bancos replicados usam assim (`mysql_mysql_data` →
   * `@live/mysql/data`) e o inspect do container só mostra o caminho do
   * volume — sem isto a conferência dizia "dados fora do armazenamento
   * replicado" pra todo banco. */
  volumeDevices?: Record<string, string>;
}): { command: string; env: string; dataMounts: number } {
  const cfg = o.inspect.Config ?? {};
  if (!cfg.Image) throw new Error('container sem imagem no docker inspect');
  const livePrefix = `${o.liveRoot}/${o.sub}/`;
  const args: string[] = [
    'docker run -d',
    `--name ${SANDBOX_PREFIX}${o.id}`,
    '--network none',
    '--restart no',
    '--cpus 1',
    '--oom-score-adj 500',
    '--label velix.tm=1',
    `--label velix.tm.expires=${Math.floor(o.expiresAt / 1000)}`,
    `--label velix.tm.sub=${shq(o.sub)}`,
    `--label velix.tm.point=${shq(o.point)}`,
    `--label velix.tm.service=${shq(o.service)}`,
    `--env-file ${o.envFile}`,
  ];
  if (cfg.User) args.push(`--user ${shq(cfg.User)}`);
  let dataMounts = 0;
  for (const raw of o.inspect.Mounts ?? []) {
    // volume nomeado que aponta pra dentro do armazenamento replicado conta
    // como a pasta de destino; outros volumes nomeados seguem de fora
    const device = raw.Type === 'volume' && raw.Name ? o.volumeDevices?.[raw.Name] : undefined;
    const m = device ? { ...raw, Type: 'bind', Source: device } : raw;
    if (device && !device.startsWith(o.liveRoot)) continue;
    if (m.Type !== 'bind' || !m.Source || !m.Destination) continue;
    if (m.Source.startsWith(livePrefix) || m.Source === livePrefix.slice(0, -1)) {
      const rest = m.Source.slice(livePrefix.length - 1);
      args.push(`-v ${shq(`${o.clonePath}${rest}`)}:${shq(m.Destination)}`);
      dataMounts++;
    } else if (!m.Source.startsWith(o.liveRoot) && !m.Source.startsWith('/var/run/docker.sock')) {
      // arquivo de configuração do projeto (my.cnf, init.sql…): só leitura
      args.push(`-v ${shq(m.Source)}:${shq(m.Destination)}:ro`);
    }
  }
  args.push(shq(cfg.Image));
  for (const c of cfg.Cmd ?? []) args.push(shq(c));
  // env-file não aceita aspas nem quebra de linha no valor: o que tiver quebra fica de fora
  const env = (cfg.Env ?? []).filter((e) => e.includes('=') && !/[\r\n]/.test(e)).join('\n') + '\n';
  return { command: args.join(' '), env, dataMounts };
}

/**
 * Comando (rodado com `docker exec` na cópia) que prova que o banco atende:
 * uma consulta de verdade quando dá pra autenticar sozinho com o que está no
 * ambiente do container. Sai 0 com uma linha de resumo.
 */
export function probeScript(engine: DbEngine): string {
  switch (engine) {
    case 'postgres':
      return `pg_isready -q -U "\${POSTGRES_USER:-postgres}" && psql -U "\${POSTGRES_USER:-postgres}" -d postgres -tAc "select 'bancos: ' || count(*) from pg_database where not datistemplate"`;
    case 'mysql':
      return `B=$(command -v mysql || command -v mariadb); P="\${MYSQL_ROOT_PASSWORD:-\${MARIADB_ROOT_PASSWORD:-}}"; if [ -n "$P" ]; then MYSQL_PWD="$P" "$B" -uroot -N -e "select concat('bancos: ', count(*)) from information_schema.schemata where schema_name not in ('mysql','sys','performance_schema','information_schema')"; else A=$(command -v mysqladmin || command -v mariadb-admin); "$A" ping 2>&1 | grep -q alive && echo 'respondeu ao ping (sem senha de root no ambiente para consultar)'; fi`;
    case 'redis':
      return `R=$(redis-cli ping 2>&1 || valkey-cli ping 2>&1); case "$R" in *PONG*) echo "PONG — chaves: $(redis-cli dbsize 2>/dev/null || valkey-cli dbsize 2>/dev/null)";; *NOAUTH*) echo 'respondeu (com senha)';; *) exit 1;; esac`;
    case 'mongo':
      return `(mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null || mongo --quiet --eval 'db.adminCommand({ping:1}).ok') | grep -q 1 && echo 'ping ok'`;
    default:
      return 'true';
  }
}

/**
 * Consulta feita pela tela na cópia isolada. O SQL vai em base64 pelo stdin —
 * nada do texto vira parte de um comando de shell. É uma cópia descartável:
 * escrever nela não afeta nada.
 */
export function queryScript(engine: DbEngine, database: string): string {
  const db = database && /^[A-Za-z0-9_$-]{1,64}$/.test(database) ? database : '';
  if (engine === 'postgres') {
    return `psql -U "\${POSTGRES_USER:-postgres}" -d ${db ? shq(db) : '"${POSTGRES_DB:-${POSTGRES_USER:-postgres}}"'} -P pager=off -v ON_ERROR_STOP=1`;
  }
  if (engine === 'mysql') {
    return `B=$(command -v mysql || command -v mariadb); MYSQL_PWD="\${MYSQL_ROOT_PASSWORD:-\${MARIADB_ROOT_PASSWORD:-}}" "$B" -uroot -t ${db ? shq(db) : '${MYSQL_DATABASE:+"$MYSQL_DATABASE"}'}`;
  }
  throw new Error('consulta disponível só para PostgreSQL e MySQL/MariaDB');
}

export function sandboxId(sub: string, point: string, rand: string): string {
  const ts = point.replace(/^undo-/, '').slice(4, 13).replace('T', '');
  return `${sub.slice(0, 30)}-${ts}-${rand}`.replace(/[^A-Za-z0-9_-]/g, '');
}

/** Primeiro ponto recebido diferente do que falhou (o mais novo, de preferência) — auto-correção. */
export function pickOtherPoint(received: string[], failed: string | null): string | null {
  return received.find((p) => p !== failed) ?? null;
}
