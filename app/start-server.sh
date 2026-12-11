#!/bin/bash
# Server launcher, run by the "Local Research Agents.app" binary (Contents/Resources/start-server.sh).
# Never opens a browser and never shows dialogs: errors go to stderr and the exit code, the app shows them.
#   exit 75  the port already answers; nothing was started (the app attaches to the running server)
#   exit 1   could not start (message on stderr)
# Otherwise it `exec`s node in managed mode (LRA_MANAGED=1), so signals reach node directly and node's
# exit code is this script's exit code. Also usable from a terminal.

HERE="$(cd "$(dirname "$0")" && pwd -P)"
# bundle layout: <project>/Local Research Agents.app/Contents/Resources/start-server.sh
PROJECT="${LRA_PROJECT:-$(cd "$HERE/../../.." && pwd -P)}"
PORT="${PORT:-4317}"
LOG="$HOME/Library/Logs/local-research-agents.log"
mkdir -p "$HOME/Library/Logs" 2>/dev/null

log() { printf '%s launcher: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"; }
fail() { log "$*"; echo "local-research-agents: $*" >&2; exit 1; }

# A bundle built from an older checkout carries an older copy of this script (after an update of the project it can
# still use old setting names, and the server then starts without managed mode and cleans nothing up on quit).
# The project's own copy is the current one: hand over to it.
SRC="$PROJECT/app/start-server.sh"
SELF="$HERE/$(basename "$0")"
if [ -z "${LRA_LAUNCHER_HANDOVER:-}" ] && [ -f "$SRC" ] && [ "$HERE" != "$PROJECT/app" ] && ! cmp -s "$SELF" "$SRC"; then
  log "the bundled launcher is older than the project's; using $SRC (rebuild the app with: npm run build:app)"
  export LRA_LAUNCHER_HANDOVER=1 LRA_PROJECT="$PROJECT"
  exec /bin/bash "$SRC"
fi

# GUI apps get a minimal PATH. docker lives in /usr/local/bin (OrbStack/Docker), lms in ~/.lmstudio/bin.
export PATH="$HOME/.lmstudio/bin:/opt/homebrew/bin:/usr/local/bin:$PATH:/usr/bin:/bin:/usr/sbin:/sbin"

node_ok() { [ -x "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null; }

find_node() {
  local c
  # explicit override, then PATH, then the usual places
  for c in "${LRA_NODE:-}" "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node"; do
    [ -n "$c" ] && node_ok "$c" && { echo "$c"; return 0; }
  done
  # version managers: newest installed version first
  # (read line by line: the fnm folder has a space in its path)
  while IFS= read -r c; do
    node_ok "$c" && { echo "$c"; return 0; }
  done < <(ls -d "$HOME"/.nvm/versions/node/*/bin/node \
                 "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node \
                 "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node 2>/dev/null | sort -rV)
  # last resort: ask a login shell (reads the user's profile)
  c="$("${SHELL:-/bin/zsh}" -lic 'command -v node' 2>/dev/null | tail -n 1)"
  [ -n "$c" ] && node_ok "$c" && { echo "$c"; return 0; }
  return 1
}

answers() { [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null)" != "000" ]; }

if answers; then
  log "server already answers on port $PORT; not starting anything"
  echo "local-research-agents: already running on port $PORT" >&2
  exit 75
fi

NODE="$(find_node)" || fail "Could not find Node 24 or newer. Install it (for example with Homebrew) and try again."
cd "$PROJECT" || fail "Cannot open the project folder $PROJECT"
[ -f src/server.ts ] || fail "src/server.ts not found in $PROJECT. Keep the app inside the project folder."
log "starting: $NODE src/server.ts (project $PROJECT)"

export LRA_MANAGED=1
export PORT
exec "$NODE" src/server.ts </dev/null >>"$LOG" 2>&1
