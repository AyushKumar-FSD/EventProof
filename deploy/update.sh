#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec 9>.git/eventproof.lock
flock -n 9 || exit 0
test -s .env
if [[ $(git remote get-url origin) != https://github.com/AyushKumar-FSD/EventProof.git || $(git branch --show-current) != main ]]; then
  echo 'Expected the EventProof main deployment checkout.' >&2
  exit 1
fi
sha=$(curl --fail --silent --show-error --max-time 20 https://ayushkumar-fsd.github.io/EventProof/verified.txt)
[[ $sha =~ ^[0-9a-f]{40}$ ]]
if [[ ${1:-} != --initial && -f .git/eventproof-live && $(cat .git/eventproof-live) == "$sha" ]]; then exit 0; fi
git fetch --quiet origin main
if [[ $(git rev-parse FETCH_HEAD) != "$sha" ]]; then
  echo 'Waiting for Actions to verify the latest main revision.' >&2
  exit 1
fi
git diff --quiet && git diff --cached --quiet || { echo 'Local edits detected. Update cancelled.' >&2; exit 1; }
git merge --ff-only "$sha"
test "$(git rev-parse HEAD)" = "$sha"
compose() {
  sudo /usr/bin/docker compose -f compose.hosted.yaml --env-file .env "$@"
}
compose config --quiet
compose build app
sudo REVISION="$sha" /usr/bin/docker compose -f compose.hosted.yaml --env-file .env up -d --no-build --wait --wait-timeout 180
host=$(sed -n 's/^PUBLIC_HOST=//p' .env)
curl --fail --silent --show-error --retry 15 --retry-all-errors --retry-delay 4 --max-time 8 \
  --resolve "$host:443:127.0.0.1" "https://$host/healthz" | grep -F "$sha"
printf '%s\n' "$sha" >.git/eventproof-live
