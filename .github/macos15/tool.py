"""Two things accept.sh cannot say in bash. Standard library only.

tool.py healthy <vibench> <version>  waits until both services run <version> and this Mac's device is online
tool.py terminal <command>           runs a command line in a new login shell with a real terminal, as someone types it, and
                                     answers what the installer, `vibench setup`, `upgrade` and `uninstall --full` ask.
                                     Ends with the command's exit code, 98 when it asks something else or says nothing
                                     for 5 minutes
"""

from __future__ import annotations  # macOS's own Python is 3.9

import json
import os
import pty
import re
import select
import signal
import subprocess
import sys
import time
import uuid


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


PASSWORD = str(uuid.uuid4())
# What someone skipping everything optional answers. A question counts only at the end of the output: the same words can
# be in a text above it.
ANSWERS = [
    (r'\[(y/N|Y/n)\] ', 'y'),
    ('输入 uninstall 确认彻底卸载，其他输入取消：', 'uninstall'),
    ('用户名（登录网页用）：', 'probe'),
    ('密码（至少 8 个字符，输入不显示）：', PASSWORD),
    ('再输一次（输入不显示）：', PASSWORD),
    (r'3\) 先跳过  \[1\]：', '3'),
    ('不用就直接回车：', ''),
]
SILENCE = 300


def answer(tail: bytes) -> bytes | None:
    text = tail.decode(errors='ignore')
    return next((reply.encode() + b'\r' for question, reply in ANSWERS if re.search(question + r'\Z', text)), None)


def read(terminal: int) -> bytes | None:
    """The next output, empty at the end, None after too long without any."""
    if not select.select([terminal], [], [], SILENCE)[0]:
        return None
    try:
        return os.read(terminal, 4096)
    except OSError:  # the other side is closed
        return b''


def terminal(command: str) -> int:
    print(f'$ {command}', flush=True)
    pid, screen = pty.fork()
    if pid == 0:
        os.execv('/bin/zsh', ['zsh', '-lc', command])
    tail = b''
    while data := read(screen):
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        tail = (tail + data)[-400:]
        reply = answer(tail)
        if reply:
            os.write(screen, reply)
            tail = b''
    if data is None:
        print(f'\nnothing for {SILENCE} seconds after: {tail.decode(errors="ignore")[-120:]!r}')
        os.killpg(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        return 98
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    print(f'(exit code {code})')
    return code


if __name__ == '__main__':
    command, *args = sys.argv[1:]
    sys.exit({'healthy': healthy, 'terminal': terminal}[command](*args))
