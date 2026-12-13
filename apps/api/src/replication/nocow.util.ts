/**
 * Banco de dados no armazenamento replicado: CoW normal e SEM compressão (ver
 * prepareAppSubvolume). Dois modos antigos precisam de ajuste:
 *  - CoW + compressão (migrados antes da 1.40.6): cada gravação do banco vira
 *    cópia + compressão + gravação na imagem (CPU de sistema e espera de
 *    disco altas);
 *  - sem CoW (`chattr +C`, 1.40.6 a 1.40.40): com snapshot a cada ciclo, toda
 *    escrita depois do snapshot volta pra CoW no kernel (`fallback_to_cow`) —
 *    no teste de 17/10 o MySQL caiu num BUG do btrfs nesse caminho
 *    (ordered-data.c:244) e o servidor travou. Os dados recebidos pelo outro
 *    nó (btrfs receive) já vêm com CoW e não tiveram problema.
 * A flag só vale pra arquivo novo, então ajustar é copiar os dados com o
 * banco parado.
 */

export const NOCOW_SCRIPT_PATH = '/usr/local/bin/velix-nocow.sh';

/** Pasta no modo certo: sem C (CoW) e com m (sem compressão), pelo `lsattr -d`. */
const DIR_OK = `f=$(lsattr -d "$D" 2>/dev/null | cut -d' ' -f1); case "$f" in *C*) false;; *m*) true;; *) false;; esac`;

/**
 * Roda NO servidor, destacado (setsid), pra uma queda do SSH não deixar nada
 * pela metade. Copia ao lado e confere antes de tocar no original; se o banco
 * não subir na pasta nova, volta pra original sozinho. A cópia antiga só sai
 * depois do banco de pé. Última linha do log: "OK ..." ou "ERRO ...".
 */
export const NOCOW_SCRIPT = `#!/bin/bash
set -uo pipefail
C="$1"; D="$2"
fail() { echo "ERRO $*"; docker start "$C" >/dev/null 2>&1; exit 1; }
[ -d "$D" ] || fail "pasta $D não existe"
if ${DIR_OK}; then echo "OK $D já estava ajustado"; exit 0; fi
docker stop "$C" >/dev/null || fail "não consegui parar $C"
rm -rf "$D.nocow" && mkdir "$D.nocow" && btrfs property set "$D.nocow" compression none || fail "não consegui criar $D.nocow"
chown --reference="$D" "$D.nocow"; chmod --reference="$D" "$D.nocow"
cp -a --reflink=never "$D/." "$D.nocow/" || { rm -rf "$D.nocow"; fail "cópia falhou (original intacto)"; }
diff -rq --no-dereference "$D" "$D.nocow" >/dev/null || { rm -rf "$D.nocow"; fail "cópia diferente do original (original intacto)"; }
mv "$D" "$D.cow" && mv "$D.nocow" "$D" || fail "troca de pastas falhou"
docker start "$C" >/dev/null
sleep 20
if [ "$(docker inspect -f '{{.State.Running}} {{.State.Restarting}}' "$C")" != "true false" ]; then
  docker stop "$C" >/dev/null 2>&1; mv "$D" "$D.failed"; mv "$D.cow" "$D"
  fail "o banco não subiu na pasta nova — voltei pros dados originais"
fi
rm -rf "$D.cow"
echo "OK $D ajustado"
`;

/** Uma linha por pasta: "OK <pasta>" (modo certo) ou "- <pasta>". */
export function nocowStatusCommand(dirs: string[]): string {
  if (dirs.length === 0) return 'true';
  return dirs.map((d) => `[ -d '${d}' ] && { D='${d}'; if ${DIR_OK}; then echo "OK $D"; else echo "- $D"; fi; }`).join('; ');
}

/** Pastas que ainda precisam de ajuste (marcadas com "-"; sem resposta não acusa nada). */
export function slowDirs(output: string, dirs: string[]): string[] {
  const slow = new Set(
    output
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2)),
  );
  return dirs.filter((d) => slow.has(d));
}
