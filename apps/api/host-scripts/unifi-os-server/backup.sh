#!/usr/bin/env bash
# Acha o backup automático mais novo do UniFi Network (.unf, pasta
# "autobackup") nos volumes do UniFi OS Server e copia pra um arquivo
# temporário legível pelo usuário SSH — o Velix baixa de lá e manda pros
# destinos de backup. Roda como root. Saída: "file=<caminho> name=<nome>".
# O caminho exato do volume muda entre versões (rootless no usuário uosserver
# ou volume do root), por isso procura em vez de fixar.
set -u
ROOTS="${UOS_BACKUP_ROOTS:-/home/uosserver /var/lib/uosserver /var/lib/containers/storage/volumes}"
OUT_DIR="${OUT_DIR:-/tmp}"

newest=""
newest_ts=0
for root in $ROOTS; do
  [ -d "$root" ] || continue
  while IFS= read -r f; do
    ts="$(stat -c %Y "$f" 2>/dev/null || echo 0)"
    if [ "$ts" -gt "$newest_ts" ]; then newest="$f"; newest_ts="$ts"; fi
  done < <(find "$root" -type f -name '*.unf' -path '*autobackup*' 2>/dev/null)
done

if [ -z "$newest" ]; then
  echo "nenhum backup automático (.unf) encontrado — confira em Configurações › Sistema › Backups do UniFi se o backup automático está ligado" >&2
  exit 3
fi

name="$(basename "$newest")"
tmp="$OUT_DIR/velix-unifi-$$-$name"
cp "$newest" "$tmp"
chmod 644 "$tmp"
printf 'file=%s name=%s\n' "$tmp" "$name"
