"""Two things accept.sh cannot say in bash. Standard library only.

tool.py healthy <vibench> <version>  waits until both services run <version> and this Mac's device is online
tool.py uninstall <vibench>          `vibench uninstall --full` takes its answers only from a real terminal: gives it
                                     one, answers y to each question and `uninstall` to the last
"""

from __future__ import annotations  # macOS's own Python is 3.9

import json
import os
import pty
import re
import subprocess
import sys
import time


def problems(status: dict, version: str) -> list[str]:
    server = status.get('server') or {}
    devices = server.get('devices') or []
    found = [
        f'{name} is {service.get("state")}'
        for name, service in (status.get('services') or {}).items()
        if service.get('state') != 'running'
    ]
    if status.get('version') != version:
        found.append(f'installed version is {status.get("version")}')
    if server.get('version') != version:
        found.append(f'the Server says {server.get("version") or server.get("error")}')
    if not any(d.get('online') and d.get('version') == version for d in devices):
        found.append(f'no device online on {version}: {[(d.get("online"), d.get("version")) for d in devices]}')
    return found


def healthy(vibench: str, version: str) -> int:
    deadline = time.monotonic() + 60
    while True:
        run = subprocess.run([vibench, 'status', '--json'], capture_output=True, text=True)
        try:
            status = json.loads(run.stdout)
            found = problems(status, version)
        except json.JSONDecodeError:
            status, found = {}, [f'status --json: exit {run.returncode} {run.stderr.strip()}']
        if not found:
            print(
                f'healthy: {version}, both services running, device online, {status["server"]["migrations"]} migrations'
            )
            return 0
        if time.monotonic() > deadline:
            print(run.stdout)
            print('not healthy: ' + '; '.join(found))
            return 1
        time.sleep(1)


def answer(tail: bytes) -> bytes | None:
    """What to type when the output ends in `tail`: only at a question, never at the same words in the preview."""
    if tail.endswith('输入 uninstall 确认彻底卸载，其他输入取消：'.encode()):
        return b'uninstall\n'
    if re.search(rb'\[(y/N|Y/n)\] $', tail):
        return b'y\n'
    return None


def uninstall(vibench: str) -> int:
    pid, terminal = pty.fork()
    if pid == 0:
        os.execv(vibench, [vibench, 'uninstall', '--full'])
    tail = b''
    while True:
        try:
            data = os.read(terminal, 4096)
        except OSError:  # the other side is closed
            data = b''
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        tail = (tail + data)[-400:]
        reply = answer(tail)
        if reply:
            os.write(terminal, reply)
            tail = b''
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])


if __name__ == '__main__':
    command, *args = sys.argv[1:]
    sys.exit({'healthy': healthy, 'uninstall': uninstall}[command](*args))
