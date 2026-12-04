#!/usr/bin/env bash
set -euo pipefail

# Sync feat/fenced-threads onto latest upstream/main (pingdotgg/t3code),
# run fencing + update-guardrail tests, build P3 Code artifacts, and
# optionally deploy across the entire Tailnet fleet.
#
# Usage:
#   ./scripts/sync-fenced-fork.sh                  # rebase, test, build desktop bundle
#   ./scripts/sync-fenced-fork.sh --dmg            # also build macOS arm64 DMG
#   ./scripts/sync-fenced-fork.sh --deploy         # rebase, test, build macOS+Linux, deploy fleet
#   ./scripts/sync-fenced-fork.sh --deploy --bots  # also deploy the 4 fleet Hermes bot servers
#   ./scripts/sync-fenced-fork.sh --no-sync --deploy
#                                                  # skip git rebase; build + deploy current HEAD
#   ./scripts/sync-fenced-fork.sh --install-local  # install latest built DMG into /Applications/P3 Code.app
#   ./scripts/sync-fenced-fork.sh --push           # force-with-lease push feat/fenced-threads to origin
#   ./scripts/sync-fenced-fork.sh --hosts "mac-mini beelink" --no-sync --deploy
#                                                  # deploy to a subset of hosts/bots
#                                                  # valid targets: mac-mini plebdev-ultra beelink tower frostr
#                                                  #                minibot ultrabot beebot towerbot

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRANCH="feat/fenced-threads"
NODE_SEA_VERSION="26.13.1"
NODE_SEA_DIR="$HOME/.cache/p3code-node/node-v${NODE_SEA_VERSION}-darwin-arm64"
DEFAULT_HOSTS="mac-mini plebdev-ultra beelink tower frostr"
DEFAULT_BOTS="minibot ultrabot beebot towerbot"

DO_SYNC=1
BUILD_DMG=0
DO_DEPLOY=0
INCLUDE_BOTS=0
SKIP_BUILD=0
INSTALL_LOCAL_ONLY=0
PUSH_ORIGIN=0
HOSTS="$DEFAULT_HOSTS"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-sync) DO_SYNC=0 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --dmg) BUILD_DMG=1 ;;
    --deploy)
      DO_DEPLOY=1
      BUILD_DMG=1
      ;;
    --bots)
      INCLUDE_BOTS=1
      DO_DEPLOY=1
      BUILD_DMG=1
      ;;
    --install-local) INSTALL_LOCAL_ONLY=1 ;;
    --push) PUSH_ORIGIN=1 ;;
    --hosts)
      shift
      HOSTS="${1:-}"
      if [[ -z "$HOSTS" ]]; then
        echo "--hosts requires a non-empty value" >&2
        exit 1
      fi
      ;;
    -h|--help)
      sed -n '4,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [[ "$INCLUDE_BOTS" -eq 1 ]]; then
  for bot in $DEFAULT_BOTS; do
    if [[ " $HOSTS " != *" $bot "* ]]; then
      HOSTS="$HOSTS $bot"
    fi
  done
fi

cd "$REPO_ROOT"

ensure_sea_node() {
  if [[ ! -x "$NODE_SEA_DIR/bin/node" ]]; then
    echo "==> Downloading official Node v${NODE_SEA_VERSION} (with SEA enabled)..."
    mkdir -p "$(dirname "$NODE_SEA_DIR")"
    local tmp_tar="/tmp/node-v${NODE_SEA_VERSION}-darwin-arm64.tar.gz"
    curl -fsSL "https://nodejs.org/dist/v${NODE_SEA_VERSION}/node-v${NODE_SEA_VERSION}-darwin-arm64.tar.gz" -o "$tmp_tar"
    tar -xzf "$tmp_tar" -C "$(dirname "$NODE_SEA_DIR")"
    rm -f "$tmp_tar"
  fi
  export PATH="$REPO_ROOT/node_modules/.bin:$NODE_SEA_DIR/bin:$PATH"
}

install_local_app() {
  local dmg="$1"
  if [[ ! -f "$dmg" ]]; then
    echo "DMG not found: $dmg" >&2
    exit 1
  fi
  if pgrep -f "/Applications/P3 Code.app/Contents/MacOS/P3 Code" >/dev/null 2>&1; then
    echo "==> P3 Code.app is currently running locally; skipping live overwrite of /Applications/P3 Code.app."
    echo "    Quit P3 Code.app, then run:"
    echo "      $REPO_ROOT/scripts/sync-fenced-fork.sh --install-local"
    return 0
  fi
  echo "==> Installing /Applications/P3 Code.app from $dmg..."
  local mnt="/tmp/p3code-dmg-install-$$"
  mkdir -p "$mnt"
  hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$dmg" >/dev/null
  trap 'hdiutil detach "'"$mnt"'" -quiet >/dev/null 2>&1 || true; rmdir "'"$mnt"'" 2>/dev/null || true' RETURN
  rm -rf "/Applications/P3 Code.app"
  cp -R "$mnt/P3 Code.app" "/Applications/P3 Code.app"
  echo "    Installed /Applications/P3 Code.app"
}

if [[ "$INSTALL_LOCAL_ONLY" -eq 1 ]]; then
  VERSION="$(node -p "require('./apps/server/package.json').version")"
  install_local_app "$REPO_ROOT/release/P3-Code-${VERSION}-arm64.dmg"
  exit 0
fi

if [[ "$DO_SYNC" -eq 1 ]]; then
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "Working tree is dirty. Commit or stash changes before syncing (or pass --no-sync)." >&2
    exit 1
  fi

  echo "==> Fetching upstream (pingdotgg/t3code)..."
  git fetch upstream main

  echo "==> Checking out $BRANCH..."
  git checkout "$BRANCH"

  BEFORE_LOCK_SHA="$(git rev-parse HEAD:pnpm-lock.yaml 2>/dev/null || true)"

  echo "==> Rebasing $BRANCH onto upstream/main..."
  git rebase upstream/main

  AFTER_LOCK_SHA="$(git rev-parse HEAD:pnpm-lock.yaml 2>/dev/null || true)"
  if [[ "$BEFORE_LOCK_SHA" != "$AFTER_LOCK_SHA" ]]; then
    echo "==> pnpm-lock.yaml changed; running pnpm install..."
    pnpm install
  fi
fi

ensure_sea_node
VERSION="$(node -p "require('./apps/server/package.json').version")"
DMG_PATH="$REPO_ROOT/release/P3-Code-${VERSION}-arm64.dmg"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "==> Building P3 Code v${VERSION} at $(git rev-parse --short HEAD)..."

  echo "==> Running fencing, telemetry, Bots-tab, MCP, and update guardrail test suites..."
  vp test run \
    apps/server/src/fencing/FencingService.test.ts \
    apps/web/src/state/fencing.test.ts \
    apps/server/src/textGeneration/TextGeneration.fencing.test.ts \
    apps/server/src/project/ThreadWorkspaceService.fencing.test.ts \
    apps/web/src/components/chat/useComposerMenuItems.fencing.test.ts \
    apps/server/src/speech/postProcessing.test.ts \
    apps/server/src/speech/http.test.ts \
    packages/provider-core/src/server/instanceEnvironment.test.ts \
    apps/server/src/policy/managedUpdates.test.ts \
    apps/desktop/src/updates/DesktopUpdates.test.ts \
    apps/server/src/telemetry/AnalyticsService.test.ts \
    packages/shared/src/otelEnvironment.test.ts \
    apps/server/src/cloud/relayTracing.test.ts \
    apps/server/src/cloud/publicConfig.test.ts \
    apps/server/src/cloud/http.test.ts \
    apps/server/src/cli/up.test.ts \
    apps/web/src/cloud/publicConfig.test.ts \
    apps/web/src/components/settings/SavedEnvironmentRows.browser.test.tsx \
    apps/desktop/src/ipc/methods/window.test.ts \
    apps/server/src/feedback/FeedbackService.test.ts \
    apps/web/src/components/sidebar/sidebarTabs.logic.test.ts \
    apps/web/src/state/botProjects.test.ts \
    apps/web/src/components/Sidebar.tabs.browser.test.tsx \
    apps/web/src/components/Sidebar.botSettle.browser.test.tsx \
    apps/server/src/mcp/McpHttpServer.test.ts \
    apps/server/src/mcp/OrchestratorMcpService.test.ts \
    apps/server/src/mcp/toolkits/project/handlers.test.ts \
    apps/server/src/mcp/toolkits/environment/handlers.test.ts \
    apps/server/src/relay/AgentAwarenessRelay.test.ts \
    apps/server/src/orchestration-v2/ThreadManagementService.test.ts \
    apps/server/src/provider/AgentContextBudget.test.ts

  echo "==> Building desktop, server, and web bundles..."
  vp run build:desktop

  rm -rf apps/server/dist/client
  cp -R apps/web/dist apps/server/dist/client

  if [[ "$BUILD_DMG" -eq 1 ]]; then
    echo "==> Building macOS arm64 DMG ($DMG_PATH)..."
    node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 --output-dir release --skip-build
  fi
fi

if [[ "$PUSH_ORIGIN" -eq 1 ]]; then
  echo "==> Pushing $BRANCH to origin..."
  git push --force-with-lease -u origin "$BRANCH"
fi

if [[ "$DO_DEPLOY" -eq 0 ]]; then
  echo "==> Done at $(git rev-parse --short HEAD)."
  exit 0
fi

SHORT_SHA="$(git rev-parse --short HEAD)"

# Determine required target platform builds
NEED_MAC_CLI=0
NEED_LINUX=0
for h in $HOSTS; do
  case "$h" in
    mac-mini|minibot) NEED_MAC_CLI=1 ;;
    *) NEED_LINUX=1 ;;
  esac
done

# Build macOS arm64 standalone CLI archive (for mac-mini and minibot)
MAC_ARCHIVE="$REPO_ROOT/release/t3-${VERSION}-p3code-darwin-arm64.tar.gz"
if [[ "$NEED_MAC_CLI" -eq 1 && ( "$SKIP_BUILD" -eq 0 || ! -f "$MAC_ARCHIVE" ) ]]; then
  echo "==> Building macOS arm64 standalone executable + CLI archive ($MAC_ARCHIVE)..."
  MAC_RESMON="$REPO_ROOT/native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor"
  if [[ ! -x "$MAC_RESMON" ]]; then
    MAC_RESMON="$REPO_ROOT/native/resource-monitor/target/release/t3-resource-monitor"
  fi
  if [[ ! -x "$MAC_RESMON" ]]; then
    (cd "$REPO_ROOT/native/resource-monitor" && cargo build --release)
    MAC_RESMON="$REPO_ROOT/native/resource-monitor/target/release/t3-resource-monitor"
  fi
  mkdir -p "$REPO_ROOT/apps/server/dist/resource-monitor/darwin-arm64"
  cp -f "$MAC_RESMON" "$REPO_ROOT/apps/server/dist/resource-monitor/darwin-arm64/t3-resource-monitor"
  (cd "$REPO_ROOT/apps/server" && node scripts/cli.ts build-exe --target darwin-arm64)
  node scripts/build-cli-archive.ts --platform mac --arch arm64 --version "${VERSION}-p3code" --output-dir release
fi

# Cross-build Linux x64 standalone executable + clean web client tarball (for Linux hosts)
CLIENT_TAR="/tmp/p3code-client-$$.tar.gz"
LINUX_BIN="$REPO_ROOT/apps/server/dist-exe/t3-linux-x64"
cleanup_tmp() {
  rm -f "$CLIENT_TAR"
}
trap cleanup_tmp EXIT

if [[ "$NEED_LINUX" -eq 1 ]]; then
  if [[ "$SKIP_BUILD" -eq 0 || ! -x "$LINUX_BIN" ]]; then
    echo "==> Cross-building Linux x64 standalone executable..."
    (cd "$REPO_ROOT/apps/server" && node scripts/cli.ts build-exe --target linux-x64)
  fi
  echo "==> Packing web client bundle..."
  COPYFILE_DISABLE=1 tar -czf "$CLIENT_TAR" -C "$REPO_ROOT/apps/server/dist" client
fi

deploy_mac_mini() {
  echo "==> Deploying to mac-mini..."
  local mnt="/tmp/p3code-dmg-macmini-$$"
  mkdir -p "$mnt"
  hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$DMG_PATH" >/dev/null
  rsync -az --delete "$mnt/P3 Code.app/" "mac-mini:'/Applications/P3 Code.app/'"
  hdiutil detach "$mnt" -quiet >/dev/null 2>&1 || true
  rmdir "$mnt" 2>/dev/null || true

  ssh mac-mini "mkdir -p ~/.cache/p3code"
  scp "$MAC_ARCHIVE" "mac-mini:~/.cache/p3code/t3-darwin-arm64.tar.gz"
  ssh mac-mini "VERSION='$VERSION' bash -s" <<'REMOTE'
set -euo pipefail
VERS_DIR="$HOME/.t3/runtime/versions"
DEST="$VERS_DIR/$VERSION"
TMP_DIR="$VERS_DIR/.staging-$VERSION-$$"
PLIST="$HOME/Library/LaunchAgents/com.t3tools.t3code.service.plist"
STATE="$HOME/.t3/runtime/service-state.json"
BIN="$HOME/.local/bin/t3"
UID_NUM=$(id -u)

rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
tar -xzf ~/.cache/p3code/t3-darwin-arm64.tar.gz --strip-components=1 -C "$TMP_DIR"
printf "%s\n" "$VERSION" > "$TMP_DIR/.install-complete"

launchctl bootout "gui/$UID_NUM/com.t3tools.t3code.service" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  launchctl print "gui/$UID_NUM/com.t3tools.t3code.service" >/dev/null 2>&1 || break
  sleep 1
done

rm -rf "$DEST.old"
[ -d "$DEST" ] && mv "$DEST" "$DEST.old"
mv "$TMP_DIR" "$DEST"
rm -rf "$DEST.old"

[ -f "$PLIST.pre-p3code.bak" ] || cp -a "$PLIST" "$PLIST.pre-p3code.bak"
sed -E "s|runtime/versions/[^/<]+/t3|runtime/versions/$VERSION/t3|g" "$PLIST" > "$PLIST.tmp"
mv "$PLIST.tmp" "$PLIST"
plutil -lint "$PLIST" >/dev/null

[ -f "$STATE.pre-p3code.bak" ] || cp -a "$STATE" "$STATE.pre-p3code.bak"
printf '{"protocol":4,"activeVersion":"%s"}\n' "$VERSION" > "$STATE"
chmod 600 "$STATE"

[ -f "$BIN.pre-p3code.bak" ] || cp -a "$BIN" "$BIN.pre-p3code.bak"
printf "#!/bin/sh\nexec '%s/t3' \"\$@\"\n" "$DEST" > "$BIN"
chmod 755 "$BIN"

rm -f "$HOME/.t3/runtime/.service-stopping" ~/.cache/p3code/t3-darwin-arm64.tar.gz

launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || true
launchctl kickstart -k "gui/$UID_NUM/com.t3tools.t3code.service"

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:3773/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3773/api/fencing)
TITLE=$(curl -s --max-time 5 http://127.0.0.1:3773/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    mac-mini verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
REMOTE
}

deploy_plebdev_ultra() {
  echo "==> Deploying to plebdev-ultra..."
  ssh plebdev-ultra "mkdir -p ~/.cache/p3code"
  scp "$LINUX_BIN" "plebdev-ultra:~/.cache/p3code/t3-linux-x64"
  scp "$CLIENT_TAR" "plebdev-ultra:~/.cache/p3code/client.tar.gz"
  ssh plebdev-ultra "VERSION='$VERSION' bash -s" <<'REMOTE'
set -euo pipefail
VERS_DIR="$HOME/.t3/runtime/versions"
DEST="$VERS_DIR/$VERSION"
TMP_DIR="$VERS_DIR/.staging-$VERSION-$$"
UNIT="$HOME/.config/systemd/user/t3code.service"
STATE="$HOME/.t3/runtime/service-state.json"
BIN="$HOME/.local/bin/t3"

# Pick an existing runtime to carry over native deps (lib/, node_modules/, resource-monitor/)
BASE_DIR="$DEST"
if [ ! -d "$BASE_DIR/node_modules" ]; then
  BASE_DIR=$(ls -dt "$VERS_DIR"/* 2>/dev/null | head -n 1)
fi
if [ -z "${BASE_DIR:-}" ] || [ ! -d "$BASE_DIR/node_modules" ]; then
  echo "No existing runtime base found in $VERS_DIR on plebdev-ultra" >&2
  exit 1
fi

rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
for item in lib node_modules resource-monitor; do
  [ -e "$BASE_DIR/$item" ] && cp -a "$BASE_DIR/$item" "$TMP_DIR/$item"
done
mv ~/.cache/p3code/t3-linux-x64 "$TMP_DIR/t3"
chmod 755 "$TMP_DIR/t3"
mkdir -p "$TMP_DIR/client"
tar -xzf ~/.cache/p3code/client.tar.gz --strip-components=1 -C "$TMP_DIR/client"
rm -f ~/.cache/p3code/client.tar.gz
printf "%s\n" "$VERSION" > "$TMP_DIR/.install-complete"

"$TMP_DIR/t3" --version

systemctl --user stop t3code.service || true
rm -rf "$DEST.old"
[ -d "$DEST" ] && mv "$DEST" "$DEST.old"
mv "$TMP_DIR" "$DEST"
rm -rf "$DEST.old"

[ -f "$UNIT.pre-p3code.bak" ] || cp -a "$UNIT" "$UNIT.pre-p3code.bak"
sed -E "s|runtime/versions/[^/]+/t3|runtime/versions/$VERSION/t3|g" "$UNIT" > "$UNIT.tmp"
mv "$UNIT.tmp" "$UNIT"

[ -f "$STATE.pre-p3code.bak" ] || cp -a "$STATE" "$STATE.pre-p3code.bak"
printf '{"protocol":4,"activeVersion":"%s"}\n' "$VERSION" > "$STATE"
chmod 600 "$STATE"

[ -f "$BIN.pre-p3code.bak" ] || cp -a "$BIN" "$BIN.pre-p3code.bak"
printf "#!/bin/sh\nexec '%s/t3' \"\$@\"\n" "$DEST" > "$BIN"
chmod 755 "$BIN"

rm -f "$HOME/.t3/runtime/.service-stopping"
systemctl --user daemon-reload
systemctl --user reset-failed t3code.service 2>/dev/null || true
systemctl --user start t3code.service

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:3773/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3773/api/fencing)
TITLE=$(curl -s --max-time 5 http://127.0.0.1:3773/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    plebdev-ultra verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
REMOTE
}

deploy_nixos_host() {
  local host="$1"
  echo "==> Deploying to $host (NixOS)..."
  ssh "$host" "mkdir -p ~/.cache/p3code ~/.local/share/p3-code"
  scp "$LINUX_BIN" "${host}:~/.cache/p3code/t3-linux-x64"
  scp "$CLIENT_TAR" "${host}:~/.cache/p3code/client.tar.gz"
  ssh "$host" "VERSION='$VERSION' HOST_NAME='$host' bash -s" <<'REMOTE'
set -euo pipefail
ROOT="$HOME/.local/share/p3-code"
DEST="$ROOT/${VERSION}-p3code-linux-x64"
TMP_DIR="$ROOT/.staging-${VERSION}-$$"
PE=$(ls -d /nix/store/*patchelf*/bin/patchelf | head -n 1)

# Pick an existing patched runtime on this host for native deps + NixOS interpreter/rpath
BASE_DIR="$DEST"
if [ ! -x "$BASE_DIR/t3" ]; then
  BASE_DIR=$(ls -dt "$ROOT"/*-p3code-linux-x64 "$HOME/.local/share/t3-nightly"/*/*-linux-x64 2>/dev/null | head -n 1)
fi
if [ -z "${BASE_DIR:-}" ] || [ ! -x "$BASE_DIR/t3" ]; then
  echo "No existing patched Linux runtime found on $HOST_NAME" >&2
  exit 1
fi

INTERP=$("$PE" --print-interpreter "$BASE_DIR/t3")
RPATH=$("$PE" --print-rpath "$BASE_DIR/t3")

rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
for item in lib node_modules resource-monitor; do
  [ -e "$BASE_DIR/$item" ] && cp -a "$BASE_DIR/$item" "$TMP_DIR/$item"
done
mv ~/.cache/p3code/t3-linux-x64 "$TMP_DIR/t3"
chmod 755 "$TMP_DIR/t3"
"$PE" --set-interpreter "$INTERP" --set-rpath "$RPATH" "$TMP_DIR/t3"

mkdir -p "$TMP_DIR/client"
tar -xzf ~/.cache/p3code/client.tar.gz --strip-components=1 -C "$TMP_DIR/client"
rm -f ~/.cache/p3code/client.tar.gz

# Smoke-test before touching the live runtime or systemd
"$TMP_DIR/t3" --version

rm -rf "$DEST.old"
[ -d "$DEST" ] && mv "$DEST" "$DEST.old"
mv "$TMP_DIR" "$DEST"
rm -rf "$DEST.old"

CONF="$HOME/.config/systemd/user/t3-development.service.d/nightly.conf"
[ -f "$CONF.pre-p3code.bak" ] || cp -a "$CONF" "$CONF.pre-p3code.bak"
cat > "$CONF" <<EOF
# P3 Code ${VERSION} (feat/fenced-threads). Restore nightly.conf.pre-p3code.bak + daemon-reload to roll back.
[Service]
ExecStart=
ExecStart=$DEST/t3 serve --mode desktop --host 127.0.0.1 --port 3773 --base-dir %h/.t3 --no-browser
EOF

systemctl --user daemon-reload
systemctl --user restart t3-development.service

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:3773/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3773/api/fencing)
TITLE=$(curl -s --max-time 5 http://127.0.0.1:3773/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    $HOST_NAME verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
REMOTE
}

deploy_frostr() {
  echo "==> Deploying to frostr-edge-1 (Ubuntu GCP server, frostrbot-t3.service)..."
  ssh frostr-edge-1 "mkdir -p ~/.cache/p3code"
  scp "$LINUX_BIN" "frostr-edge-1:~/.cache/p3code/t3-linux-x64"
  scp "$CLIENT_TAR" "frostr-edge-1:~/.cache/p3code/client.tar.gz"
  ssh frostr-edge-1 "cat > ~/.cache/p3code/deploy-frostr.sh && chmod 700 ~/.cache/p3code/deploy-frostr.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail
DEST="/usr/local/lib/t3-code-frostrbot"
CACHE="/home/plebdev/.cache/p3code"
TMP_BIN="$DEST/t3.new.$$"
TMP_CLIENT="$DEST/client.new.$$"

cp "$CACHE/t3-linux-x64" "$TMP_BIN"
chmod 755 "$TMP_BIN"
chown root:root "$TMP_BIN"
"$TMP_BIN" --version

rm -rf "$TMP_CLIENT"
mkdir -p "$TMP_CLIENT"
tar -xzf "$CACHE/client.tar.gz" --strip-components=1 -C "$TMP_CLIENT"
chown -R root:root "$TMP_CLIENT"

systemctl stop frostrbot-t3.service || true

mv "$TMP_BIN" "$DEST/t3"
rm -rf "$DEST/client.old"
[ -d "$DEST/client" ] && mv "$DEST/client" "$DEST/client.old"
mv "$TMP_CLIENT" "$DEST/client"
rm -rf "$DEST/client.old" "$DEST"/._* "$DEST/client"/._*

systemctl start frostrbot-t3.service

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://100.101.214.92:3210/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://100.101.214.92:3210/api/fencing)
TITLE=$(curl -s --max-time 5 http://100.101.214.92:3210/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    frostr-edge-1 verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
rm -f "$CACHE/t3-linux-x64" "$CACHE/client.tar.gz" "$CACHE/deploy-frostr.sh"
REMOTE
  ssh -t frostr-edge-1 "sudo bash /home/plebdev/.cache/p3code/deploy-frostr.sh"
}

deploy_minibot() {
  echo "==> Deploying to minibot (mac-mini LaunchDaemon ai.plebdevs.minibot-t3)..."
  ssh mac-mini "mkdir -p ~/.cache/p3code"
  scp "$MAC_ARCHIVE" "mac-mini:~/.cache/p3code/t3-minibot-darwin-arm64.tar.gz"
  ssh mac-mini "cat > ~/.cache/p3code/deploy-minibot.sh && chmod 700 ~/.cache/p3code/deploy-minibot.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail
DEST="/usr/local/lib/t3-code-minibot"
PLIST="/Library/LaunchDaemons/ai.plebdevs.minibot-t3.plist"
CACHE="/Users/plebdev/.cache/p3code"
STAGE="/tmp/p3code-minibot-stage-$$"
trap 'rm -rf "$STAGE"' EXIT

rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$CACHE/t3-minibot-darwin-arm64.tar.gz" --strip-components=1 -C "$STAGE"
[ -x "$STAGE/t3" ] && [ -f "$STAGE/client/index.html" ]
[ -e "$STAGE/node_modules" ] || ln -s "$DEST/node_modules" "$STAGE/node_modules"
"$STAGE/t3" --version

launchctl bootout system/ai.plebdevs.minibot-t3 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  launchctl print system/ai.plebdevs.minibot-t3 >/dev/null 2>&1 || break
  sleep 1
done

[ -x "$DEST/t3" ] && cp -a "$DEST/t3" "$DEST/t3.prev"
cp -f "$STAGE/t3" "$DEST/t3"
chmod 755 "$DEST/t3"
chown root:wheel "$DEST/t3"

rm -rf "$DEST/client.old"
[ -d "$DEST/client" ] && mv "$DEST/client" "$DEST/client.old"
cp -R "$STAGE/client" "$DEST/client"
chown -R root:wheel "$DEST/client"
rm -rf "$DEST/client.old" "$DEST"/._* "$DEST/client"/._*

launchctl bootstrap system "$PLIST" 2>/dev/null || true
launchctl kickstart -k system/ai.plebdevs.minibot-t3

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://100.121.44.62:3210/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://100.121.44.62:3210/api/fencing)
TITLE=$(curl -s --max-time 5 http://100.121.44.62:3210/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    minibot verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
rm -f "$CACHE/t3-minibot-darwin-arm64.tar.gz" "$CACHE/deploy-minibot.sh"
REMOTE
  ssh -t mac-mini "sudo bash /Users/plebdev/.cache/p3code/deploy-minibot.sh"
}

deploy_ultrabot() {
  echo "==> Deploying to ultrabot (plebdev-ultra systemd ultrabot-t3.service)..."
  ssh plebdev-ultra "mkdir -p ~/.cache/p3code"
  scp "$LINUX_BIN" "plebdev-ultra:~/.cache/p3code/t3-ultrabot-linux-x64"
  scp "$CLIENT_TAR" "plebdev-ultra:~/.cache/p3code/client-ultrabot.tar.gz"
  ssh plebdev-ultra "cat > ~/.cache/p3code/deploy-ultrabot.sh && chmod 700 ~/.cache/p3code/deploy-ultrabot.sh" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail
DEST="/usr/local/lib/t3-code-ultrabot"
CACHE="/home/plebdev/.cache/p3code"
STAGE="/tmp/p3code-ultrabot-stage-$$"
trap 'rm -rf "$STAGE"' EXIT

rm -rf "$STAGE"
mkdir -p "$STAGE/client"
cp "$CACHE/t3-ultrabot-linux-x64" "$STAGE/t3"
chmod 755 "$STAGE/t3"
ln -s "$DEST/node_modules" "$STAGE/node_modules"
"$STAGE/t3" --version

tar -xzf "$CACHE/client-ultrabot.tar.gz" --strip-components=1 -C "$STAGE/client"
[ -f "$STAGE/client/index.html" ]

systemctl stop ultrabot-t3.service || true

cp -f "$STAGE/t3" "$DEST/t3.new"
chmod 755 "$DEST/t3.new"
chown root:root "$DEST/t3.new"
mv "$DEST/t3.new" "$DEST/t3"

rm -rf "$DEST/client.old"
[ -d "$DEST/client" ] && mv "$DEST/client" "$DEST/client.old"
cp -R "$STAGE/client" "$DEST/client"
chown -R root:root "$DEST/client"
rm -rf "$DEST/client.old" "$DEST"/._* "$DEST/client"/._*

systemctl start ultrabot-t3.service

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://100.75.199.47:3210/api/fencing || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://100.75.199.47:3210/api/fencing)
TITLE=$(curl -s --max-time 5 http://100.75.199.47:3210/ | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    ultrabot verified: fencing_http=$CODE web_title=$TITLE"
[ "$CODE" = "401" ]
rm -f "$CACHE/t3-ultrabot-linux-x64" "$CACHE/client-ultrabot.tar.gz" "$CACHE/deploy-ultrabot.sh"
REMOTE
  ssh -t plebdev-ultra "sudo bash /home/plebdev/.cache/p3code/deploy-ultrabot.sh"
}

deploy_nixos_bot() {
  local host="$1"
  local bot="$2"
  local service="$3"
  local bind_ip="$4"
  echo "==> Deploying to $bot ($host NixOS systemd $service)..."
  ssh "$host" "mkdir -p ~/.cache/p3code"
  scp "$LINUX_BIN" "${host}:~/.cache/p3code/t3-${bot}-linux-x64"
  scp "$CLIENT_TAR" "${host}:~/.cache/p3code/client-${bot}.tar.gz"
  ssh "$host" "cat > ~/.cache/p3code/deploy-${bot}.sh && chmod 700 ~/.cache/p3code/deploy-${bot}.sh" <<REMOTE
#!/usr/bin/env bash
set -euo pipefail
ROOT="/opt/p3-code"
BASE_DIR="\$ROOT/current"
DEST="\$ROOT/${VERSION}-p3code-linux-x64-${SHORT_SHA}"
TMP_DIR="\$ROOT/.staging-${VERSION}-${SHORT_SHA}-\$\$"
CACHE="/home/plebdevs/.cache/p3code"
SERVICE="${service}"
BIND_IP="${bind_ip}"
BOT="${bot}"

if [ ! -x "\$BASE_DIR/t3" ]; then
  echo "No existing runtime at \$BASE_DIR on \$BOT" >&2
  exit 1
fi

rm -rf "\$TMP_DIR"
mkdir -p "\$TMP_DIR/client"
for item in lib node_modules resource-monitor; do
  [ -e "\$BASE_DIR/\$item" ] && cp -a "\$BASE_DIR/\$item" "\$TMP_DIR/\$item"
done

cp "\$CACHE/t3-\${BOT}-linux-x64" "\$TMP_DIR/t3"
chmod 755 "\$TMP_DIR/t3"
if ! "\$TMP_DIR/t3" --version >/dev/null 2>&1; then
  PE=\$(ls -d /nix/store/*patchelf*/bin/patchelf 2>/dev/null | head -n 1 || true)
  if [ -z "\$PE" ]; then
    echo "Binary failed --version and patchelf not found on \$BOT" >&2
    exit 1
  fi
  INTERP=\$("\$PE" --print-interpreter "\$BASE_DIR/t3")
  RPATH=\$("\$PE" --print-rpath "\$BASE_DIR/t3")
  "\$PE" --set-interpreter "\$INTERP" --set-rpath "\$RPATH" "\$TMP_DIR/t3"
fi
"\$TMP_DIR/t3" --version

tar -xzf "\$CACHE/client-\${BOT}.tar.gz" --strip-components=1 -C "\$TMP_DIR/client"
[ -f "\$TMP_DIR/client/index.html" ]
rm -rf "\$TMP_DIR"/._* "\$TMP_DIR/client"/._*
chown -R root:root "\$TMP_DIR"

systemctl stop "\$SERVICE" || true
rm -rf "\$DEST.old"
[ -d "\$DEST" ] && mv "\$DEST" "\$DEST.old"
mv "\$TMP_DIR" "\$DEST"
ln -sfn "\$DEST" "\$ROOT/current"
rm -rf "\$DEST.old"

systemctl start "\$SERVICE"

for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [ "\$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://\${BIND_IP}:3210/api/fencing" || true)" = "401" ]; then
    break
  fi
  sleep 1
done

CODE=\$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://\${BIND_IP}:3210/api/fencing")
TITLE=\$(curl -s --max-time 5 "http://\${BIND_IP}:3210/" | grep -o '<title>[^<]*</title>' | head -n 1 || true)
echo "    \${BOT} verified: fencing_http=\$CODE web_title=\$TITLE"
[ "\$CODE" = "401" ]
rm -f "\$CACHE/t3-\${BOT}-linux-x64" "\$CACHE/client-\${BOT}.tar.gz" "\$CACHE/deploy-\${BOT}.sh"
REMOTE
  ssh -t "$host" "sudo bash /home/plebdevs/.cache/p3code/deploy-${bot}.sh"
}

for h in $HOSTS; do
  case "$h" in
    mac-mini) deploy_mac_mini ;;
    plebdev-ultra) deploy_plebdev_ultra ;;
    beelink|tower) deploy_nixos_host "$h" ;;
    frostr|frostr-edge-1) deploy_frostr ;;
    minibot) deploy_minibot ;;
    ultrabot) deploy_ultrabot ;;
    beebot) deploy_nixos_bot "beelink" "beebot" "beebot-t3.service" "100.73.248.46" ;;
    towerbot) deploy_nixos_bot "tower" "towerbot" "towerbot-t3.service" "100.103.138.119" ;;
    *)
      echo "Unknown host in --hosts: $h" >&2
      exit 1
      ;;
  esac
done

install_local_app "$DMG_PATH"

echo "==> Fleet sync & deploy complete at $(git rev-parse --short HEAD)."
