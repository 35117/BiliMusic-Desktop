"""Transfer the private HarmonyOS SDK and protect it in GitHub's shared cache."""
import contextlib
import hashlib
import json
import os
import re
import secrets
import stat
import tarfile
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path, PurePosixPath

from publish_release import connect_release_ssh, require
from release_changelog import ROOT


REMOTE_DIRECTORY = PurePosixPath('/opt/bilimusic-ci-toolchains/ohos')
PIN_FILE = ROOT / 'platforms/ohos/cli-toolchain-pin.json'
TRANSFER_CHUNK = 1024 * 1024
SFTP_PART_BYTES = 32 * TRANSFER_CHUNK
SFTP_WORKERS = 16


def toolchain_pin():
    pin = json.loads(PIN_FILE.read_text())
    require(re.fullmatch(r'v\d+(?:\.\d+){3}', pin['sdkVersion'])
            and pin['filename'] == f"deveco-cli-macos-arm64-{pin['sdkVersion']}-arm64-sdk.tar.gz"
            and pin['apiVersion'] == pin['sdkVersion'][1:].split('.')[0]
            and re.fullmatch(r'[0-9a-f]{64}', pin['sha256'])
            and type(pin['bytes']) is int and pin['bytes'] > 0, 'Invalid HarmonyOS CLI toolchain pin')
    return pin


@contextlib.contextmanager
def atomic_file(destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        temporary = Path(directory) / 'download'
        temporary.touch(mode=0o600)
        yield temporary
        temporary.replace(destination)


def verify_archive(path, pin):
    require(path.stat().st_size == pin['bytes'], 'HarmonyOS toolchain archive size mismatch')
    with path.open('rb') as source:
        sha256 = hashlib.file_digest(source, 'sha256').hexdigest()
    require(sha256 == pin['sha256'], 'HarmonyOS toolchain archive SHA-256 mismatch')


def check_remote_archive(sftp, remote, size):
    for directory in (REMOTE_DIRECTORY.parent, REMOTE_DIRECTORY):
        info = sftp.lstat(str(directory))
        require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700,
                'Insecure HarmonyOS toolchain directory')
    info = sftp.lstat(str(remote))
    require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600
            and info.st_size == size, 'Invalid remote HarmonyOS toolchain archive')


def fetch_part(host, user, remote, temporary, start, end, size):
    from paramiko import SSHException

    # Stagger new connections to stay below the server's SSH handshake limit.
    time.sleep((start // SFTP_PART_BYTES % SFTP_WORKERS) * 0.25)
    offset = start
    for attempt in range(4):
        try:
            with connect_release_ssh(host, user) as ssh, ssh.open_sftp() as sftp:
                sftp.get_channel().settimeout(45)
                with sftp.open(str(remote), 'rb') as source, temporary.open('r+b') as target:
                    source.seek(offset)
                    target.seek(offset)
                    source.prefetch(file_size=end, max_concurrent_requests=64)
                    while offset < end:
                        chunk = source.read(min(TRANSFER_CHUNK, end - offset))
                        if not chunk:
                            raise EOFError()
                        target.write(chunk)
                        offset += len(chunk)
                    if end == size:
                        require(not source.read(1), 'Oversized HarmonyOS toolchain archive')
            return
        except (OSError, EOFError, SSHException, RuntimeError):
            if attempt == 3:
                raise RuntimeError('HarmonyOS toolchain SFTP transfer retries exhausted') from None
            time.sleep(2 ** attempt)


def fetch_toolchain(destination, host, user):
    pin = toolchain_pin()
    remote = REMOTE_DIRECTORY / pin['filename']
    size = pin['bytes']
    require(host and user, 'Configure release SSH host and user')
    with connect_release_ssh(host, user) as ssh, ssh.open_sftp() as sftp:
        sftp.get_channel().settimeout(45)
        check_remote_archive(sftp, remote, size)
    with atomic_file(destination) as temporary:
        with temporary.open('r+b') as target:
            target.truncate(size)
        with ThreadPoolExecutor(max_workers=SFTP_WORKERS) as pool:
            parts = [pool.submit(fetch_part, host, user, remote, temporary, start,
                                 min(start + SFTP_PART_BYTES, size), size)
                     for start in range(0, size, SFTP_PART_BYTES)]
            for completed, part in enumerate(as_completed(parts), 1):
                part.result()
                if len(parts) > 1:
                    print(f'HarmonyOS toolchain SFTP parts received: {completed}/{len(parts)}', flush=True)
        verify_archive(temporary, pin)


def cache_key(pin):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    key = os.getenv('RELEASE_SSH_PRIVATE_KEY')
    require(key, 'Configure release SSH key for the private HarmonyOS toolchain cache')
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=bytes.fromhex(pin['sha256']),
                info=b'BiliMusic HarmonyOS toolchain cache v1').derive(key.encode())


def crypt_archive(source, destination, pin, *, encrypt):
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    overhead = 12 + 16  # AES-GCM nonce and tag.
    with source.open('rb') as reader, atomic_file(destination) as temporary, temporary.open('wb') as writer:
        if encrypt:
            nonce = secrets.token_bytes(12)
            writer.write(nonce)
            cipher = Cipher(algorithms.AES(cache_key(pin)), modes.GCM(nonce)).encryptor()
        else:
            require(source.stat().st_size == pin['bytes'] + overhead, 'Invalid HarmonyOS toolchain cache length')
            nonce = reader.read(12)
            reader.seek(-16, os.SEEK_END)
            tag = reader.read(16)
            reader.seek(12)
            cipher = Cipher(algorithms.AES(cache_key(pin)), modes.GCM(nonce, tag)).decryptor()
        for offset in range(0, pin['bytes'], TRANSFER_CHUNK):
            writer.write(cipher.update(reader.read(min(TRANSFER_CHUNK, pin['bytes'] - offset))))
        writer.write(cipher.finalize())
        if encrypt:
            writer.write(cipher.tag)


def install_toolchain(cache, destination, host, user):
    from cryptography.exceptions import InvalidTag

    pin = toolchain_pin()
    require(not os.path.lexists(destination), 'HarmonyOS toolchain destination already exists')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        archive = Path(directory) / pin['filename']
        restored = False
        if cache.is_file():
            try:
                crypt_archive(cache, archive, pin, encrypt=False)
                verify_archive(archive, pin)
                restored = True
            except (InvalidTag, ValueError):
                print('HarmonyOS toolchain cache could not be verified. Fetching the pinned archive.', flush=True)
        if not restored:
            fetch_toolchain(archive, host, user)
            crypt_archive(archive, cache, pin, encrypt=True)
        contents = Path(directory) / 'deveco'
        contents.mkdir()
        with tarfile.open(archive, 'r:gz') as package:
            package.extractall(contents, filter='data')
        native = contents / 'sdk/default/openharmony/native'
        require((contents / 'tools/hvigor/bin/hvigorw').is_file() and (native / 'llvm/bin/clang').is_file(),
                'Incomplete HarmonyOS CLI toolchain')
        metadata = json.loads((native / 'oh-uni-package.json').read_text())
        require((metadata['apiVersion'], 'v' + metadata['version']) == (pin['apiVersion'], pin['sdkVersion']),
                'HarmonyOS CLI SDK identity mismatch')
        contents.rename(destination)
    print('HarmonyOS CLI toolchain verified and extracted', flush=True)
