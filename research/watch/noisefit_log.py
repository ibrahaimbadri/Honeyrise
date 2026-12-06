"""Pull the health data NoiseFit just synced, straight from its logcat output (its IDO SDK logs decoded JSON).

usage: python noisefit_log.py [out_dir]     # run right after a NoiseFit sync, phone on USB debugging
"""
import json, os, re, subprocess, sys
from datetime import datetime

ADB = os.path.expandvars(r"%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe")
HEAD = re.compile(r"IDO_CMD : \[SYNC_DATA\] (\w+), jsonData=(.*)")


def blocks(lines):
    """Yield (name, dict) for each multi-line '[SYNC_DATA] xxx, jsonData={...}' block."""
    name, buf = None, []
    for line in lines + [""]:
        m = HEAD.search(line)
        if name and (m or "IDO_CMD : " not in line):
            try:
                yield name, json.loads("".join(buf))
            except ValueError:
                pass  # ponytail: truncated block (logcat ring overflow), skip it
            name = None
        if m:
            name, buf = m.group(1), [m.group(2)]
        elif name:
            buf.append(line.split("IDO_CMD : ", 1)[1])


def main(out_dir):
    log = subprocess.run([ADB, "logcat", "-d"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    found = list(blocks(log.splitlines()))
    path = os.path.join(out_dir, datetime.now().strftime("noisefit_%Y%m%d_%H%M.json"))
    with open(path, "w") as f:
        json.dump([{"kind": n, "data": d} for n, d in found], f, indent=1)
    for n, d in found:
        print(n, {k: v for k, v in d.items() if not isinstance(v, list)})
    print(len(found), "blocks ->", path)


if __name__ == "__main__":
    if sys.argv[1:] == ["--selftest"]:
        demo = ['x IDO_CMD : [SYNC_DATA] handleHealthSleepV3Data, jsonData={', 'x IDO_CMD : \t"item_count" : 0', 'x IDO_CMD : }', 'other']
        assert list(blocks(demo)) == [("handleHealthSleepV3Data", {"item_count": 0})]
        print("selftest ok")
    else:
        main(sys.argv[1] if len(sys.argv) > 1 else ".")
