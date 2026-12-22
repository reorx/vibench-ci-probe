#!/bin/bash
# Installs, recovers and upgrades Vibench on a throwaway GitHub machine, the way a user would.
#
#   accept.sh <packages> <logs> <scenario>...
#
# <packages> holds good/ and broken/ (each one vibench-<version>-darwin-arm64.tar.gz with its .release.json) and
# install.sh. With RELEASE=X.Y.Z they are that public Release's: signed, no broken/, and `fresh` downloads by version.
#
# Scenarios, each from a machine without Vibench:
#   fresh      the package's own installer, setup
#   recover    public 1.2.5, whose setup fails on macOS 15; upgrade; setup
#   reinstall  public 1.2.5, whose setup fails on macOS 15; an upgrade that fails; uninstall --full; fresh
#   upgrade    public 1.2.5 that works (macOS 26); upgrade; rollback; upgrade; uninstall; fresh
#   online     what the 1.2.6 notes tell someone stuck on macOS 15 to type, nothing more: the public installer stops in
#              setup, `vibench upgrade`, `vibench setup`. Needs RELEASE and the app site switched to it
# macOS's own bash 3.2.
set -euo pipefail

# It uninstalls ~/.vibench with all its data before each scenario.
if [ "${GITHUB_ACTIONS:-}" != true ]; then
  echo 'only for a throwaway GitHub machine' >&2
  exit 2
fi

here=$(cd "$(dirname "$0")" && pwd)
old=1.2.5
bin=$HOME/.vibench/bin/vibench
# A package built here is not signed, the public 1.2.5 is. Without this the installer and the upgrade refuse it.
if [ -z "${RELEASE:-}" ]; then export VIBENCH_ALLOW_SIGNER_CHANGE=1; fi

version_of() { basename "$1" | sed -E 's/^vibench-(.*)-darwin-arm64\.tar\.gz$/\1/'; }
step() { printf '\n=== %s (%ss)\n' "$1" "$SECONDS"; }
fail() {
  printf '\n!!! %s\n' "$1"
  exit 1
}

setup() {
  local password
  password=$(uuidgen)
  # Account, password twice, 3 = no relay.
  printf '%s\n' probe "$password" "$password" 3 | "$bin" setup --yes --claude-proxy none
}

# Both services run <version>, this Mac's device is online, the page answers.
healthy() {
  python3 -I "$here/tool.py" healthy "$bin" "$1"
  curl -fsS -o /dev/null -w 'page: HTTP %{http_code}, %{size_download} bytes\n' http://127.0.0.1:4638/welcome
}

# As typed in a new Terminal window: ~/.zprofile finds vibench, questions are answered at the prompt.
terminal() { python3 -I "$here/tool.py" terminal "$1"; }

fresh() {
  step "install $(version_of "$good")"
  if [ -n "${RELEASE:-}" ]; then
    sh "$packages/install.sh" --version "$RELEASE" --no-setup
  else
    sh "$packages/install.sh" --package "$good" --no-setup
  fi
  step 'setup'
  setup
  healthy "$(version_of "$good")"
}

public_old() {
  step "public installer, $old"
  curl -fsSL https://vibench.dev/install.sh | sh -s -- --version "$old" --no-setup
}

stuck() {
  public_old
  step "setup of $old, expected to fail"
  if setup; then fail "setup of $old completed: this machine does not show the problem"; fi
  known_failure
  ls -l "$HOME/.vibench" "$HOME/.vibench/data"
}

known_failure() {
  grep -q 'near \\*"ORDER\\*"' "$HOME/.vibench/logs/server.log" || fail 'server.log does not have near "ORDER"'
  echo 'as expected: setup failed and server.log has near "ORDER"'
  "$bin" status || true
}

recover() {
  stuck
  step "upgrade --from $(version_of "$good")"
  "$bin" upgrade --from "$good" --yes
  ls -lR "$HOME/.vibench/backups"
  step 'setup again'
  setup
  healthy "$(version_of "$good")"
  step 'delete the copies the failed starts left, restart'
  ls -l "$HOME/.vibench/data"
  find "$HOME/.vibench/data" -maxdepth 1 -name 'vibench.sqlite.bak-*' -delete
  "$bin" service restart --yes
  healthy "$(version_of "$good")"
}

reinstall() {
  stuck
  step 'the new installer over it, expected to refuse'
  if sh "$packages/install.sh" --package "$good" --no-setup 2>&1 | tee "$packages/refusal.txt"; then
    fail 'the installer replaced the version'
  fi
  grep -q 'vibench upgrade --from' "$packages/refusal.txt" || fail 'refused for another reason'
  if [ -z "${RELEASE:-}" ]; then
    step "upgrade --from $(version_of "$broken"), expected to fail"
    if VIBENCH_ALLOW_TEST_PACKAGE=1 "$bin" upgrade --from "$broken" --yes; then
      fail 'the upgrade to the broken package passed'
    fi
  fi
  [ "$("$bin" --version)" = "$old" ] || fail "not back on $old"
  "$bin" status || true
  step 'uninstall --full in a terminal'
  terminal 'vibench uninstall --full'
  gone
  fresh
}

gone() {
  [ ! -e "$HOME/.vibench" ] || fail "$(ls -la "$HOME/.vibench")"
  if launchctl list | grep com.vibench; then fail 'a service is still loaded'; fi
  echo 'nothing left: no ~/.vibench, no service'
}

upgrade() {
  public_old
  step 'setup'
  setup
  healthy "$old"
  step "upgrade --from $(version_of "$good")"
  "$bin" upgrade --from "$good" --yes
  healthy "$(version_of "$good")"
  step 'rollback'
  "$bin" rollback --yes
  healthy "$old"
  step 'upgrade again'
  "$bin" upgrade --from "$good" --yes
  healthy "$(version_of "$good")"
  step 'uninstall and purge'
  "$bin" uninstall --purge-data --yes
  gone
  fresh
}

online() {
  local code=0 site
  [ -n "${RELEASE:-}" ] || fail 'online needs a public Release: set the release input'
  step 'the version the app site offers'
  site=$(curl -fsSL https://app.vibench.dev/release.json | plutil -extract version raw -o - -)
  echo "$site"
  [ "$site" = "$RELEASE" ] || fail "the app site offers $site, not $RELEASE: switch it first"
  step "the public installer, $old, goes on to setup, expected to fail there"
  terminal "curl -fsSL https://vibench.dev/install.sh | sh -s -- --version $old" || code=$?
  [ "$code" = 1 ] || fail "the installer ended with $code, not with setup's failure"
  [ "$("$bin" --version)" = "$old" ] || fail "$old is not installed"
  known_failure
  step 'vibench upgrade'
  terminal 'vibench upgrade'
  [ "$("$bin" --version)" = "$RELEASE" ] || fail "not on $RELEASE"
  step 'vibench setup'
  terminal 'vibench setup'
  healthy "$RELEASE"
}

packages=$1
good=$(ls "$packages"/good/*.tar.gz)
if [ -z "${RELEASE:-}" ]; then broken=$(ls "$packages"/broken/*.tar.gz); fi

if [ "$2" = --one ]; then
  sw_vers
  "$3"
  step 'done'
  exit
fi

logs=$2
shift 2
failed=0
number=0
for scenario in "$@"; do
  number=$((number + 1))
  folder=$logs/$number-$scenario
  mkdir -p "$folder"
  if [ -x "$bin" ]; then "$bin" uninstall --purge-data --yes; fi
  SECONDS=0
  # The scenario stops at its first failure: a bash of its own, outside any condition that would turn set -e off.
  set +e
  bash "$0" "$packages" --one "$scenario" 2>&1 | tee "$folder/output.log"
  code=${PIPESTATUS[0]}
  set -e
  [ "$code" = 0 ] || failed=1
  printf '{"scenario":"%s","macos":"%s","exit":%s,"seconds":%s}\n' "$scenario" "$(sw_vers -productVersion)" "$code" "$SECONDS" |
    tee "$folder/result.json"
  cp -R "$HOME/.vibench/logs" "$folder/vibench-logs" 2>/dev/null || true
done
exit "$failed"
