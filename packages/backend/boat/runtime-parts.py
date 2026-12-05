"""Serve the immutable iOS SquashFS parts over a local, read-only NBD socket."""

import json
import os
import threading
from bisect import bisect_right
from pathlib import Path

import nbdkit

API_VERSION = 2
PART_SIZE = 32 * 1024 * 1024
parts = []
image_size = 0
parts_dir = None
cache_path = None
runtime_sha = None
cache = None
cache_lock = threading.Lock()


def config(key, value):
    global parts_dir, image_size, cache_path, runtime_sha
    if key == "boot-cache":
        cache_path = value
        return
    if key == "runtime-sha":
        runtime_sha = value
        return
    if key == "image-size":
        image_size = int(value)
        if not 0 < image_size <= 10000 * PART_SIZE:
            raise RuntimeError("invalid iOS runtime image size")
        return
    if key != "dir":
        raise RuntimeError("expected a runtime parts directory")
    parts_dir = Path(value)


def config_complete():
    global parts, image_size
    if parts_dir is None:
        raise RuntimeError("expected a runtime parts directory")
    if image_size:
        # The builder verifies the parts. Avoid probing every lazy filesystem
        # entry before serving the first block request on a restored worker.
        count = (image_size + PART_SIZE - 1) // PART_SIZE
        parts = [parts_dir / f"part-{index:04}" for index in range(count)]
        return
    parts = sorted(parts_dir.glob("part-[0-9][0-9][0-9][0-9]"))
    sizes = [part.stat().st_size for part in parts]
    if (
        not sizes
        or any(part.name != f"part-{index:04}" for index, part in enumerate(parts))
        or any(size != PART_SIZE for size in sizes[:-1])
        or not 0 < sizes[-1] <= PART_SIZE
    ):
        raise RuntimeError("incomplete iOS runtime parts")
    image_size = sum(sizes)


def open(readonly):
    return True


def thread_model():
    return nbdkit.THREAD_MODEL_PARALLEL


def get_size(handle):
    return image_size


def boot_cache():
    global cache
    if cache is not None or not cache_path or not os.path.isfile(cache_path):
        return cache
    with cache_lock:
        if cache is not None:
            return cache
        fd = None
        try:
            fd = os.open(cache_path, os.O_RDONLY)
            size = int.from_bytes(os.pread(fd, 8, 0), "little")
            if not 0 < size <= 8 * 1024 * 1024:
                raise ValueError("invalid iPhone boot cache header")
            header = json.loads(os.pread(fd, size, 8))
            if header["sha256"] != runtime_sha or header["imageSize"] != image_size:
                raise ValueError("iPhone boot cache belongs to a different runtime")
            starts, locations, payload, previous_end = [], [], 8 + size, 0
            for start, end in header["ranges"]:
                if not previous_end <= start < end <= image_size:
                    raise ValueError("invalid iPhone boot cache range")
                starts.append(start)
                locations.append((end, payload))
                payload += end - start
                previous_end = end
            if payload != os.fstat(fd).st_size:
                raise ValueError("incomplete iPhone boot cache")
            cache = (fd, starts, locations)
            print(f"Loaded {len(starts)} iPhone boot ranges from local scratch", flush=True)
        except (OSError, ValueError, KeyError, TypeError):
            if fd is not None:
                os.close(fd)
            cache = False
    return cache


def pread(handle, buffer, offset, flags):
    local = boot_cache()
    filled = 0
    while filled < len(buffer):
        uncached = len(buffer) - filled
        if local:
            fd, starts, locations = local
            position = bisect_right(starts, offset + filled) - 1
            if position >= 0 and offset + filled < locations[position][0]:
                end, payload = locations[position]
                size = min(len(buffer) - filled, end - offset - filled)
                try:
                    data = os.pread(fd, size, payload + offset + filled - starts[position])
                except OSError:
                    data = b""
                if len(data) == size:
                    buffer[filled:filled + size] = data
                    filled += size
                    continue
            if position + 1 < len(starts):
                uncached = min(uncached, starts[position + 1] - offset - filled)
        index, part_offset = divmod(offset + filled, PART_SIZE)
        count = min(uncached, PART_SIZE - part_offset)
        descriptor = os.open(parts[index], os.O_RDONLY)
        try:
            data = os.pread(descriptor, count, part_offset)
        finally:
            os.close(descriptor)
        if len(data) != count:
            raise RuntimeError(f"short read from iOS runtime part {index}")
        buffer[filled:filled + count] = data
        filled += count
