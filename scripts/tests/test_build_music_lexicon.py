from datetime import datetime, timezone
import gzip
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import build_music_lexicon as lexicon


class LexiconTests(unittest.TestCase):
    def test_artist_quality_filters_and_normalization(self):
        for value in ('周', '42', '２３４', 'ab', '《歌手》', 'Jay [live]', '“Aimer”',
                      '华语群星', '無損', '電影', '吉他', 'The ' * 10, 'cover', 'L I V E',
                      'ＳＥＡ', 'audio', '4k', 'ß', '★', 'hidden\u200bname'):
            with self.subTest(value=value):
                self.assertEqual(lexicon.artist_name(value), '')
        for value in ('IU', 'GD', 'CL', 'S.H.E', 'SHE', 'EXO', 'BTS', 'Eve', 'Ado', 'M2M',
                      'Sia', 'K/DA', 'U2', 'AC/DC', 'A-Lin', 'G.E.M.', '司南', 'YOASOBI'):
            with self.subTest(value=value):
                self.assertEqual(lexicon.artist_name(value), value)
        self.assertEqual(lexicon.artist_name('  ＪＪ   Lin  '), 'JJ Lin')
        self.assertEqual(lexicon.song_key('  Ｆｌｏｗｅｒｓ (Live) [Remastered]'), 'flowers')
        self.assertEqual(lexicon.song_key('水星记 — Live'), '水星记')
        self.assertEqual(lexicon.song_key('One More'), 'onemore')
        self.assertEqual(lexicon.song_key('One (More)'), 'onemore')
        self.assertEqual(lexicon.song_key('晴天'), '')

    def test_aliases_collisions_and_chart_merging(self):
        baseline = {
            'artists': ['陈奕迅', 'Classic Artist', 'Old Band'],
            'aliases': {'classicname': 'Classic Artist', 'holdover': 'Old Band'},
            'hotSongs': {'vanishedhit': 'Classic Artist', 'ambiguoushit': 'Classic Artist',
                         'newversion': 'Classic Artist'},
        }
        pages = [[('Eason Chan', ()), ('New Artist', ('Fresh Name', 'Shared Name')),
                  ('Another Artist', ('Shared Name', 'Holdover'))]]
        charts = [[('City Skyline', [('New Artist', ())]),
                   ('City Skyline (Remix)', [('Fresh Name', ())]),
                   ('New Version (Live)', [('Eason Chan', ())]),
                   ('Duet Track', [('New Artist', ()), ('Classic Artist', ())]),
                   ('Ambiguous Hit', [('Another Artist', ())]),
                   ('Too Generic', [('群星', ())])],
                  [('Ambiguous Hit (Live)', [('Classic Artist', ())]),
                   ('Chart Breakout', [('Breakout Voice', ())])]]
        payload, order = lexicon.build_lexicon(pages, charts, baseline)
        lexicon.validate_payload(payload)
        self.assertIn('Classic Artist', payload['artists'])
        self.assertIn('Breakout Voice', payload['artists'])
        self.assertNotIn('Eason Chan', payload['artists'])
        self.assertEqual(payload['aliases']['easonchan'], '陈奕迅')
        self.assertEqual(payload['aliases']['jaychou'], '周杰伦')
        self.assertEqual(payload['aliases']['freshname'], 'New Artist')
        self.assertEqual(payload['aliases']['classicname'], 'Classic Artist')
        self.assertNotIn('sharedname', payload['aliases'])
        self.assertNotIn('holdover', payload['aliases'])
        self.assertEqual(payload['hotSongs'], {
            'chartbreakout': 'Breakout Voice', 'cityskyline': 'New Artist',
            'newversion': '陈奕迅', 'vanishedhit': 'Classic Artist',
        })
        self.assertEqual(order[-1], 'vanishedhit')
        self.assertEqual(lexicon.build_lexicon(pages, charts, baseline)[0], payload)

    def test_fault_tolerance_logs_a_warning_and_continues(self):
        with patch.object(lexicon, 'get_json', side_effect=TimeoutError('offline')):
            with self.assertLogs(level='WARNING') as log:
                self.assertEqual(lexicon.safe_fetch('QQ chart', lexicon.qq_chart, 26), [])
            self.assertIn('QQ chart: offline', log.output[0])

    def test_deterministic_gzip_and_version_monotonicity(self):
        payload, _ = lexicon.build_lexicon([], [], {})
        compressed = lexicon.compressed_payload(payload)
        self.assertEqual(compressed, lexicon.compressed_payload(payload))
        self.assertEqual(compressed[4:8], b'\0' * 4)
        self.assertEqual(lexicon.decode_payload(compressed), payload)
        now = datetime(2026, 12, 9, tzinfo=timezone.utc)
        manifest = lexicon.manifest_for(payload, compressed, None, now)
        self.assertEqual(manifest['version'], '2026.12.09.1')
        self.assertEqual(manifest['sha256'], sha256(compressed).hexdigest())
        self.assertEqual(lexicon.manifest_for(payload, compressed, manifest, now)['version'], '2026.12.09.2')
        manifest['version'] = '2026.12.11.12'
        self.assertEqual(lexicon.manifest_for(payload, compressed, manifest, now)['version'], '2026.12.11.13')

    def test_no_change_keeps_manifest_and_seed_contains_song_artists(self):
        pages = [[(f'Selected Artist {number}', ()) for number in range(2600)]]
        charts = [[('Chart Breakout', [('Breakout Voice', ())])]]
        payload, hot_order = lexicon.build_lexicon(pages, charts, {})
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'public'
            seed = Path(directory) / 'seed.json'
            first = lexicon.write_outputs(output, payload, hot_order, seed)
            seed_data = json.loads(seed.read_bytes())
            lexicon.validate_payload(seed_data)
            self.assertEqual(len(seed_data['artists']), 2500)
            self.assertEqual(seed_data['hotSongs']['chartbreakout'], 'Breakout Voice')
            self.assertIn('Breakout Voice', seed_data['artists'])
            self.assertEqual(lexicon.verify(output), first)
            before = (output / 'manifest.json').read_bytes()
            self.assertEqual(lexicon.write_outputs(output, payload, hot_order, None), first)
            self.assertEqual((output / 'manifest.json').read_bytes(), before)
            self.assertEqual(json.loads(seed.read_bytes()), seed_data)

            (output / lexicon.FILE).write_bytes(gzip.compress(b'{}', mtime=0))
            with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
                lexicon.verify(output)

    def test_invalid_schema_and_size_caps(self):
        with self.assertRaisesRegex(ValueError, 'schema'):
            lexicon.decode_payload(gzip.compress(b'{"schemaVersion":2}', mtime=0))
        with patch.object(lexicon, 'MAX_GZIP', 5):
            with self.assertRaisesRegex(ValueError, 'compressed lexicon exceeds'):
                lexicon.decode_payload(gzip.compress(b'{}', mtime=0))
        with patch.object(lexicon, 'MAX_RAW', 4):
            with self.assertRaisesRegex(ValueError, 'decompressed lexicon exceeds'):
                lexicon.decode_payload(gzip.compress(b'12345', mtime=0))
