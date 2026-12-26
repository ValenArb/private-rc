#!/usr/bin/env bash
# Browser test against the deployable images: browser -> Nginx -> server -> agent -> Claude Code (two short Haiku turns).
# Needs podman or docker, both images built, and a Chromium-family browser (BROWSER=/path).
set -euo pipefail
cd "$(dirname "$0")/../.."
E=$(command -v podman || command -v docker); N=prcui; PORT=${PORT:-18200}
export OUT=${OUT:-$(mktemp -d)} ORIGIN="http://localhost:$PORT" AGENT_PY="$PWD/agent/.venv/bin/python"
export PRC_AGENT_HOME; PRC_AGENT_HOME="$(mktemp -d "$OUT/agent-XXXX")"; export WORK="$OUT/estudio-$$"; mkdir -p "$WORK"
clean() { $E logs $N-server > "$OUT/server.log" 2>&1 || true; $E logs $N-web > "$OUT/web.log" 2>&1 || true; $E rm -f -t 2 $N-web $N-server $N-db >/dev/null 2>&1 || true; $E network rm $N >/dev/null 2>&1 || true; }
trap clean EXIT; clean
$E network create $N >/dev/null
$E run -d --name $N-db --network $N -e POSTGRES_PASSWORD=t docker.io/library/postgres:17-alpine >/dev/null
$E run --rm --network none private-rc-server python -m app.cli genkeys > "$OUT/env"
A=(--network $N --env-file "$OUT/env" -e "PRC_ORIGIN=$ORIGIN" -e PRC_DATABASE_URL=postgresql+asyncpg://postgres:t@$N-db/postgres private-rc-server)
until $E exec $N-db pg_isready -q -h 127.0.0.1; do sleep .3; done
$E run --rm "${A[@]}" alembic upgrade head
$E run -d --name $N-server --network-alias server --read-only --tmpfs /tmp "${A[@]}" >/dev/null
$E run -d --name $N-web --network $N -p "127.0.0.1:$PORT:8080" -e PRC_DOMAIN=localhost --user 101 --read-only --tmpfs /tmp --cap-drop ALL private-rc-web >/dev/null
until curl -sf "$ORIGIN/api/health" >/dev/null; do sleep .3; done
curl -sI "$ORIGIN/" | grep -iE 'content-security|HTTP/'; curl -s -o /dev/null -w 'agent package: %{http_code} %{size_download} bytes\n' "$ORIGIN/agent/prc_agent-0.1.0-py3-none-any.whl"
export TOKEN; TOKEN=$($E exec $N-server python -m app.cli create-owner owner1 | sed -n 's/.*#token=//p')
node tests/ui/ui.mjs
