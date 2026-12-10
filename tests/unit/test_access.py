import os
import socket
import ssl
import sys
import urllib.error

import pytest

from helpers import close_env, make_env
from studyhall import cli
from studyhall.host import access
from studyhall.moodle import site


@pytest.fixture
def env(tmp_path):
    e = make_env(tmp_path)
    yield e
    close_env(e)


def check(env, *args):
    try:
        cli.main(["--home", str(env.home), "check", *args])
    except SystemExit as e:
        return e.code
    return 0


def closed_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_check_passes_when_folders_and_moodle_are_reachable(env, capsys):
    assert check(env) == 0
    out = capsys.readouterr().out
    assert "data folder: ok, read and write" in out
    assert "study folder: ok, read and write" in out
    assert "network: ok, answered in" in out and env.mock.base in out
    assert "certificates: " in out
    assert not [p for p in env.root.iterdir() if p.name.startswith(".studyhall-check-")]
    assert not [p for p in env.home.iterdir() if p.name.startswith(".studyhall-check-")]


def test_check_fails_when_the_network_cannot_be_reached(env, capsys):
    assert check(env, "--url", f"http://127.0.0.1:{closed_port()}", "--timeout", "2") == 1
    assert "network: FAILED" in capsys.readouterr().out


def test_an_http_error_still_counts_as_reached(env, capsys):
    assert check(env, "--url", env.mock.base + "/no/such/page") == 0
    assert "network: ok" in capsys.readouterr().out


def test_an_untrusted_certificate_is_named():
    def opener(req, timeout):
        raise urllib.error.URLError(ssl.SSLCertVerificationError(1, "unable to get local issuer certificate"))
    ok, detail = site.reach("https://moodle.example", opener=opener)
    assert not ok and detail.startswith("certificate not trusted")


def test_check_fails_when_the_study_folder_is_missing_or_not_set(env, capsys, tmp_path):
    env.root.rename(tmp_path / "gone")
    assert check(env) == 1
    assert "study folder: FAILED, does not exist" in capsys.readouterr().out
    (env.home / "config.json").write_text('{"site_url": "%s"}' % env.mock.base)
    assert check(env) == 1
    assert "study folder: FAILED, not set" in capsys.readouterr().out


@pytest.mark.skipif(os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0), reason="needs POSIX permissions and a non-root user")
def test_check_fails_when_a_folder_cannot_be_written_or_read(env, capsys):
    env.root.chmod(0o500)
    try:
        assert check(env) == 1
        out = capsys.readouterr().out
        assert "study folder: FAILED, cannot write to it" in out
        assert ("Files and Folders" in out) == (sys.platform == "darwin")
        env.root.chmod(0o300)
        ok, detail = access.folder(env.root)
        assert not ok and detail.startswith("cannot read it")
    finally:
        env.root.chmod(0o755)


def test_a_file_is_not_a_folder(tmp_path):
    f = tmp_path / "f.txt"
    f.write_text("x")
    assert access.folder(f) == (False, "is not a folder")


def test_a_course_is_in_progress_from_a_month_before_it_starts_until_it_ends():
    from studyhall.domain.years import in_progress
    now, day = 1_800_000_000, 86400
    assert in_progress({}, now)
    assert in_progress({"startdate": now - 100 * day, "enddate": now + day}, now)
    assert in_progress({"startdate": now + 20 * day, "enddate": now + 200 * day}, now)
    assert not in_progress({"startdate": now + 40 * day}, now)
    assert not in_progress({"startdate": now - 400 * day, "enddate": now - day}, now)
