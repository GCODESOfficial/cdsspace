#!/usr/bin/env bash
#
# Deploying CDS Space when the bundle is large.
#
# The plain `glash deploy` sends the whole bundle as one HTTP request, and that
# request is cut off at 180 seconds. The CLI only splits it automatically above
# 90MB (`--source-upload auto`), and this deployment is around 51MB: under the
# threshold, over what the uplink can push in three minutes. So it fails with
# "timed out after 180s" while nothing is actually wrong with the build.
#
# Half that 51MB is the hero videos, which do not compress at all and are
# re-uploaded unchanged every time. Until they move out of the deployment, the
# answer is to always chunk, which is what this does.
#
# It also retries, because the upload drops part-way often enough to matter,
# and a dropped connection is not a reason to start the whole thing again by
# hand nine minutes later. Only transient failures are retried: a build error
# or a rejected login is retried as many times as you like and fails the same
# way, so those stop immediately.
#
# Usage:
#   ./.deploy/deploy.sh                 deploy, retrying a dropped upload
#   ./.deploy/deploy.sh --build         build locally first, then deploy
#   ./.deploy/deploy.sh --attempts 5    change how many tries (default 3)
#   ./.deploy/deploy.sh --direct        force the old single-request upload
#   ./.deploy/deploy.sh --help

set -uo pipefail

PROJECT="cdsspace"
ATTEMPTS=3
CONCURRENCY="${GLASH_SOURCE_CONCURRENCY:-4}"
UPLOAD_MODE="chunked"
RUN_BUILD=0

while [ $# -gt 0 ]; do
  case "$1" in
    --build) RUN_BUILD=1; shift ;;
    --no-build) RUN_BUILD=0; shift ;;
    --direct) UPLOAD_MODE="direct"; shift ;;
    --attempts) ATTEMPTS="${2:-3}"; shift 2 ;;
    --concurrency) CONCURRENCY="${2:-4}"; shift 2 ;;
    --project) PROJECT="${2:-cdsspace}"; shift 2 ;;
    -h|--help) sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'Unknown option: %s\nTry --help.\n' "$1" >&2; exit 2 ;;
  esac
done

case "$ATTEMPTS" in (*[!0-9]*|'') printf 'Attempts must be a whole number.\n' >&2; exit 2 ;; esac
case "$CONCURRENCY" in (*[!0-9]*|'') printf 'Concurrency must be a whole number.\n' >&2; exit 2 ;; esac
[ "$ATTEMPTS" -lt 1 ] && ATTEMPTS=1

# Always run from the repository root, wherever this was called from.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || { printf 'Could not enter the repository.\n' >&2; exit 1; }

if [ ! -f "package.json" ]; then
  printf 'This does not look like the project root: no package.json in %s\n' "$ROOT" >&2
  exit 1
fi

LOG_DIR="$ROOT/.deploy/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/$(date +%Y-%m-%d_%H%M%S).log"

bold() { printf '\033[1m%s\033[0m\n' "$1"; }
dim()  { printf '\033[2m%s\033[0m\n' "$1"; }

bold "Deploying $PROJECT"
dim "Upload: $UPLOAD_MODE, $CONCURRENCY parallel chunks"
dim "Log: $LOG"

# Uncommitted work is not an error, but deploying something that exists only on
# this machine is worth knowing about before it is live.
if git rev-parse --git-dir >/dev/null 2>&1; then
  DIRTY="$(git status --porcelain | wc -l | tr -d ' ')"
  [ "$DIRTY" != "0" ] && dim "Note: $DIRTY uncommitted change(s). What deploys is the working tree, not the last commit."
fi

if [ "$RUN_BUILD" = "1" ]; then
  bold "Building locally first"
  if ! npm run build 2>&1 | tee -a "$LOG"; then
    printf '\nThe local build failed. Nothing was uploaded.\n' >&2
    exit 1
  fi
  printf '\n'
fi

# A failure worth trying again: the connection died or ran out of time, or the
# platform hit a race swapping containers. A build error, a bad login or a
# rejected project will fail identically every time.
#
# The network errors are listed as they arrive rather than by meaning, because
# that is the only form they come in. Three real deploys have now been called
# permanent by a list that was too specific: ENETUNREACH from npm reaching for
# the CLI, and a "Connect Timeout Error" that matched neither "timed out
# after" nor ETIMEDOUT. The matching is deliberately loose now. Calling a
# build error retryable costs three wasted attempts; calling a dropped
# connection permanent costs a deploy that somebody has to notice and start
# again by hand.
transient() {
  grep -qiE 'timed out|timeout|fetch failed|ECONNRESET|ETIMEDOUT|ENETUNREACH|ENETDOWN|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|socket hang up|network|registry\.npmjs\.org|request failed while calling|502 |503 |504 |already in use by container|Container start failed|build stalled|no build output' "$1"
}

#
# Whether the deployment actually came good.
#
# The CLI can report failure for something the platform then finishes anyway.
# That happened the first time this script ran: the container swap collided
# with the previous container, the CLI gave up, and the deployment went ready
# about a minute later. Uploading the whole thing again on top of that wastes
# ten minutes and risks replacing a working deployment with a worse one, so a
# failed attempt asks the platform what actually happened before believing it.
#
# Prints "ready", "failed" or "unknown".
#
settled_state() {
  local id short state
  id="$(grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$1" | tail -1)"
  [ -z "$id" ] && { printf 'unknown'; return; }
  short="${id:0:8}"
  local waited=0
  while [ "$waited" -lt 150 ]; do
    state="$(npx -y glashdb deployments 2>/dev/null | awk -v s="$short" '$1 == s { print $2; exit }')"
    case "$state" in
      ready) printf 'ready'; return ;;
      failed|error|cancelled) printf 'failed'; return ;;
    esac
    sleep 15
    waited=$((waited + 15))
  done
  printf 'unknown'
}

attempt=1
while [ "$attempt" -le "$ATTEMPTS" ]; do
  [ "$attempt" -gt 1 ] && bold "Attempt $attempt of $ATTEMPTS"
  ATTEMPT_LOG="$(mktemp -t glash-deploy)"

  npx -y glashdb deploy \
    --project "$PROJECT" \
    --asset-mode inline \
    --source-upload "$UPLOAD_MODE" \
    --source-concurrency "$CONCURRENCY" \
    2>&1 | tee -a "$ATTEMPT_LOG"
  STATUS="${PIPESTATUS[0]}"

  cat "$ATTEMPT_LOG" >> "$LOG"

  if [ "$STATUS" = "0" ] && grep -q "Deployment live\|Status             successful" "$ATTEMPT_LOG"; then
    URL="$(grep -o 'https://[^ ]*' "$ATTEMPT_LOG" | grep -v glashdb.com/app | tail -1)"
    rm -f "$ATTEMPT_LOG"
    printf '\n'
    bold "Live${URL:+: $URL}"
    dim "Log kept at $LOG"
    if git rev-parse --git-dir >/dev/null 2>&1 && [ "$(git status --porcelain | wc -l | tr -d ' ')" != "0" ]; then
      printf '\n'
      dim "This deploy included uncommitted work. Commit it so the repository matches what is live."
    fi
    exit 0
  fi

  # The CLI said it failed. Ask the platform whether it agrees before acting.
  printf '\n'
  dim "The CLI reported a failure. Checking what the platform did with it."
  SETTLED="$(settled_state "$ATTEMPT_LOG")"
  if [ "$SETTLED" = "ready" ]; then
    rm -f "$ATTEMPT_LOG"
    printf '\n'
    bold "Live after all"
    dim "The CLI gave up early; the deployment finished and is serving."
    dim "Log kept at $LOG"
    exit 0
  fi

  if ! transient "$ATTEMPT_LOG"; then
    printf '\n' >&2
    printf 'The deploy failed for a reason that will not change by trying again.\n' >&2
    printf 'The full output is in %s\n' "$LOG" >&2
    printf 'Do not use `glash retry` on it: that produces a placeholder deployment\n' >&2
    printf 'serving the parked page instead of the app.\n' >&2
    rm -f "$ATTEMPT_LOG"
    exit 1
  fi

  rm -f "$ATTEMPT_LOG"
  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    WAIT=$((attempt * 10))
    printf '\n'
    dim "The upload dropped. Trying again in ${WAIT}s."
    sleep "$WAIT"
  fi
  attempt=$((attempt + 1))
done

printf '\n' >&2
printf 'The upload did not get through after %s attempts.\n' "$ATTEMPTS" >&2
printf 'The connection is the limit here, not the build. Options:\n' >&2
printf '  - run it again, on a steadier connection\n' >&2
printf '  - raise the number of tries:  ./.deploy/deploy.sh --attempts 6\n' >&2
printf '  - send fewer chunks at once:  ./.deploy/deploy.sh --concurrency 2\n' >&2
printf 'Full output: %s\n' "$LOG" >&2
exit 1
