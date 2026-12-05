"""QEMU's local control sockets for the nested Duo benchmark."""

import base64
import fcntl
import json
import secrets
import shlex
import socket
import sys
import time
from pathlib import Path


class Control:
    def __init__(self, path: Path, monitor: bool, timeout=5):
        deadline = time.monotonic() + 120
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(timeout)
        while True:
            try:
                self.socket.connect(str(path))
                break
            except (FileNotFoundError, ConnectionRefusedError):
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.15)
        self.stream = self.socket.makefile("rwb")
        if monitor:
            json.loads(self.stream.readline())
            self.call("qmp_capabilities")
        else:
            self.synchronize_guest()

    def synchronize_guest(self):
        # QEMU can retain a partial command/response across reconnects.
        nonce = secrets.randbits(53)
        request = {"execute": "guest-sync-delimited", "arguments": {"id": nonce}}
        self.stream.write(b"\xff" + json.dumps(request).encode() + b"\n")
        self.stream.flush()
        while line := self.stream.readline():
            if b"\xff" not in line:
                continue
            response = json.loads(line.rsplit(b"\xff", 1)[1])
            if response.get("return") == nonce:
                return
        raise RuntimeError("QEMU guest agent disconnected while synchronizing")

    def call(self, command, **arguments):
        self.stream.write((json.dumps({"execute": command, "arguments": arguments}) + "\n").encode())
        self.stream.flush()
        while True:
            line = self.stream.readline()
            if not line:
                raise RuntimeError(f"The monitor closed before replying to {command}")
            reply = json.loads(line)
            if "event" in reply:
                continue
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return reply["return"]

    def guest_exec(self, argv, timeout=120):
        result = self.call("guest-exec", path=argv[0], arg=argv[1:], **{"capture-output": True})
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            state = self.call("guest-exec-status", pid=result["pid"])
            if state["exited"]:
                for key, stream in (("out-data", sys.stdout.buffer), ("err-data", sys.stderr.buffer)):
                    if key in state:
                        stream.write(base64.b64decode(state[key]))
                        stream.flush()
                return state.get("exitcode", 1)
            time.sleep(0.15)
        raise RuntimeError(f"The guest command did not complete in {timeout}s")


def transfer(agent, mode, src, dst):
    if mode == "upload":
        handle = agent.call("guest-file-open", path=dst, mode="wb")
        try:
            with open(src, "rb") as source:
                while block := source.read(256 * 1024):
                    report = agent.call("guest-file-write", handle=handle, **{"buf-b64": base64.b64encode(block).decode()})
                    if report["count"] != len(block):
                        raise OSError("Short write to the nested guest")
        finally:
            agent.call("guest-file-close", handle=handle)
    else:
        handle = agent.call("guest-file-open", path=src, mode="rb")
        try:
            with open(dst, "wb") as dest:
                while True:
                    report = agent.call("guest-file-read", handle=handle, count=256 * 1024)
                    dest.write(base64.b64decode(report.get("buf-b64", "")))
                    if report["eof"]:
                        break
        finally:
            agent.call("guest-file-close", handle=handle)


def progress(monitor, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        info = monitor.call("query-migrate")
        if info.get("status") == "completed":
            print(json.dumps(info))
            return
        if info.get("status") in ("failed", "cancelled"):
            raise RuntimeError(info)
        time.sleep(0.25)
    raise TimeoutError("QEMU did not finish moving the nested state")


def main():
    path, mode, *arguments = sys.argv[1:]
    if mode in ("exec", "start", "status", "ping", "upload", "download"):
        with open(path + ".lock", "a") as connection_lock:
            fcntl.flock(connection_lock, fcntl.LOCK_EX)
            agent = Control(Path(path), monitor=False)
            if mode == "exec":
                return agent.guest_exec(arguments)
            if mode == "start":
                print(agent.call("guest-exec", path=arguments[0], arg=arguments[1:], **{"capture-output": True})["pid"])
            elif mode == "status":
                print(json.dumps(agent.call("guest-exec-status", pid=int(arguments[0]))))
            elif mode == "ping":
                agent.call("guest-ping")
            else:
                transfer(agent, mode, *arguments)
            return 0
    # Incoming migration can delay replies while the disk and RAM open.
    monitor = Control(Path(path), monitor=True, timeout=120)
    if mode == "export":
        monitor.call("stop")
        monitor.call("migrate", uri="exec:zstd -q -1 -T4 -o " + shlex.quote(arguments[0]))
        progress(monitor, 180)
    elif mode == "export-mapped":
        monitor.call("migrate-set-capabilities", capabilities=[{"capability": "x-ignore-shared", "state": True}])
        monitor.call("stop")
        monitor.call("migrate", uri="exec:cat > " + shlex.quote(arguments[0]))
        progress(monitor, 120)
    elif mode in ("resume", "resume-mapped"):
        if mode == "resume-mapped":
            monitor.call("migrate-set-capabilities", capabilities=[{"capability": "x-ignore-shared", "state": True}])
            monitor.call("migrate-incoming", uri="exec:cat " + shlex.quote(arguments[0]))
        progress(monitor, 120)
        if not monitor.call("query-status")["running"]:
            monitor.call("cont")
    else:
        raise ValueError(f"Unknown nested Duo control mode {mode!r}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
