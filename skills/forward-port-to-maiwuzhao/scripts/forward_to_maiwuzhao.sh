#!/usr/bin/env bash
# Expose a local TCP port on the maiwuzhao jump host's public IP.
#
# Two hops, because maiwuzhao sshd has GatewayPorts=no:
#   external -> maiwuzhao 0.0.0.0:PUBLIC   (pubfwd.py relay)
#            -> maiwuzhao 127.0.0.1:LOCAL  (ssh -R reverse tunnel)
#            -> this machine 127.0.0.1:LOCAL
#
# Usage:
#   forward_to_maiwuzhao.sh up   <local_port> [public_port]
#   forward_to_maiwuzhao.sh down <local_port> [public_port]
#   forward_to_maiwuzhao.sh status
#
# Defaults: public_port = local_port + 20000
set -euo pipefail

HOST="${MAIWUZHAO_HOST:-maiwuzhao}"
PUBLIC_IP="${MAIWUZHAO_PUBLIC_IP:-30.220.92.175}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_RELAY="/tmp/pubfwd.py"

die() { echo "error: $*" >&2; exit 1; }

cmd_up() {
  local local_port="${1:?local_port required}"
  local public_port="${2:-$((local_port + 20000))}"
  [ "$public_port" != "$local_port" ] || die "public_port must differ from local_port"

  # 1. Reverse tunnel: maiwuzhao 127.0.0.1:local_port -> here :local_port.
  #    Kill any stale tunnel for this port first (idempotent).
  pkill -f "ssh.*-R.*:${local_port}:localhost:${local_port}.*${HOST}" 2>/dev/null || true
  ssh -f -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -R "127.0.0.1:${local_port}:localhost:${local_port}" "$HOST"
  echo "[1/2] reverse tunnel up: ${HOST}:127.0.0.1:${local_port} -> localhost:${local_port}"

  # 2. Public relay on maiwuzhao: 0.0.0.0:public_port -> 127.0.0.1:local_port.
  #    Run it as the remote command of a backgrounded `ssh -f`, NOT as a detached
  #    setsid/nohup/disown process: maiwuzhao's logind kills orphaned user
  #    processes on logout (KillUserProcesses=yes), so the relay must stay
  #    attached to a live ssh session to survive — same model as the reverse
  #    tunnel above. `ssh -f` forks locally after auth and returns 0.
  #    (pkill pattern uses [p]ubfwd so it can't match its own remote shell,
  #    which would otherwise sever the ssh session and return 255.)
  scp -q "${SCRIPT_DIR}/pubfwd.py" "${HOST}:${REMOTE_RELAY}"
  ssh "$HOST" "pkill -f '[p]ubfwd.py ${public_port} ' 2>/dev/null || true"
  ssh -f -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 "$HOST" \
    "exec python3 ${REMOTE_RELAY} ${public_port} ${local_port} > /tmp/pubfwd_${public_port}.log 2>&1"
  sleep 1
  ssh "$HOST" "ss -ltn | grep -q ':${public_port} '" \
    || { ssh "$HOST" "cat /tmp/pubfwd_${public_port}.log"; die "remote relay failed to bind :${public_port}"; }
  echo "[2/2] public relay up: ${HOST}:0.0.0.0:${public_port} -> 127.0.0.1:${local_port}"

  # 3. Verify end-to-end via the public IP.
  local code
  code="$(ssh "$HOST" "curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://${PUBLIC_IP}:${public_port}/ || true")"
  echo
  echo "PUBLIC URL: http://${PUBLIC_IP}:${public_port}/"
  echo "verify (HTTP status via public IP): ${code:-no-response}"
  echo "note: session-scoped; tunnel dies if this machine sleeps or ssh drops."
}

cmd_down() {
  local local_port="${1:?local_port required}"
  local public_port="${2:-$((local_port + 20000))}"
  pkill -f "ssh.*-R.*:${local_port}:localhost:${local_port}.*${HOST}" 2>/dev/null \
    && echo "reverse tunnel for :${local_port} stopped" || echo "no local tunnel for :${local_port}"
  pkill -f "ssh.*pubfwd.py ${public_port} " 2>/dev/null \
    && echo "local relay ssh for :${public_port} stopped" || echo "no local relay ssh for :${public_port}"
  ssh "$HOST" "pkill -f '[p]ubfwd.py ${public_port} ' 2>/dev/null \
    && echo 'remote relay :${public_port} stopped' || echo 'no remote relay :${public_port}'"
}

cmd_status() {
  echo "=== local reverse tunnels (ssh -R ... ${HOST}) ==="
  pgrep -af "ssh.*-R.*${HOST}" || echo "  none"
  echo "=== remote relays on ${HOST} ==="
  ssh "$HOST" "pgrep -af '[p]ubfwd.py' || echo '  none'; echo '--- listening public ports ---'; ss -ltn | grep -E '0.0.0.0:[0-9]' || true"
}

case "${1:-}" in
  up)     shift; cmd_up "$@" ;;
  down)   shift; cmd_down "$@" ;;
  status) cmd_status ;;
  *) echo "usage: $0 {up|down <local_port> [public_port] | status}" >&2; exit 2 ;;
esac
