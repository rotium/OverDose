#!/usr/bin/env bash
#
# One-shot dev deploy to the tablet:
#   1. push your current commit to the `dev` branch  → fires the Dev release Action
#   2. wait for that Action to publish the build      → polls the public release
#   3. tell the gateway to install it                 → POST install/url
#   4. if the tablet isn't already serving the dev skin, switch it there
#      (set default + restart the skin server)
#
#   TABLET=192.168.3.95:8080 npm run deploy:tablet
#
# Notes:
# - It deploys your current HEAD *commit* — commit your change first (uncommitted
#   work isn't built by CI). A warning is printed if the tree is dirty.
# - The wait polls the public GitHub release for the short SHA the workflow
#   stamps into its notes, so no token is needed. Needs outbound internet from
#   THIS machine to api.github.com, and from the tablet to github.com.
# - NO_PUSH=1 skips the push+wait and only triggers the gateway (use after a
#   manual workflow_dispatch).
#
# Env:
#   TABLET       gateway host:port (required)     e.g. 192.168.3.95:8080
#   REPO         owner/repo (default rotium/OverDose)
#   DEV_BRANCH   branch to push (default dev)
#   TIMEOUT      seconds to wait for the build (default 360)
set -euo pipefail

GATEWAY="${TABLET:?set TABLET=<gateway-ip:port>, e.g. TABLET=192.168.3.95:8080}"
REPO="${REPO:-rotium/OverDose}"
DEV_BRANCH="${DEV_BRANCH:-dev}"
TIMEOUT="${TIMEOUT:-360}"
ASSET_URL="https://github.com/$REPO/releases/download/dev-build/overdose-dev.zip"
# Must match the id/name the dev-release workflow stamps into dist/manifest.json.
DEV_SKIN_ID="overdose-dev"
DEV_SKIN_NAME="OverDose (dev)"

if [ "${NO_PUSH:-}" != "1" ]; then
  SHA="$(git rev-parse --short=7 HEAD)"
  if [ -n "$(git status --porcelain)" ]; then
    echo "⚠  Working tree has uncommitted changes — CI builds the committed HEAD ($SHA), so those won't be included." >&2
  fi

  echo "→ Pushing $SHA to '$DEV_BRANCH' (fires the Dev release Action)…"
  git push --force-with-lease origin "HEAD:$DEV_BRANCH"

  echo "→ Waiting for the dev build of $SHA to publish (up to ${TIMEOUT}s)…"
  deadline=$(( $(date +%s) + TIMEOUT ))
  ready=""
  while [ "$(date +%s)" -lt "$deadline" ]; do
    body="$(curl -fsS "https://api.github.com/repos/$REPO/releases/tags/dev-build" 2>/dev/null \
      | python3 -c 'import sys,json; print(json.load(sys.stdin).get("body",""))' 2>/dev/null || true)"
    case "$body" in
      *"$SHA"*) ready=1; break ;;
    esac
    sleep 10
  done
  if [ -z "$ready" ]; then
    echo "✗ Timed out waiting for the dev build of $SHA. Check the Actions tab; the build may still be running or have failed." >&2
    exit 1
  fi
  echo "  build $SHA is published."
fi

echo "→ Asking gateway $GATEWAY to install the dev build…"
RESP="$(mktemp)"
trap 'rm -f "$RESP"' EXIT
CODE="$(curl -sS -o "$RESP" -w '%{http_code}' \
  -X POST "http://$GATEWAY/api/v1/webui/skins/install/url" \
  -H 'Content-Type: application/json' \
  -d "{\"url\":\"$ASSET_URL\"}" || echo 000)"

if [ "$CODE" = "200" ] || [ "$CODE" = "201" ]; then
  # The dev build installs under its own skin id (see the Package step in
  # dev-release.yml), so it lands alongside the released skin rather than
  # replacing it — which means it is not what the tablet is showing until it
  # is made the default AND the skin server is restarted: Decaid reads the
  # default only when that server starts (decaid doc/Skins.md, "To switch
  # skins"). Once the dev skin is the one being served, later deploys replace
  # it in place and a reload is enough.
  CURRENT="$(curl -sS "http://$GATEWAY/api/v1/webui/skins/default" 2>/dev/null \
    | python3 -c 'import sys,json; print(json.load(sys.stdin).get("id",""))' 2>/dev/null || true)"
  if [ "$CURRENT" = "$DEV_SKIN_ID" ]; then
    echo "✓ Done — reload the skin on the tablet to see the new build."
  else
    echo "→ Switching the tablet from '${CURRENT:-unknown}' to '$DEV_SKIN_ID'…"
    # webui_call METHOD PATH [BODY] → prints the HTTP status (000 on no answer).
    webui_call() {
      curl -sS -o /dev/null -w '%{http_code}' -X "$1" "http://$GATEWAY/api/v1/webui/$2" \
        -H 'Content-Type: application/json' ${3:+-d "$3"} || echo 000
    }
    SEL="$(webui_call PUT skins/default "{\"skinId\":\"$DEV_SKIN_ID\"}")"
    STOP=skipped START=skipped
    if [ "$SEL" = "200" ]; then
      STOP="$(webui_call POST server/stop)"
      [ "$STOP" = "200" ] && START="$(webui_call POST server/start)"
    fi
    if [ "$SEL" = "200" ] && [ "$STOP" = "200" ] && [ "$START" = "200" ]; then
      echo "✓ Done — the tablet now serves '$DEV_SKIN_NAME'. Reload the skin on the tablet if it doesn't switch on its own."
    else
      # Non-fatal: the build is installed either way. These three calls need an
      # extensions:manage token while extension-management protection is ON.
      echo "✓ Installed, but could not switch to it (set default: HTTP $SEL, stop: $STOP, start: $START)." >&2
      if [ "$STOP" = "200" ] && [ "$START" != "200" ]; then
        echo "  ⚠ The skin server was stopped and did not restart: restart the gateway app on the tablet." >&2
      fi
      echo "  Pick '$DEV_SKIN_NAME' from the skin dropdown on the tablet." >&2
    fi
  fi
else
  echo "✗ Gateway returned HTTP $CODE:" >&2
  cat "$RESP" >&2 2>/dev/null || true
  echo >&2
  echo "Check the tablet has outbound internet to GitHub and the asset exists at:" >&2
  echo "  $ASSET_URL" >&2
  exit 1
fi
