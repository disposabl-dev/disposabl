#!/usr/bin/env python3
"""Build a range manifest and materialize one immutable image from an HTTP object."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

CHUNK = 32 * 1024 * 1024


def chunk_hash(data):
    return hashlib.sha256(data).hexdigest()


def write_manifest(image, destination):
    with image.open("rb") as source:
        hashes = [chunk_hash(data) for data in iter(lambda: source.read(CHUNK), b"")]
    if not hashes:
        raise ValueError("empty device image")
    info = {"size": image.stat().st_size, "chunk_size": CHUNK, "sha256": hashes}
    destination.write_text(json.dumps(info, separators=(",", ":")) + "\n", encoding="utf-8")


def read_manifest(manifest):
    data = json.loads(manifest.read_text(encoding="utf-8"))
    size = data["size"]
    hashes = data["sha256"]
    if (
        type(size) is not int or not 0 < size <= 24 * 1024**3 or data["chunk_size"] != CHUNK
        or len(hashes) != (size + CHUNK - 1) // CHUNK
        or any(not re.fullmatch(r"[0-9a-f]{64}", digest) for digest in hashes)
    ):
        raise ValueError("invalid device image manifest")
    return size, hashes


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def download(manifest, url_file, destination, connections):
    size, hashes = read_manifest(manifest)
    address = url_file.read_text(encoding="utf-8").strip()
    url = urlsplit(address)
    if url.scheme != "https" or not (url.hostname or "").endswith(".r2.cloudflarestorage.com"):
        raise ValueError("device image URL must use the private R2 S3 endpoint")
    if destination.exists():
        raise FileExistsError(destination)
    pending = destination.with_name(destination.name + ".partial")
    descriptor = os.open(pending, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)

    def copy(number):
        start = number * CHUNK
        length = min(CHUNK, size - start)
        stop = start + length - 1
        expected_range = f"bytes {start}-{stop}/{size}"
        headers = {"Range": f"bytes={start}-{stop}", "Accept-Encoding": "identity"}
        request = Request(address, headers=headers)
        for attempt in range(3):
            try:
                with build_opener(RejectRedirects()).open(request, timeout=12) as response:
                    if response.status != 206 or response.headers.get("Content-Range") != expected_range:
                        raise ValueError(f"server returned the wrong range for chunk {number}")
                    data = response.read(length + 1)
                if len(data) != length or chunk_hash(data) != hashes[number]:
                    raise ValueError(f"integrity check failed for chunk {number}")
                remaining = memoryview(data)
                offset = start
                while remaining:
                    written = os.pwrite(descriptor, remaining, offset)
                    if written <= 0:
                        raise OSError(f"short write for chunk {number}")
                    offset += written
                    remaining = remaining[written:]
                return
            except HTTPError as error:
                if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                    raise RuntimeError(f"range {number} returned HTTP {error.code}") from None
            except (OSError, http.client.IncompleteRead):
                if attempt == 2:
                    raise RuntimeError(f"range {number} did not complete") from None
            time.sleep(0.25 * (attempt + 1))

    started = time.monotonic()
    try:
        os.ftruncate(descriptor, size)
        with ThreadPoolExecutor(max_workers=connections) as pool:
            list(pool.map(copy, range(len(hashes))))
        os.link(pending, destination)
    finally:
        os.close(descriptor)
        pending.unlink()
    print(f"IMAGE_READY {size} {time.monotonic() - started:.3f}s", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    command = parser.add_subparsers(dest="operation", required=True)
    manifest_args = command.add_parser("manifest")
    manifest_args.add_argument("image", type=Path)
    manifest_args.add_argument("manifest", type=Path)
    fetch = command.add_parser("fetch")
    fetch.add_argument("manifest", type=Path)
    fetch.add_argument("url_file", type=Path)
    fetch.add_argument("destination", type=Path)
    fetch.add_argument("--connections", type=int, choices=range(1, 33), default=8)
    args = parser.parse_args()
    if args.operation == "manifest":
        write_manifest(args.image, args.manifest)
    else:
        download(args.manifest, args.url_file, args.destination, args.connections)
