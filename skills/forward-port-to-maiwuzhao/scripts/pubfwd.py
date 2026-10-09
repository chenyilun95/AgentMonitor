#!/usr/bin/env python3
"""Minimal threaded TCP relay meant to run ON the maiwuzhao jump host.

Binds 0.0.0.0:LISTEN and forwards each connection to 127.0.0.1:TARGET, where
TARGET is the loopback endpoint of an SSH reverse tunnel. This exists because
maiwuzhao's sshd has GatewayPorts disabled, so `ssh -R` can only bind the
remote loopback; this relay re-exposes that loopback port on 0.0.0.0.

Usage: pubfwd.py <listen_port> <target_port>
"""
import socket
import sys
import threading

LISTEN_PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 38090
TARGET_PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 18090


def pipe(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def handle(client):
    try:
        upstream = socket.create_connection(("127.0.0.1", TARGET_PORT))
    except OSError:
        client.close()
        return
    threading.Thread(target=pipe, args=(client, upstream), daemon=True).start()
    threading.Thread(target=pipe, args=(upstream, client), daemon=True).start()


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", LISTEN_PORT))
    srv.listen(128)
    print(f"relay 0.0.0.0:{LISTEN_PORT} -> 127.0.0.1:{TARGET_PORT}", flush=True)
    while True:
        client, _ = srv.accept()
        handle(client)


if __name__ == "__main__":
    main()
