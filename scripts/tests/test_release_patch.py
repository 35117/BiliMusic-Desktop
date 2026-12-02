import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import publish_release
import release_patch


class ReleasePatchTests(unittest.TestCase):
    def setUp(self):
        self.version = '0.5.0'
        self.manifest = {'version': self.version, 'platforms': [
            {'id': 'android-large', 'build': 2}, {'id': 'android-large-armv7', 'build': 1},
            {'id': 'android', 'build': 4}, {'id': 'mac', 'build': 50}]}

    def test_presets_and_explicit_target_ids(self):
        car = ('android-large',)
        self.assertEqual(release_patch.target_ids('car'), car)
        self.assertEqual(release_patch.target_ids('android-phone'), ('android',))
        self.assertEqual(release_patch.target_ids('android-all'), ('android', *car))
        self.assertEqual(release_patch.target_ids('mac-arm64, ios, ohos'), ('mac', 'ios', 'ohos'))
        android, desktop = release_patch.matrices(release_patch.target_ids('cloud-all'))
        self.assertEqual(android, [
            {'id': 'android', 'rust': 'aarch64-linux-android'},
            {'id': 'android-large', 'rust': 'aarch64-linux-android,armv7-linux-androideabi'},
        ])
        self.assertEqual(release_patch.matrices(car), (android[1:], []))
        self.assertEqual(release_patch.package_id_set(car), {'android-large', 'android-large-armv7'})
        self.assertEqual(release_patch.package_id_set(release_patch.target_ids('android-all')),
                         {'android', 'android-large', 'android-large-armv7'})
        self.assertEqual(len(desktop), 5)
        self.assertEqual(release_patch.package_id_set(release_patch.target_ids('linux')), {
            'linux-x64-appimage', 'linux-x64-deb', 'linux-arm64-appimage', 'linux-arm64-deb'})
        for bad in ('', 'android,android', 'android,', 'other'):
            with self.assertRaises(ValueError):
                release_patch.target_ids(bad)

    def test_auto_uses_only_selected_platforms_and_enforces_build_range(self):
        targets = release_patch.target_ids('car')
        resolve = lambda value: release_patch.build_number(value, self.manifest, targets, self.version)
        self.assertEqual(resolve('auto'), (3, 2))
        self.assertEqual(resolve('50'), (50, 2))
        for bad in ('0', '2', '51', '3.0', '03'):
            with self.assertRaises(ValueError):
                resolve(bad)
        with self.assertRaisesRegex(ValueError, 'within 1–50'):
            release_patch.build_number('auto', self.manifest, ['mac'], self.version)

    def test_car_patch_build_exceeds_both_installed_editions(self):
        for arm64, armv7 in [(1, 3), (3, 1), (3, 3)]:
            self.manifest['platforms'][0]['build'] = arm64
            self.manifest['platforms'][1]['build'] = armv7
            self.assertEqual(release_patch.build_number('auto', self.manifest, ('android-large',), self.version), (4, 3))

    def test_prebuilt_split_car_artifacts_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            packages = [{'platform': 'Android Large Screen', 'architecture': arch, 'file': f'{arch}.apk'}
                        for arch in ('arm64', 'armv7')]
            publish_release.save_json(root / 'build-info.json', {'platforms': packages})
            with self.assertRaisesRegex(ValueError, 'one universal APK'):
                release_patch.collect_artifacts(root, root / 'packages', ('android-large',), self.version, 4, 'a' * 40)

    def test_dry_run_uses_preflight_and_never_writes_feedback(self):
        args = release_patch.parse_args(['--dry-run', '--feedback', str(uuid.uuid4())])
        capacity = {'releaseAttachmentBytes': 20, 'additionalBytes': 5, 'projectedBytes': 25}
        with patch('release_patch.deployment', return_value=('host.example.test', 'deploy', '/opt/site')), \
                patch('release_patch.feedback_preview', return_value={'reply': 'preview'}), \
                patch('release_patch.feedback_writeback') as feedback, \
                patch('release_patch.publish_release.local_main', return_value=capacity) as publisher, \
                patch('release_patch.summarize'):
            release_patch.publish_patch(args, Path('bundle'))
        parsed = publisher.call_args.args[0]
        self.assertTrue(parsed.preflight_only)
        self.assertFalse(parsed.prune_gitee_stale)
        self.assertIsNone(parsed.ssh_host)
        feedback.assert_called_once_with('host.example.test', 'deploy', {'reply': 'preview'}, True)

    def test_feedback_preview_uses_selected_version_and_notes(self):
        with tempfile.TemporaryDirectory() as temporary:
            bundle = Path(temporary)
            package = {'platform': 'Android Large Screen', 'architecture': 'arm64', 'build': 3}
            publish_release.save_json(bundle / 'build-info.json', {'version': self.version, 'packageRevision': 'build3-car', 'platforms': [package]})
            publish_release.save_json(bundle / 'candidate-releases.json', {'updateNotes': [
                {'version': self.version, 'builds': {'android-large': 3}, 'changes': [{'text': '修复车机播放'}]},
                {'version': self.version, 'builds': {'android': 3}, 'changes': [{'text': '手机专属'}]}]})
            feedback_id = uuid.uuid4()
            preview = release_patch.feedback_preview(bundle, feedback_id)
            self.assertEqual(preview, release_patch.feedback_preview(bundle, feedback_id))
            self.assertIn('0.5.0.3', preview['reply'])
            self.assertIn('修复车机播放', preview['reply'])
            self.assertNotIn('手机专属', preview['reply'])

    def test_feedback_transport_only_receives_dry_run_over_ssh_stdin(self):
        ssh, stdin, stdout, stderr = Mock(), Mock(), Mock(), Mock()
        ssh.exec_command.return_value = (stdin, stdout, stderr)
        stdout.read.return_value = b'{"feedback":"read-only"}'
        stdout.channel.recv_exit_status.return_value = 0
        with patch('release_patch.publish_release.connect_release_ssh', return_value=ssh):
            release_patch.feedback_writeback('host.example.test', 'deploy', {'reply': 'preview'}, True)
        self.assertIn('"dryRun": true', stdin.write.call_args.args[0])
        self.assertNotIn('preview', ssh.exec_command.call_args.args[0])
        ssh.close.assert_called_once()

    def test_deployment_env_overrides_permission_checked_local_settings(self):
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / 'deploy.json'
            config.write_text(json.dumps({'websiteSsh': 'deploy@host.example.test', 'websiteRoot': '/opt/site'}))
            config.chmod(0o600)
            self.assertEqual(release_patch.deployment({'RELEASE_SITE_ROOT': '/opt/override'}, config),
                             ('host.example.test', 'deploy', '/opt/override'))
            config.chmod(0o644)
            with self.assertRaisesRegex(ValueError, '0600'):
                release_patch.deployment({}, config)
