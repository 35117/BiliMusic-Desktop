import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from publish_release import Publisher, download_method, release_downloads, release_url


class IncrementalReleaseTests(unittest.TestCase):
    def setUp(self):
        self.plan = {'version': '0.5.0', 'source': 'a' * 40, 'revision': 'build3-car', 'tag': 'v0.5.0',
                     'repos': {'github': 'test/project', 'gitee': 'test/project'}, 'changedPlatforms': ['android-large'],
                     'assets': [], 'manifest': {'platforms': []}, 'previous': {'platforms': []}}
        for key, file in [('android-large', 'BiliMusic_new.apk'), ('linux-x64-appimage', 'BiliMusic_current.AppImage')]:
            self.plan['manifest']['platforms'].append({
                'id': key, 'file': file, 'size': 100, 'sha256': 'a' * 64,
                'channels': [{'id': channel, 'url': release_url(self.plan, channel, file)} for channel in ('github', 'gitee')]})
        self.plan['updater'] = {'platforms': {'darwin-aarch64': {
            'url': release_url(self.plan, 'gitee', 'BiliMusic_active.app.tar.gz'), 'size': 234, 'sha256': 'b' * 64}}}
        self.plan['previousUpdater'] = self.plan['updater']

    def test_default_incremental_and_two_strict_overrides(self):
        entries = list(release_downloads(self.plan).values())
        self.assertEqual([download_method(p) for p in entries], [
            'github-digest-and-public-headers', 'full-download',
            'github-digest-and-public-headers', 'historical-public-head',
            'github-digest-and-public-headers', 'historical-public-head'])
        self.assertEqual([download_method(p, verify_all_unchanged=True) for p in entries],
                         ['github-digest-and-public-headers'] + ['full-download'] * 5)
        self.assertEqual([download_method(p, strict_github=True) for p in entries],
                         ['full-download'] * 3 + ['historical-public-head', 'full-download', 'historical-public-head'])

    def test_github_api_requires_official_digest_exact_size_and_uploaded_state(self):
        with tempfile.TemporaryDirectory() as work:
            publisher = Publisher(self.plan, {}, work)
            release = {'id': 1, 'tag_name': 'v0.5.0'}
            publisher.api = Mock(return_value=release)
            downloads = release_downloads(self.plan)
            github = [p['platform'] for p in downloads.values() if p['channel']['id'] == 'github']
            assets = [{'id': i, 'name': p['file'], 'state': 'uploaded', 'size': p['size'], 'digest': 'sha256:' + p['sha256']}
                      for i, p in enumerate(github, 1)]
            publisher.list_assets = Mock(return_value=assets)
            self.assertEqual(len(publisher.github_download_proofs(downloads)), 3)
            publisher.api.assert_called_once_with('github', '/releases/tags/v0.5.0')
            publisher.list_assets.assert_called_once_with('github', release)
            for key, value in [('digest', None), ('digest', 'sha256:' + 'f' * 64), ('size', 101), ('state', 'starter')]:
                with self.subTest(key=key, value=value):
                    original = assets[0][key]
                    assets[0][key] = value
                    with self.assertRaisesRegex(ValueError, 'official digest or size mismatch'):
                        publisher.github_download_proofs(downloads)
                    assets[0][key] = original

    def test_gitee_cleanup_preserves_live_installers_updater_and_metadata(self):
        with tempfile.TemporaryDirectory() as work:
            publisher = Publisher(self.plan, {}, work)
            publisher.report.update(publicManifests={}, downloads=[])
            release = {'id': 1}
            publisher.release = Mock(return_value=release)
            names = ['BiliMusic_old.apk', 'BiliMusic_old.app.tar.gz', 'BiliMusic_current.AppImage',
                     'BiliMusic_active.app.tar.gz', 'BiliMusic_active.app.tar.gz.sig', 'SHA256SUMS.txt', 'unrelated.apk']
            assets = [{'id': i, 'name': name} for i, name in enumerate(names)]
            publisher.list_assets = Mock(return_value=assets)
            publisher.delete_asset = Mock()
            with self.assertRaisesRegex(ValueError, 'all three public sources'):
                publisher.prune(prune_gitee_stale=True)
            publisher.delete_asset.assert_not_called()
            publisher.report.update(websiteDownloads=[], updaterPublic={})
            publisher.prune(prune_gitee_stale=True)
            publisher.release.assert_called_once_with('gitee')
            self.assertEqual([call.args for call in publisher.delete_asset.call_args_list],
                             [('gitee', release, asset) for asset in assets[:2]])
