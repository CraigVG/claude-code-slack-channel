#!/bin/bash
# drillerdb-deploy.sh — update, check and reconnect the DrillerDB slack-channel
# plugin on one host. DrillerDB fork only.
#
#   drillerdb-deploy.sh status
#       Fork branch tip, the commit on disk, and the commit each running
#       session's plugin was started from. "RECONNECT" marks a session that
#       still runs older code than the disk.
#   drillerdb-deploy.sh deploy
#       Fetch the fork's drillerdb branch into the installed checkout, install
#       dependencies if package.json or bun.lock changed, typecheck, then run
#       status. Running sessions keep their old code until reconnected.
#   drillerdb-deploy.sh reconnect <tmux-socket> <tmux-target>
#       Reconnect the plugin in one idle Claude Code session through its /mcp
#       menu (Reconnect restarts only the plugin; teammates and background
#       tasks keep running). Refuses if the session is mid-turn or its prompt
#       holds text. Hive: `reconnect default hive` (Melissa) and
#       `reconnect hive-dev hive-dev` (Hive Dev).
#
# Env: SLACK_PLUGIN_DIR (default: the drillerdb-channels plugin cache),
#      SLACK_CHANNELS_DIR (default ~/.claude/channels), DRILLERDB_BRANCH
#      (default drillerdb).
set -uo pipefail
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

PLUGIN_DIR="${SLACK_PLUGIN_DIR:-$HOME/.claude/plugins/cache/drillerdb-channels/slack-channel/0.1.0}"
CHANNELS_DIR="${SLACK_CHANNELS_DIR:-$HOME/.claude/channels}"
BRANCH="${DRILLERDB_BRANCH:-drillerdb}"

die() { echo "error: $*" >&2; exit 1; }
[ -d "$PLUGIN_DIR/.git" ] || die "$PLUGIN_DIR is not a git checkout"

# The remote that points at the CraigVG fork (named "fork" on the Hive,
# "origin" in a plain clone of the fork).
fork_remote() {
  git -C "$PLUGIN_DIR" remote -v | awk '/CraigVG\/claude-code-slack-channel/ && /\(fetch\)/ {print $1; exit}'
}

short() { printf '%s' "${1:0:7}"; }

cmd_status() {
  local remote tip disk
  remote=$(fork_remote)
  [ -n "$remote" ] || die "no remote for CraigVG/claude-code-slack-channel in $PLUGIN_DIR"
  git -C "$PLUGIN_DIR" fetch -q "$remote" "$BRANCH" || echo "warning: fetch from $remote failed; tip may be stale" >&2
  tip=$(git -C "$PLUGIN_DIR" rev-parse "$remote/$BRANCH" 2>/dev/null || echo unknown)
  disk=$(git -C "$PLUGIN_DIR" rev-parse HEAD)
  echo "fork $remote/$BRANCH tip: $(short "$tip")"
  if [ "$tip" = "$disk" ]; then
    echo "on disk:                  $(short "$disk") (current)"
  else
    echo "on disk:                  $(short "$disk") (BEHIND: run deploy)"
  fi
  echo "running sessions:"
  local found=0 f pid commit state
  for f in "$CHANNELS_DIR"/*/running.json; do
    [ -f "$f" ] || continue
    pid=$(jq -r .pid "$f"); commit=$(jq -r .commit "$f")
    if ! kill -0 "$pid" 2>/dev/null; then continue; fi
    found=1
    if [ "$commit" = "$disk" ]; then state="current"; else state="RECONNECT (runs older code)"; fi
    printf '  %-12s pid %-6s %s %s\n' "$(basename "$(dirname "$f")")" "$pid" "$(short "$commit")" "$state"
  done
  # Sessions started before running.json existed have no record yet.
  local lock
  for lock in "$CHANNELS_DIR"/*/socket.lock; do
    [ -f "$lock" ] || continue
    local dir; dir=$(dirname "$lock")
    pid=$(tr -dc '0-9' < "$lock")
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || continue
    if [ ! -f "$dir/running.json" ] || [ "$(jq -r .pid "$dir/running.json")" != "$pid" ]; then
      found=1
      printf '  %-12s pid %-6s %s\n' "$(basename "$dir")" "$pid" "unknown (started before running.json; RECONNECT to record)"
    fi
  done
  [ "$found" = 1 ] || echo "  none"
}

cmd_deploy() {
  local remote before after
  remote=$(fork_remote)
  [ -n "$remote" ] || die "no remote for CraigVG/claude-code-slack-channel in $PLUGIN_DIR"
  if [ -n "$(git -C "$PLUGIN_DIR" status --porcelain --untracked-files=no)" ]; then
    die "tracked files in $PLUGIN_DIR have local changes; commit them to the fork or discard them first"
  fi
  git -C "$PLUGIN_DIR" fetch -q "$remote" "$BRANCH" || die "fetch from $remote failed"
  before=$(git -C "$PLUGIN_DIR" rev-parse HEAD)
  after=$(git -C "$PLUGIN_DIR" rev-parse "$remote/$BRANCH")
  if [ "$before" = "$after" ]; then
    echo "already at $(short "$after")"
  else
    git -C "$PLUGIN_DIR" checkout -q --detach "$after" || die "checkout failed"
    echo "checked out $(short "$after") (was $(short "$before"))"
    if ! git -C "$PLUGIN_DIR" diff --quiet "$before" "$after" -- package.json bun.lock; then
      echo "dependencies changed: bun install --frozen-lockfile"
      (cd "$PLUGIN_DIR" && bun install --frozen-lockfile --no-summary) || {
        git -C "$PLUGIN_DIR" checkout -q --detach "$before"
        die "bun install failed; rolled back to $(short "$before")"
      }
    fi
  fi
  if ! (cd "$PLUGIN_DIR" && ./node_modules/.bin/tsc --noEmit -p .); then
    git -C "$PLUGIN_DIR" checkout -q --detach "$before"
    die "typecheck failed; rolled back to $(short "$before")"
  fi
  echo "typecheck ok"
  cmd_status
}

cmd_reconnect() {
  local sock="${1:-}" target="${2:-}"
  [ -n "$sock" ] && [ -n "$target" ] || die "usage: reconnect <tmux-socket> <tmux-target>"
  local T=(tmux -L "$sock")
  "${T[@]}" has-session -t "$target" 2>/dev/null || die "no tmux session $target on socket $sock"
  local pane prompt
  pane=$("${T[@]}" capture-pane -p -t "$target")
  # A spinner line ("✻ Thinking…", "✽ Germinating… (…)") means a turn is running.
  if printf '%s\n' "$pane" | grep -Eq '^[✻✽✢✶✳·*] .*…'; then
    die "$target is mid-turn; try again when it is idle"
  fi
  # The prompt line must be empty or show only a dimmed placeholder.
  prompt=$("${T[@]}" capture-pane -e -p -t "$target" | grep '❯' | tail -1)
  if printf '%s' "$prompt" | sed -E 's/\x1b\[[0-9;]*m//g' | grep -Eq '❯ +[^ ]' \
     && ! printf '%s' "$prompt" | grep -q $'\x1b\\[2m'; then
    die "$target has text in its prompt; refusing to type over it"
  fi
  "${T[@]}" send-keys -t "$target" -l "/mcp"; sleep 1
  "${T[@]}" send-keys -t "$target" Enter; sleep 3
  local i sel
  for i in $(seq 1 40); do
    sel=$("${T[@]}" capture-pane -p -t "$target" | grep '❯' | tail -1)
    case "$sel" in *plugin:slack-channel*) break ;; esac
    "${T[@]}" send-keys -t "$target" Down; sleep 0.2
  done
  case "$sel" in *plugin:slack-channel*) ;; *) "${T[@]}" send-keys -t "$target" Escape; die "slack-channel not found in /mcp list";; esac
  "${T[@]}" send-keys -t "$target" Enter; sleep 2
  for _ in 1 2 3 4 5; do
    sel=$("${T[@]}" capture-pane -p -t "$target" | grep '❯' | tail -1)
    case "$sel" in *Reconnect*) break ;; esac
    "${T[@]}" send-keys -t "$target" Down; sleep 0.3
  done
  case "$sel" in
    *Reconnect*) "${T[@]}" send-keys -t "$target" Enter ;;
    *) "${T[@]}" send-keys -t "$target" Escape; sleep 0.5; "${T[@]}" send-keys -t "$target" Escape
       die "Reconnect option not found";;
  esac
  sleep 12
  if "${T[@]}" capture-pane -p -t "$target" | grep -q 'Reconnected to plugin:slack-channel'; then
    echo "$target: reconnected"
  else
    echo "$target: no confirmation seen; check the pane" >&2
  fi
}

case "${1:-status}" in
  status) cmd_status ;;
  deploy) cmd_deploy ;;
  reconnect) shift; cmd_reconnect "$@" ;;
  *) die "usage: $0 status | deploy | reconnect <tmux-socket> <tmux-target>" ;;
esac
