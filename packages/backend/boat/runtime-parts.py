"""Serve the immutable iOS SquashFS parts over a local, read-only NBD socket."""

import os
from pathlib import Path

import nbdkit

API_VERSION = 2
PART_SIZE = 32 * 1024 * 1024
parts = []
image_size = 0


def config(key, value):
    global parts, image_size
    if key != "dir":
        raise RuntimeError("expected a runtime parts directory")
    parts = sorted(Path(value).glob("part-[0-9][0-9][0-9][0-9]"))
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


def pread(handle, buffer, offset, flags):
    filled = 0
    while filled < len(buffer):
        index, part_offset = divmod(offset + filled, PART_SIZE)
        count = min(len(buffer) - filled, PART_SIZE - part_offset)
        descriptor = os.open(parts[index], os.O_RDONLY)
        try:
            data = os.pread(descriptor, count, part_offset)
        finally:
            os.close(descriptor)
        if len(data) != count:
            raise RuntimeError(f"short read from iOS runtime part {index}")
        buffer[filled:filled + count] = data
        filled += count
