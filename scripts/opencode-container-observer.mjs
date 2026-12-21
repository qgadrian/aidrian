import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Runs as the ordinary Colima user. No signal or write operations in the VM.
const observer = `
import errno, os, select, signal, sys, time
signal.alarm(15)
if os.geteuid() == 0:
    sys.exit("refusing root observer")
cid, *pids = sys.argv[1:]
group = "/docker/" + cid
pending = {}
poll = select.poll()
for pid in pids:
    fd = os.pidfd_open(int(pid))
    with open("/proc/" + pid + "/cgroup") as membership:
        if membership.read().splitlines() != ["0::" + group]:
            sys.exit("unexpected cgroup")
    pending[fd] = pid
    poll.register(fd, select.POLLIN)

events = os.open("/sys/fs/cgroup" + group + "/cgroup.events", os.O_RDONLY)
def populated():
    fields = dict(line.split() for line in os.pread(events, 4096, 0).splitlines())
    return fields.get(b"populated")

poll.register(events, select.POLLPRI)
if populated() != b"1" or poll.poll(0):
    sys.exit("expected two live processes and populated group")
key = " ".join([cid] + pids)
print("ready", key, flush=True)
result = None
deadline = time.monotonic() + 10
while (pending or result is None) and time.monotonic() < deadline:
    for fd, flags in poll.poll(100):
        if fd == events:
            continue
        if not flags & select.POLLIN:
            sys.exit("invalid pidfd event")
        poll.unregister(fd)
        del pending[fd]
    if result is None:
        try:
            value = populated()
        except OSError as error:
            if error.errno not in (errno.ENOENT, errno.ENODEV, errno.ENXIO):
                raise
            value = None
        if value != b"1":
            result = "zero" if value == b"0" else "unverified"
            poll.unregister(events)
if pending or result is None:
    sys.exit("observer deadline")
print("terminated", key, result, flush=True)
`;

export async function observeColima(id, rows, stop, start = spawn) {
  const pids = rows.map(([pid]) => pid);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.ok(pids.length === 2 && new Set(pids).size === 2 && pids.every(p => /^[1-9]\d*$/.test(p)));
  const key = [id, ...pids].join(' ');
  const child = start('colima', ['ssh', '--', 'python3', '-u', '-c', observer, id, ...pids], {
    stdio: ['ignore', 'pipe', 'inherit'], timeout: 20000, killSignal: 'SIGKILL',
  });
  let failure;
  child.on('error', error => { failure = error; });
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  // An SSH helper can inherit the pipe even after the local client times out.
  const deadline = setTimeout(() => {
    failure ??= new Error('Colima observer deadline exceeded');
    lines.close();
    child.stdout.destroy();
  }, 21000);
  try {
    const stream = lines[Symbol.asyncIterator]();
    assert.equal((await stream.next()).value, `ready ${key}`, 'missing VM readiness');
    stop();
    const receipt = (await stream.next()).value;
    assert.ok([`terminated ${key} zero`, `terminated ${key} unverified`].includes(receipt),
      'missing both pidfd exits');
    assert.ok((await stream.next()).done);
    assert.equal(await closed, 0);
    return { pidfdExits: pids, cgroupEmpty: receipt.endsWith(' zero') ? 'observed' : 'unverified' };
  } finally {
    lines.close();
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    child.stdout.destroy();
    await closed;
    clearTimeout(deadline);
    if (failure) throw failure;
  }
}
