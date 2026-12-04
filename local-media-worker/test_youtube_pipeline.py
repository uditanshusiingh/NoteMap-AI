import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import main
from main import (
    load_cached_transcript,
    parse_vtt,
    save_cached_transcript,
    validate_youtube_url,
    youtube_video_id,
)


class YouTubePipelineTests(unittest.TestCase):
    def test_accepts_supported_public_youtube_video_urls(self):
        self.assertTrue(validate_youtube_url("https://www.youtube.com/watch?v=abcdefghijk"))
        self.assertTrue(validate_youtube_url("https://youtu.be/abcdefghijk"))
        self.assertTrue(validate_youtube_url("https://www.youtube.com/shorts/abcdefghijk"))

    def test_rejects_non_youtube_and_playlist_urls(self):
        self.assertFalse(validate_youtube_url("https://example.com/watch?v=abcdefghijk"))
        self.assertFalse(validate_youtube_url("https://www.youtube.com/playlist?list=PL123"))
        self.assertFalse(validate_youtube_url("http://www.youtube.com/watch?v=abcdefghijk"))

    def test_extracts_video_id_from_supported_url_variants(self):
        self.assertEqual(youtube_video_id("https://www.youtube.com/watch?v=abcdefghijk"), "abcdefghijk")
        self.assertEqual(youtube_video_id("https://youtu.be/abcdefghijk"), "abcdefghijk")
        self.assertEqual(youtube_video_id("https://www.youtube.com/shorts/abcdefghijk"), "abcdefghijk")
        self.assertIsNone(youtube_video_id("https://example.com/watch?v=abcdefghijk"))

    def test_transcript_cache_round_trips_and_ignores_short_results(self):
        transcript = "This is a sufficiently long transcript. " * 4
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(main, "CACHE_DIR", Path(directory)):
                save_cached_transcript("abcdefghijk", transcript)
                self.assertEqual(load_cached_transcript("abcdefghijk"), transcript)
                save_cached_transcript("shortvideo1", "too short")
                self.assertIsNone(load_cached_transcript("shortvideo1"))

    def test_parse_vtt_removes_timestamps_tags_and_duplicate_caption_lines(self):
        sample = """WEBVTT

00:00:00.000 --> 00:00:02.000
Hello &amp; welcome

00:00:01.000 --> 00:00:03.000
Hello &amp; welcome to <b>NoteMap AI</b>
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "captions.vtt"
            path.write_text(sample, encoding="utf-8")
            self.assertEqual(parse_vtt(path), "Hello & welcome Hello & welcome to NoteMap AI")


if __name__ == "__main__":
    unittest.main()
