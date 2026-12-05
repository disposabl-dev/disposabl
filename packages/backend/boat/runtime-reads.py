"""Measure and optionally pack the compressed runtime pages read during boot."""

import json
import os
import re
import sys
import tempfile
from pathlib import Path

PAGE = 4096
PART_SIZE = 32 * 1024 * 1024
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

if len(sys.argv) > 2:
    root = Path(sys.argv[2])
    parts = sorted((root / "runtime-parts").glob("part-[0-9][0-9][0-9][0-9]"))
    image_size = (len(parts) - 1) * PART_SIZE + parts[-1].stat().st_size
    if ranges[-1][1] > image_size:
        ranges[-1][1] = image_size
    header = json.dumps({
        "sha256": (root / "runtime-parts.sha256").read_text().strip(),
        "imageSize": image_size,
        "ranges": ranges,
    }, separators=(",", ":")).encode()
    output = root / "ios-runtime-boot.bin"
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as packed:
        try:
            packed.write(len(header).to_bytes(8, "little"))
            packed.write(header)
            for start, end in ranges:
                while start < end:
                    index, part_offset = divmod(start, PART_SIZE)
                    count = min(end - start, PART_SIZE - part_offset)
                    with parts[index].open("rb") as part:
                        part.seek(part_offset)
                        data = part.read(count)
                    if len(data) != count:
                        raise RuntimeError(f"Short read from runtime part {index}")
                    packed.write(data)
                    start += count
            packed.close()
            os.replace(packed.name, output)
        finally:
            Path(packed.name).unlink(missing_ok=True)
    print(f"Packed iPhone boot pages into {output.stat().st_size} bytes")
    (root / "runtime-parts.bytes").write_text(f"{image_size}\n")
