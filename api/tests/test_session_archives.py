"""Synthetic archive fixtures cover expansion budgets without reading uploaded sessions."""
import gzip
import io
import json
import tarfile

import pytest

from api.worker import sessions


def record(prompt):
    return (json.dumps({"type": "user", "message": {"content": prompt}}) + "\n").encode()


def archive(items, format=tarfile.PAX_FORMAT):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz", format=format) as tar:
        for name, body, mtime in items:
            info = tarfile.TarInfo(name); info.size = len(body); info.mtime = mtime
            tar.addfile(info, io.BytesIO(body))
    return out.getvalue()


@pytest.mark.parametrize("format", [tarfile.PAX_FORMAT, tarfile.GNU_FORMAT])
def test_normal_legacy_longname_archives_keep_only_newest_sessions(format, monkeypatch):
    monkeypatch.setattr(sessions, "MAX_SESSIONS", 2)
    longname = "project/" + "long-" * 30 + "session.jsonl"
    blob = archive([("old.jsonl", record("Older prompt"), 1),
                    (longname, record("Newest prompt"), 3),
                    ("middle.jsonl", record("Middle prompt"), 2),
                    ("._ignored.jsonl", record("Not a transcript"), 4)], format)
    parsed = sessions.sessions_from_targz(blob)
    assert [s.prompts for s in parsed] == [["Newest prompt"], ["Middle prompt"]]


@pytest.mark.parametrize("kind", [tarfile.XHDTYPE, tarfile.XGLTYPE, tarfile.GNUTYPE_LONGNAME, tarfile.GNUTYPE_LONGLINK])
def test_compressible_oversized_extended_metadata_is_rejected_before_collection(kind):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        body = b"x" * (sessions.MAX_ARCHIVE_METADATA_BYTES + 1)
        info = tarfile.TarInfo("metadata"); info.type = kind; info.size = len(body)
        tar.addfile(info, io.BytesIO(body))
    blob = out.getvalue()
    assert len(blob) < 2048
    with pytest.raises(sessions.ArchiveError, match="metadata"):
        sessions.sessions_from_targz(blob)


def test_non_jsonl_gzip_bomb_cannot_bypass_total_expansion_limit(monkeypatch):
    monkeypatch.setattr(sessions, "MAX_ARCHIVE_EXPANDED_BYTES", 64 * 1024)
    blob = archive([(f"ignored-{i}.bin", b"0" * 32_000, 0) for i in range(3)])
    assert len(blob) < 1024
    with pytest.raises(sessions.ArchiveError, match="expanded byte"):
        sessions.sessions_from_targz(blob)


def test_declared_huge_regular_file_is_rejected_before_reading_payload():
    info = tarfile.TarInfo("ignored.bin")
    info.size = sessions.MAX_ARCHIVE_EXPANDED_BYTES + 1
    blob = gzip.compress(info.tobuf() + b"\0" * 1024)
    with pytest.raises(sessions.ArchiveError, match="entry exceeds"):
        sessions.sessions_from_targz(blob)


def test_header_count_is_bounded_even_for_non_session_entries(monkeypatch):
    monkeypatch.setattr(sessions, "MAX_ARCHIVE_ENTRIES", 3)
    blob = archive([(f"ignored-{i}", b"", 0) for i in range(5)])
    with pytest.raises(sessions.ArchiveError, match="too many entries"):
        sessions.sessions_from_targz(blob)


def test_processing_time_is_bounded(monkeypatch):
    ticks = iter([0.0, 31.0, 32.0])
    monkeypatch.setattr(sessions.time, "monotonic", lambda: next(ticks))
    with pytest.raises(sessions.ArchiveError, match="time limit"):
        sessions.sessions_from_targz(archive([("s.jsonl", record("A prompt"), 0)]))


def test_truncated_archive_has_clear_error():
    info = tarfile.TarInfo("s.jsonl"); info.size = 2048
    with pytest.raises(sessions.ArchiveError, match="invalid or truncated"):
        sessions.sessions_from_targz(gzip.compress(info.tobuf() + b"{\"type\":\"user\"}"))


def test_links_and_traversal_names_never_extract_to_filesystem(tmp_path):
    outside = tmp_path / "must-not-exist.jsonl"
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        info = tarfile.TarInfo(str(outside)); info.size = len(record("Safe in-memory prompt"))
        tar.addfile(info, io.BytesIO(record("Safe in-memory prompt")))
        link = tarfile.TarInfo("link.jsonl"); link.type = tarfile.SYMTYPE; link.linkname = "/etc/passwd"
        tar.addfile(link)
    parsed = sessions.sessions_from_targz(out.getvalue())
    assert [s.prompts for s in parsed] == [["Safe in-memory prompt"]]
    assert not outside.exists()



def test_corrupt_gzip_trailer_is_not_accepted_after_tar_end_marker():
    blob = bytearray(archive([("s.jsonl", record("A prompt"), 0)]))
    blob[-8] ^= 1
    with pytest.raises(sessions.ArchiveError, match="invalid or truncated"):
        sessions.sessions_from_targz(bytes(blob))



def test_sparse_metadata_cannot_expand_unbounded_internal_extent_lists():
    info = tarfile.TarInfo("sparse.jsonl"); info.type = tarfile.GNUTYPE_SPARSE
    blob = gzip.compress(info.tobuf(format=tarfile.GNU_FORMAT) + b"\0" * 1024)
    with pytest.raises(sessions.ArchiveError, match="Sparse archives"):
        sessions.sessions_from_targz(blob)
