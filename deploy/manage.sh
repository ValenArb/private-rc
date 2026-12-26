#!/usr/bin/env bash
# Private RC server management.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
if docker compose version >/dev/null 2>&1; then DC=(docker compose); elif podman compose version >/dev/null 2>&1; then DC=(podman compose)
else echo "Falta Docker con el plugin Compose." >&2; exit 1; fi

need_env() { [ -f .env ] || { echo "Primero ejecutá: ./manage.sh init" >&2; exit 1; }; }

case "${1:-help}" in
  init)
    [ -e .env ] && { echo ".env ya existe; no lo modifiqué."; exit 1; }
    "${DC[@]}" --env-file .env.example build migrate web
    img=private-rc-server
    if command -v docker >/dev/null; then run=docker; else run=podman; fi
    { grep -vE '^(PRC_DATA_KEYS|PRC_VAPID_P|POSTGRES_PASSWORD)' .env.example; "$run" run --rm --network none "$img" python -m app.cli genkeys; } > .env.tmp
    mv .env.tmp .env
    mkdir -p backups
    echo "Listo. Completá deploy/.env (COMPOSE_PROFILES y el token de Cloudflare) y guardá una copia fuera del servidor: sin PRC_DATA_KEYS los backups no se pueden leer." ;;
  up) need_env; "${DC[@]}" up -d; "${DC[@]}" ps ;;
  token)
    need_env
    read -rsp "Pegá el token del túnel de Cloudflare (no se muestra) y Enter: " t; echo
    t="${t##* }"  # the whole "cloudflared ... <token>" command also works
    [[ "$t" =~ ^eyJ[A-Za-z0-9+/=_-]{50,}$ ]] || { echo "Eso no parece un token de túnel (empieza con eyJ). No cambié nada." >&2; exit 1; }
    umask 077
    { grep -v '^CLOUDFLARE_TUNNEL_TOKEN=' .env; echo "CLOUDFLARE_TUNNEL_TOKEN=$t"; } > .env.tmp
    mv .env.tmp .env
    "${DC[@]}" up -d cloudflared ;;
  owner) need_env; "${DC[@]}" exec server python -m app.cli create-owner "${2:?falta el nombre de usuario}" ;;
  recover) need_env; "${DC[@]}" exec server python -m app.cli recover "${@:2}" ;;
  backup) need_env; "${DC[@]}" exec backup /bin/sh /backup.sh once ;;
  restore)
    need_env
    f="$(basename "${2:?falta el nombre del archivo en deploy/backups}")"
    [ -f "backups/$f" ] || { echo "No existe backups/$f" >&2; exit 1; }
    read -rp "Esto reemplaza la base actual con $f. Escribí RESTAURAR: " ok
    [ "$ok" = RESTAURAR ] || exit 1
    "${DC[@]}" exec -T backup /bin/sh /backup.sh once </dev/null
    trap '"${DC[@]}" start server' EXIT  # if pg_restore fails nothing changed, because it is one transaction
    "${DC[@]}" stop server </dev/null
    "${DC[@]}" exec -T backup pg_restore --clean --if-exists --no-owner --single-transaction -d prc "/backups/$f" </dev/null
    # From here the database holds the old logins: if a step fails, the server must stay stopped.
    trap 'echo "La restauración no terminó y el servidor quedó detenido a propósito. Repetí ./manage.sh restore." >&2' EXIT
    "${DC[@]}" run --rm -T migrate </dev/null
    "${DC[@]}" run --rm -T migrate python -m app.cli after-restore </dev/null
    trap '"${DC[@]}" start server' EXIT
    read -rp "Números de los que ya habías revocado, separados por espacios (Enter = ninguno): " gone || gone=
    [ -z "$gone" ] || "${DC[@]}" run --rm -T migrate python -m app.cli after-restore --remove "$gone" </dev/null ;;
  reencrypt)
    need_env
    "${DC[@]}" exec backup /bin/sh /backup.sh once
    trap '"${DC[@]}" up -d server' EXIT  # recreated, so it reads the keys now in .env
    "${DC[@]}" stop server
    "${DC[@]}" run --rm migrate python -m app.cli reencrypt ;;
  update)
    need_env
    "${DC[@]}" exec backup /bin/sh /backup.sh once
    for i in server web; do
      { command -v docker >/dev/null && docker tag "private-rc-$i" "private-rc-$i:previous" || podman tag "private-rc-$i" "private-rc-$i:previous"; } 2>/dev/null || true
    done
    "${DC[@]}" build --pull migrate web
    front="$(sed -n 's/^COMPOSE_PROFILES=//p' .env)"
    case "$front" in cloudflare) front=cloudflared ;; letsencrypt) front=caddy ;; *) front= ;; esac
    "${DC[@]}" pull db $front || echo "No se pudieron actualizar las imágenes externas; sigo con las actuales." >&2
    "${DC[@]}" up -d
    "${DC[@]}" ps ;;
  logs) need_env; "${DC[@]}" logs -f --tail 200 "${@:2}" ;;
  ps) need_env; "${DC[@]}" ps ;;
  *) echo "Uso: ./manage.sh init | up | owner <usuario> | recover <usuario> [--reset] | backup | restore <archivo> | reencrypt | update | logs [servicio] | ps" ;;
esac
