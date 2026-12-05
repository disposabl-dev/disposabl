#!/usr/bin/env python3
"""Independent authenticated CMS frames with an indexed trailer in one R2 object."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

FRAME = 32 * 1024**2
MAX_IMAGE = 24 * 1024**3

def digest(data):
    return hashlib.sha256(data).hexdigest()

def windows(pool, items, fn, workers):
    for start in range(0, len(items), workers):
        yield from pool.map(fn, items[start:start + workers])

def seal(source, certificate, target, metadata, workers):
    size = source.stat().st_size
    if not 0 < size <= MAX_IMAGE:
        raise ValueError("Invalid SquashFS input length")
    chunks = range((size + FRAME - 1) // FRAME)
    started = time.monotonic()
    rows = []

    def encrypt(number):
        with source.open("rb") as image:
            image.seek(number * FRAME)
            plain = image.read(FRAME)
        result = subprocess.run(["openssl", "cms", "-encrypt", "-binary", "-stream",
            "-aes-256-gcm", "-outform", "DER", str(certificate)], input=plain,
            check=True, stdout=subprocess.PIPE)
        return result.stdout, len(plain), digest(plain)

    with target.open("xb") as sealed, ThreadPoolExecutor(workers) as pool:
        for ciphertext, plain_size, plain_hash in windows(pool, chunks, encrypt, workers):
            rows.append([sealed.tell(), len(ciphertext), digest(ciphertext), plain_size, plain_hash])
            sealed.write(ciphertext)
        trailer_offset = sealed.tell()
        trailer = json.dumps(rows, separators=(",", ":")).encode()
        sealed.write(trailer)
        total = sealed.tell()
    metadata.write_text(json.dumps({
        "bytes": total, "plainBytes": size, "indexOffset": trailer_offset,
        "indexLength": len(trailer), "indexSha256": digest(trailer),
    }, separators=(",", ":")) + "\n")
    print(f"SEALED_IMAGE_BYTES {total} SEC {time.monotonic() - started:.3f}", flush=True)

class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def materialize(source, metadata, certificate, identity, target, workers):
    size = metadata["bytes"]
    length = metadata["indexLength"]
    offset = metadata["indexOffset"]
    plain_size = metadata["plainBytes"]
    parsed = urlsplit(source)
    if (parsed.scheme != "https" or not re.fullmatch(r"[a-f0-9]{32}\.r2\.cloudflarestorage\.com", parsed.hostname or "")
        or not 0 < plain_size <= MAX_IMAGE or not 0 < length <= 256 * 1024
        or not plain_size <= offset or size != offset + length):
        raise ValueError("Invalid private R2 object metadata")
    started = time.monotonic()

    def fetch(begin, count, checksum):
        end = begin + count - 1
        request = Request(source, headers={"Range": f"bytes={begin}-{end}", "Accept-Encoding": "identity"})
        for attempt in range(3):
            try:
                with build_opener(NoRedirects()).open(request, timeout=15) as response:
                    if response.status != 206 or response.headers.get("Content-Range") != f"bytes {begin}-{end}/{size}":
                        raise ValueError("R2 returned an unexpected range")
                    content = response.read(count + 1)
                if len(content) != count or digest(content) != checksum:
                    raise ValueError("R2 range integrity check failed")
                return content
            except HTTPError as error:
                if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                    raise RuntimeError(f"R2 returned HTTP {error.code}") from None
            except (OSError, http.client.IncompleteRead):
                if attempt == 2:
                    raise RuntimeError("R2 range download timed out") from None
            time.sleep(0.3 * (attempt + 1))

    index = json.loads(fetch(offset, length, metadata["indexSha256"]))
    if len(index) != (plain_size + FRAME - 1) // FRAME:
        raise ValueError("Unexpected number of authenticated frames")
    next_offset = 0
    for n, (start, count, encrypted_hash, decoded, plain_hash) in enumerate(index):
        if (start != next_offset or not decoded < count <= FRAME + 64 * 1024
            or decoded != min(FRAME, plain_size - n * FRAME)
            or not re.fullmatch(r"[0-9a-f]{64}", encrypted_hash)
            or not re.fullmatch(r"[0-9a-f]{64}", plain_hash)):
            raise ValueError("Invalid authenticated frame layout")
        next_offset += count
    if next_offset != offset:
        raise ValueError("Authenticated frame layout has a gap")
    pending = target.with_name(target.name + ".partial")
    fd = os.open(pending, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)

    def decode(number):
        start, count, encrypted_hash, decoded, plain_hash = index[number]
        data = fetch(start, count, encrypted_hash)
        proc = subprocess.run(["openssl", "cms", "-decrypt", "-binary", "-inform", "DER",
            "-recip", str(certificate), "-inkey", str(identity)], input=data, check=True,
            stdout=subprocess.PIPE)
        if len(proc.stdout) != decoded or digest(proc.stdout) != plain_hash:
            raise ValueError("Device image plaintext integrity check failed")
        view = memoryview(proc.stdout)
        position = number * FRAME
        while view:
            written = os.pwrite(fd, view, position)
            if written <= 0:
                raise OSError("Could not write authenticated image range")
            position += written
            view = view[written:]

    try:
        os.ftruncate(fd, plain_size)
        with ThreadPoolExecutor(workers) as pool:
            for _ in pool.map(decode, range(len(index))):
                pass
        os.link(pending, target)
    finally:
        os.close(fd)
        pending.unlink()
    print(f"R2_IMAGE_READY {plain_size} SEC {time.monotonic() - started:.3f}", flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    encoder = commands.add_parser("seal")
    for name in ("input", "certificate", "output", "metadata"):
        encoder.add_argument(name, type=Path)
    decoder = commands.add_parser("fetch")
    for name in ("url", "metadata", "certificate", "identity", "output"):
        decoder.add_argument(name, type=Path)
    args = parser.parse_args()
    if args.action == "seal":
        seal(args.input, args.certificate, args.output, args.metadata, 6)
    else:
        materialize(args.url.read_text().strip(), json.loads(args.metadata.read_text()),
            args.certificate, args.identity, args.output, 8)
