"""Runs a package's unit tests in groups of files with a time limit each, so that a test process that hangs costs one
group instead of the whole job. A group that hits its limit is stopped, its processes are sampled first, and its files
run once more one by one to name the file. A group that fails is not run again. Standard library only.

units.py <logs> <package>...
units.py <logs> <package>=<file>,<file>*5   only these files, 5 rounds, each file on its own
"""

from __future__ import annotations  # macOS's own Python is 3.9

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

GROUP = 20
GROUP_SECONDS = 240
FILE_SECONDS = 90
# Another limit for each test, in milliseconds: tells a test that is only slow here from one that fails.
TEST_TIMEOUT = os.environ.get('TEST_TIMEOUT')


def descendants(root: int) -> list[list[str]]:
    """[pid, ppid, cpu, elapsed, command] of everything below `root`: test-lock.ts gives the tests a group of their own."""
    listing = subprocess.run(['ps', '-axo', 'pid=,ppid=,pcpu=,etime=,command='], capture_output=True, text=True).stdout
    rows = [row for row in (line.split(None, 4) for line in listing.splitlines()) if len(row) == 5]
    found, parents = [], {str(root)}
    while parents:
        children = [row for row in rows if row[1] in parents]
        found += children
        parents = {row[0] for row in children}
    return found


def stack(pid: str) -> str:
    if sys.platform == 'darwin':
        return subprocess.run(['sample', pid, '2'], capture_output=True, text=True).stdout[:20000]
    # Linux: the state, wait channel and system call of each thread. The kernel may keep some of them to itself.
    lines = []
    for task in sorted(Path('/proc', pid, 'task').iterdir()):
        for name in ('comm', 'stat', 'wchan', 'syscall'):
            try:
                lines.append(f'{task.name} {name}: {(task / name).read_text().strip()[:200]}')
            except OSError as error:
                lines.append(f'{task.name} {name}: {error.strerror}')
    return '\n'.join(lines)


def stop(child: subprocess.Popen, log: Path) -> None:
    """Writes down what its processes were doing, with the stack of the busiest one, and ends them."""
    below = sorted(descendants(child.pid), key=lambda row: -float(row[2]))
    text = '\n'.join(' '.join(row)[:200] for row in below)
    if below:
        text += '\n' + stack(below[0][0])
    log.with_suffix('.hang.txt').write_text(text)
    for pid in [child.pid, *(int(row[0]) for row in below)]:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    child.wait()


def run(package: str, files: list[str], limit: int, log: Path) -> tuple[int | None, float]:
    """The exit code, None when the limit was hit, and the seconds."""
    options = ['--timeout', TEST_TIMEOUT] if TEST_TIMEOUT else []
    started = time.monotonic()
    with log.open('w') as output:
        child = subprocess.Popen(
            ['pnpm', '--dir', package, 'test', *files, *options], stdout=output, stderr=subprocess.STDOUT
        )
        try:
            code: int | None = child.wait(limit)
        except subprocess.TimeoutExpired:
            stop(child, log)
            code = None
    return code, time.monotonic() - started


def repeat(package: str, files: list[str], rounds: int, logs: Path) -> dict:
    folder = logs / package.replace('/', '-')
    folder.mkdir(parents=True)
    failed = {file: 0 for file in files}
    for number in range(1, rounds + 1):
        for file in files:
            code, took = run(package, [file], FILE_SECONDS, folder / f'{number}-{Path(file).name}.log')
            print(f'{number} {file}: {"hit the limit" if code is None else f"exit {code}"}, {took:.0f}s', flush=True)
            failed[file] += code != 0
    result = {'suite': f'pkg:{package}', 'rounds': rounds, 'failed': failed, 'hung': []}
    (folder / 'result.json').write_text(json.dumps(result))
    print(json.dumps(result), flush=True)
    return result


def suite(name: str, logs: Path) -> dict:
    package, _, chosen = name.partition('=')
    if not chosen:
        return test_package(package, logs)
    files, _, rounds = chosen.partition('*')
    return repeat(package, files.split(','), int(rounds or 1), logs)


def test_package(package: str, logs: Path) -> dict:
    folder = logs / package.replace('/', '-')
    folder.mkdir(parents=True)
    files = sorted(str(p.relative_to(package)) for p in Path(package, 'test').rglob('*.test.ts'))
    failed, hung, seconds = [], [], 0.0
    for start in range(0, len(files), GROUP):
        group = files[start : start + GROUP]
        name = f'{start // GROUP:02}'
        code, took = run(package, group, GROUP_SECONDS, folder / f'{name}.log')
        seconds += took
        print(f'{package} {name}: {"hit the limit" if code is None else f"exit {code}"}, {took:.0f}s', flush=True)
        if code:
            failed.append(name)
        if code is not None:
            continue
        for file in group:
            log = folder / f'{name}-{Path(file).name}.log'
            code, took = run(package, [file], FILE_SECONDS, log)
            seconds += took
            print(f'  {file}: {"hit the limit" if code is None else f"exit {code}"}, {took:.0f}s', flush=True)
            if code is None:
                hung.append(file)
            elif code:
                failed.append(file)
    result = {'suite': f'pkg:{package}', 'files': len(files), 'failed': failed, 'hung': hung, 'seconds': round(seconds)}
    (folder / 'result.json').write_text(json.dumps(result))
    print(json.dumps(result), flush=True)
    return result


if __name__ == '__main__':
    results = [suite(name, Path(sys.argv[1])) for name in sys.argv[2:]]
    failures = [r['failed'].values() if isinstance(r['failed'], dict) else r['failed'] for r in results]
    sys.exit(any(any(f) for f in failures) or any(r['hung'] for r in results))
