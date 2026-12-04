import tempfile
import unittest
from pathlib import Path

from main import parse_vtt, validate_youtube_url


class YouTubePipelineTests(unittest.TestCase):
    def test_accepts_supported_public_youtube_video_urls(self):
        self.assertTrue(validate_youtube_url("https://www.youtube.com/watch?v=abcdefghijk"))
        self.assertTrue(validate_youtube_url("https://youtu.be/abcdefghijk"))
        self.assertTrue(validate_youtube_url("https://www.youtube.com/shorts/abcdefghijk"))

    def test_rejects_non_youtube_and_playlist_urls(self):
        self.assertFalse(validate_youtube_url("https://example.com/watch?v=abcdefghijk"))
        self.assertFalse(validate_youtube_url("https://www.youtube.com/playlist?list=PL123"))
        self.assertFalse(validate_youtube_url("http://www.youtube.com/watch?v=abcdefghijk"))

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
