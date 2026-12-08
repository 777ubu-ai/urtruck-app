"""Regression: chat polling must not make the same private photo blink."""

from urllib.parse import parse_qs, urlsplit

from services import file_signing, storage_service


def test_local_signed_url_is_stable_inside_polling_window(monkeypatch):
    monkeypatch.setenv("FILE_SIGNING_KEY", "x" * 32)
    monkeypatch.setattr(file_signing.time, "time", lambda: 1_700_000_001)
    first = file_signing.sign("/security/storage/chat_photos/proof.jpg")

    # ChatScreen polls roughly every three seconds.  The exact same object
    # must keep its source URL, otherwise React Native reloads the image.
    monkeypatch.setattr(file_signing.time, "time", lambda: 1_700_000_004)
    second = file_signing.sign("/security/storage/chat_photos/proof.jpg")

    assert first == second


def test_qa_route_signs_legacy_attachment_through_existing_api_proxy(monkeypatch):
    monkeypatch.setattr(storage_service, "_RUNTIME_ENV", "qa")
    monkeypatch.setattr(storage_service, "LOCAL_PUBLIC_BASE", "/qa2/storage")
    monkeypatch.setenv("FILE_SIGNING_KEY", "x" * 32)
    url = urlsplit(file_signing.sign("/qa2/storage/chat_attachments/proof.csv"))
    assert url.path == "/api/v1/storage/chat_attachments/proof.csv"
    expiry, signature = (parse_qs(url.query)[key][0] for key in ("exp", "sig"))
    assert file_signing.verify("chat_attachments/proof.csv", expiry, signature)
    assert not file_signing.verify("chat_attachments/proof.csv", expiry, None)
    assert file_signing.extract_key(url.geturl()) == "chat_attachments/proof.csv"


def test_production_keeps_the_existing_signed_storage_prefix(monkeypatch):
    monkeypatch.setattr(storage_service, "_RUNTIME_ENV", "production")
    monkeypatch.setattr(storage_service, "LOCAL_PUBLIC_BASE", "/security/storage")
    monkeypatch.setenv("FILE_SIGNING_KEY", "x" * 32)
    url = urlsplit(file_signing.sign("/security/storage/chat_attachments/proof.csv"))
    assert url.path == "/security/storage/chat_attachments/proof.csv"
