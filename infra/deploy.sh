#!/usr/bin/env sh
# Runs ON the VM (plan §18.4–18.5). Switches API_IMAGE in .env, applies migrations through the
# one-shot migrate service, waits for healthy containers, and remembers the previous image.
#   infra/deploy.sh ghcr.io/<owner>/krikbuzz-api:<sha>
#   infra/deploy.sh --rollback
set -eu

DIR="${KRIKBUZZ_DIR:-/opt/krikbuzz}"
ENV_PATH="$DIR/.env"
PREV_PATH="$DIR/.previous_image"

compose() {
  if [ -n "${COMPOSE_FILE:-}" ]; then
    docker compose --env-file "$ENV_PATH" "$@"
  else
    docker compose -f "$DIR/infra/docker-compose.yml" --env-file "$ENV_PATH" "$@"
  fi
}

[ "$#" -eq 1 ] || { echo "usage: deploy.sh <image> | --rollback" >&2; exit 64; }
[ -f "$ENV_PATH" ] || { echo "missing $ENV_PATH" >&2; exit 1; }

current=$(sed -n 's/^API_IMAGE=//p' "$ENV_PATH")
if [ "$1" = "--rollback" ]; then
  [ -s "$PREV_PATH" ] || { echo "no previous image recorded" >&2; exit 1; }
  target=$(cat "$PREV_PATH")
else
  target=$1
  printf '%s\n' "$current" > "$PREV_PATH"
fi

# Rewrite in place (keeps the file's owner and 600 mode).
tmp=$(mktemp)
sed "s#^API_IMAGE=.*#API_IMAGE=$target#" "$ENV_PATH" > "$tmp"
cat "$tmp" > "$ENV_PATH"
rm -f "$tmp"

compose pull --ignore-pull-failures migrate api
compose up -d --wait --remove-orphans
compose exec -T api node dist/healthcheck.js
echo "deployed $target (previous: ${current:-none})"
