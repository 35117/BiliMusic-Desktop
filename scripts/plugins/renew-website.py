"""Stage and activate public catalog metadata on the website release volume."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile


def index_digest(release):
    return hashlib.sha256((release / 'index-v4.json').read_bytes()).hexdigest()


def replace_current(root, target):
    with tempfile.TemporaryDirectory(prefix='.catalog-link-', dir=root) as directory:
        link = Path(directory) / 'current'
        link.symlink_to(target)
        os.replace(link, root / 'current')


def update(root, command, args):
    current = root / 'current'
    if command == 'stage':
        previous = os.readlink(current)
        release = current.resolve(strict=True)
        if release.parent != root or index_digest(release) != args['previousDigest']:
            raise ValueError('Website changed during renewal')
        files = args['files']
        if set(files) != {'index-v4.json', 'catalog-v4.json', 'trust-desktop.json'}:
            raise ValueError('Invalid public metadata set')
        stage = Path(tempfile.mkdtemp(prefix='v4-', dir=root))
        try:
            shutil.copytree(release, stage, symlinks=True, dirs_exist_ok=True)
            for name, value in files.items():
                dest = stage / name
                if not dest.is_file() or dest.is_symlink():
                    raise ValueError(f'Expected a regular release file: {name}')
                dest.write_bytes(base64.b64decode(value, validate=True))
            if index_digest(stage) != args['nextDigest']:
                raise ValueError('Staged website catalog differs from the verified candidate')
            return {'previous': previous, 'candidate': stage.name}
        except BaseException:
            shutil.rmtree(stage)
            raise

    candidate = args['candidate']
    if Path(candidate).name != candidate or not candidate.startswith('v4-'):
        raise ValueError('Invalid staged website directory')
    previous = args['previous']
    stage = root / candidate
    if command == 'activate':
        if os.readlink(current) != previous or index_digest(current) != args['previousDigest']:
            raise ValueError('Website changed during renewal')
        if index_digest(stage) != args['nextDigest']:
            raise ValueError('Staged website catalog changed during renewal')
        replace_current(root, candidate)
    elif command == 'rollback':
        if os.readlink(current) == candidate:
            replace_current(root, previous)
    elif command == 'discard':
        if os.readlink(current) != candidate and stage.is_dir():
            shutil.rmtree(stage)
    else:
        raise ValueError('Unknown website renewal command')


root = Path(sys.argv[1]).resolve(strict=True)
with (root / '.catalog-publisher.lock').open('a', encoding='utf-8') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    print(json.dumps(update(root, sys.argv[2], json.load(sys.stdin))))
