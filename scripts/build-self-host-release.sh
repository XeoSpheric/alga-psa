#!/usr/bin/env bash
# Build a tagged release locally. Does not publish images or start services.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  community) edition=ce; dockerfile=Dockerfile ;;
  enterprise) edition=ee; dockerfile=ee/server/Dockerfile ;;
  *) echo 'usage: build-self-host-release.sh community|enterprise' >&2; exit 2 ;;
esac
: "${ALGA_SELF_HOST_IMAGE:?Set a repository and release tag, e.g. local/alga:ce-abc123}"
if [[ "${ALGA_SELF_HOST_IMAGE##*/}" != *:* || "$ALGA_SELF_HOST_IMAGE" == *@* ]]; then
  echo 'A repository with an explicit tag is required for the companion images.' >&2
  exit 2
fi
export DOCKER_DEFAULT_PLATFORM="${DOCKER_DEFAULT_PLATFORM:-linux/amd64}"
compose=(docker compose -f docker-compose.prebuilt.base.yaml
  -f "docker-compose.prebuilt.$edition.yaml" -f docker-compose.lean.yaml)
# Validate image names and interpolation before spending time compiling.
"${compose[@]}" config --no-env-resolution --quiet
docker info >/dev/null
if [[ ! -x node_modules/.bin/nx ]]; then
  npm install --include=optional --no-audit --no-fund
fi
ALGA_SELF_HOST_BUILD=1 bash scripts/build-production-server.sh "$1"
docker build -f "$dockerfile" -t "$ALGA_SELF_HOST_IMAGE" .
"${compose[@]}" build email-service workflow-worker hocuspocus redis pgbouncer
docker image inspect "$ALGA_SELF_HOST_IMAGE"{,-email,-workflow,-hocuspocus,-redis,-pgbouncer} \
  --format '{{.Id}} {{.RepoTags}}'
