"""Exercise the upload limit and assembly using the real local shell/filesystem."""

import base64
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import upload


class UploadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.archive = self.root / "release.tgz"
        self.destination = self.root / "release with 'quotes' and $(false).tgz"
        self.staging = None
        self.requests = []
        self.corrupt = False
        self.fail_part = None
        self.executions = []
        self.addCleanup(patch.stopall)
        patch.dict(upload.os.environ, BOAT_SANDBOX_ID="bx_test", BOAT_API_KEY="test-key").start()
        patch.object(upload, "remote_exec", side_effect=self.execute).start()
        patch.object(upload.urllib.request, "urlopen", side_effect=self.write_request).start()

    def execute(self, command):
        self.executions.append(command)
        return subprocess.run(["bash", "-c", command], check=True)

    def write_request(self, request, timeout):
        payload = json.loads(request.data)
        content = base64.b64decode(payload["content"])
        self.assertLessEqual(len(content), upload.CHUNK_SIZE)
        self.assertLess(len(request.data), 5 * 1024 * 1024)
        self.assertEqual(request.method, "PUT")
        self.assertEqual(request.get_header("Authorization"), "Bearer test-key")
        self.assertEqual(timeout, 120)
        path = Path(payload["path"])
        self.staging = path.parent
        self.assertEqual(self.staging.stat().st_mode & 0o777, 0o700)
        if self.fail_part == len(self.requests):
            raise OSError("Upload interrupted")
        path.write_bytes(b"corrupt" if self.corrupt else content)
        self.requests.append(request)
        return io.BytesIO(b'{"success":true}')

    def test_archive_above_boat_limit_round_trips_in_bounded_parts(self):
        content = bytes(range(256)) * (5 * 4096 + 17)
        self.assertGreater(len(content), 5 * 1024 * 1024)
        self.archive.write_bytes(content)
        upload.upload(self.archive, str(self.destination))
        self.assertEqual(self.destination.read_bytes(), content)
        self.assertEqual(len(self.requests), 6)
        self.assertEqual(self.destination.stat().st_mode & 0o777, 0o600)
        self.assertFalse(self.staging.exists())

    def test_small_archive(self):
        self.archive.write_bytes(b"release")
        upload.upload(self.archive, str(self.destination))
        self.assertEqual(self.destination.read_bytes(), b"release")
        self.assertEqual(len(self.requests), 1)

    def test_corruption_does_not_replace_destination(self):
        self.archive.write_bytes(b"release")
        self.destination.write_bytes(b"previous")
        self.corrupt = True
        with self.assertRaises(subprocess.CalledProcessError):
            upload.upload(self.archive, str(self.destination))
        self.assertEqual(self.destination.read_bytes(), b"previous")
        self.assertFalse(self.staging.exists())

    def test_interrupted_upload_cleans_parts_and_does_not_publish(self):
        self.archive.write_bytes(b"x" * (upload.CHUNK_SIZE + 1))
        self.fail_part = 1
        with self.assertRaisesRegex(OSError, "Upload interrupted"):
            upload.upload(self.archive, str(self.destination))
        self.assertFalse(self.destination.exists())
        self.assertFalse(self.staging.exists())

    def test_empty_archive_is_rejected_and_cleaned(self):
        self.archive.touch()
        with self.assertRaisesRegex(ValueError, "empty"):
            upload.upload(self.archive, str(self.destination))
        self.assertFalse(self.destination.exists())
        self.assertEqual(len(self.executions), 2)


if __name__ == "__main__":
    unittest.main()
