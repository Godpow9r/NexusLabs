"""Static site integration checks: the website stays a plain static site."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_existing_public_pages_are_still_present():
    for name in ("index.html", "styles.css", "script.js", "favicon.svg"):
        assert (ROOT / name).is_file(), name
    for name in ("demos/nexus-labs.html", "demos/elegant-looks.html"):
        assert (ROOT / name).is_file(), name


def test_desktop_and_mobile_navigation_share_one_nav_block():
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    assert html.count('href="developers/"') >= 1
    # The mobile menu renders the same <ul>, so one link covers both layouts.
    assert 'id="primaryNav"' in html
    assert "Developers" in html


def test_developer_pages_exist():
    for name in (
        "developers/index.html",
        "developers/login/index.html",
        "developers/dashboard/index.html",
    ):
        assert (ROOT / name).is_file(), name


def test_no_tokens_in_browser_storage():
    for name in (
        "developers/shared/dev-api.js",
        "developers/login/login.js",
        "developers/dashboard/workspace.js",
    ):
        source = (ROOT / name).read_text(encoding="utf-8")
        assert "localStorage" not in source, name
        assert "sessionStorage" not in source, name


def test_no_hard_coded_passwords_in_frontend():
    for name in (
        "developers/shared/dev-api.js",
        "developers/login/login.js",
        "developers/dashboard/workspace.js",
    ):
        source = (ROOT / name).read_text(encoding="utf-8").lower()
        for word in ("password123", "changeme", "admin123"):
            assert word not in source, name
