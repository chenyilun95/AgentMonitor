---
name: forward-port-to-maiwuzhao
description: "Expose a local TCP port on the maiwuzhao jump host's public IP (30.220.92.175) via an SSH reverse tunnel plus a userland relay. Use when you need to share a locally-running service (web gallery, dev server, http.server, viser app) with others over the network without root/sudo on the jump host. Handles the GatewayPorts=no limitation automatically."
---

# Forward a Local Port to maiwuzhao's Public IP

Makes a service running on `localhost:<port>` reachable at
`http://30.220.92.175:<public_port>/`.

## Why two hops

maiwuzhao's sshd has `GatewayPorts` disabled, so a plain `ssh -R 0.0.0.0:...`
silently downgrades to binding the remote **loopback** only — not reachable from
other machines. This skill works around that without needing root:

```
external client
   -> maiwuzhao 0.0.0.0:PUBLIC_PORT   (pubfwd.py userland relay)
   -> maiwuzhao 127.0.0.1:LOCAL_PORT  (ssh -R reverse tunnel)
   -> this machine 127.0.0.1:LOCAL_PORT  (your service)
```

## Prerequisites

- SSH host alias `maiwuzhao` configured in `~/.ssh/config` (jump host
  `30.220.92.175`, key auth). Verify with `ssh maiwuzhao echo ok`.
- Your service already listening locally, e.g.
  `python3 -m http.server 18090 --bind 0.0.0.0 --directory <dir>`.

## Usage

```bash
SKILL=~/.claude/skills/forward-port-to-maiwuzhao/scripts/forward_to_maiwuzhao.sh

# Bring a forward up. public_port defaults to local_port + 20000.
bash "$SKILL" up 18090            # -> http://30.220.92.175:38090/
bash "$SKILL" up 8080 39000       # explicit public port -> :39000

# Inspect active tunnels + remote relays.
bash "$SKILL" status

# Tear a forward down (same args you brought it up with).
bash "$SKILL" down 18090
```

The `up` command is idempotent: it kills any stale tunnel/relay for the same
ports before re-establishing, then verifies end-to-end by curling the public IP
and printing the HTTP status.

## Parameters & overrides

- `local_port` (required): the port your service listens on locally.
- `public_port` (optional): port opened on `0.0.0.0` at maiwuzhao.
  Defaults to `local_port + 20000`. Must differ from `local_port` (a
  `0.0.0.0` bind and a `127.0.0.1` bind on the same number collide).
- Env overrides: `MAIWUZHAO_HOST` (ssh alias, default `maiwuzhao`),
  `MAIWUZHAO_PUBLIC_IP` (default `30.220.92.175`).

## Caveats

- **Session-scoped, not durable.** The local `ssh -R` process and the remote
  `pubfwd.py` are plain background processes. They die on machine
  reboot/sleep, ssh drop, or logout. For a permanent forward, wrap in
  systemd/autossh — this skill is for ad-hoc sharing.
- **No auth.** The public port is open to anyone who can reach
  `30.220.92.175`. Don't expose sensitive services; run `down` when finished.
- The remote relay logs to `/tmp/pubfwd_<public_port>.log` on maiwuzhao.

## Files

- `scripts/forward_to_maiwuzhao.sh` — local orchestrator (`up`/`down`/`status`).
- `scripts/pubfwd.py` — threaded TCP relay, copied to `maiwuzhao:/tmp/` and run
  there; re-exposes the reverse-tunnel loopback port on `0.0.0.0`.
