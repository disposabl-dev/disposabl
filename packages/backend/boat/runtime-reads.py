"""Measure the unique pages requested from the boot runtime's NBD export."""

import json
import re
import sys
from pathlib import Path

PAGE = 4096
READ = re.compile(r"\bRead id=\d+ offset=(0x[0-9a-f]+) count=(0x[0-9a-f]+)")

reads = []
with Path(sys.argv[1]).open() as trace:
    for line in trace:
        if match := READ.search(line):
            start, count = (int(value, 16) for value in match.groups())
            end = start + count
            reads.append((start // PAGE * PAGE, (end + PAGE - 1) // PAGE * PAGE))
if not reads:
    raise SystemExit("No NBD boot reads were recorded")

ranges = []
for start, end in sorted(reads):
    if ranges and start <= ranges[-1][1]:
        ranges[-1][1] = max(ranges[-1][1], end)
    else:
        ranges.append([start, end])

print(json.dumps({
    "requests": len(reads),
    "ranges": len(ranges),
    "requestedBytes": sum(end - start for start, end in reads),
    "uniqueBytes": sum(end - start for start, end in ranges),
}))
