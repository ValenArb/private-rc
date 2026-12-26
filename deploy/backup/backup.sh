#!/bin/sh
# Daily dump. Conversations inside are already encrypted with PRC_DATA_KEYS, which is NOT in the dump: keep .env elsewhere too.
set -u
umask 077
run() {
  f="/backups/prc-$(date -u +%Y%m%dT%H%M%SZ).dump"
  while [ -e "$f" ]; do sleep 1; f="/backups/prc-$(date -u +%Y%m%dT%H%M%SZ).dump"; done  # never overwrite a backup
  if pg_dump -Fc -f "$f.part" && pg_restore -l "$f.part" >/dev/null; then
    mv "$f.part" "$f"
    find /backups -name 'prc-*.dump' -mtime "+${KEEP_DAYS:-14}" -delete
    echo "{\"event\":\"backup_ok\",\"file\":\"$f\"}"
  else
    rm -f "$f.part"
    echo '{"event":"backup_failed","level":"error"}'
    return 1
  fi
}
[ "${1:-}" = once ] && { run; exit; }
trap 'exit 0' TERM INT
while :; do
  if run; then wait=86400; else wait=600; fi
  sleep "$wait" & wait $!
done
