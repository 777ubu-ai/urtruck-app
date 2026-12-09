"""Регрессия: редактирование профиля не перезаписывает документы."""
from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_upload_and_legacy_profile_edit_preserve_all_document_refs(monkeypatch, tmp_path):
    from api import profile
    from database import db, registration_dal
    from services import storage_service

    monkeypatch.setattr(db.config, 'DB_PATH', str(tmp_path / 'profile.sqlite3'))
    db.init_db()
    registration_dal.init_registration_schema()
    profile._ensure_columns()
    with db.get_conn() as conn:
        conn.execute("INSERT INTO drivers_registration (id,phone,full_name,role,verification_level) VALUES (?,?,?,?,?)",
                     ('synthetic-owner', 'agent-document-test', 'QA User', 'driver', 1))

    def save(data, category, *, ext, content_type):
        assert data.startswith(b'\x89PNG\r\n\x1a\n')
        assert content_type == 'image/png'
        return f'private/{category}.{ext}'

    monkeypatch.setattr(storage_service, 'save_file', save)
    monkeypatch.setattr(profile.file_signing, 'sign', lambda ref, ttl=None: f'signed:{ref}' if ref else None)
    app = FastAPI()
    app.include_router(profile.profile_router, prefix='/api/v1/users')
    # Используем штатный уровень зависимости роутера, не создавая реальную сессию.
    for route in profile.profile_router.routes:
        for dep in getattr(route, 'dependant', ()).dependencies:
            app.dependency_overrides[dep.call] = lambda: {'id': 'synthetic-owner'}
    client = TestClient(app)
    png = b'\x89PNG\r\n\x1a\n' + b'fixture-content'
    expected = {}
    for kind, field in profile._PRO_DOC_FIELD.items():
        response = client.post(f'/api/v1/users/me/pro-documents/{kind}', files={'file': ('test.png', png, 'image/png')})
        assert response.status_code == 200, response.text
        expected[field] = f'private/pro-{kind}-synthetic-owner.png'
    before = registration_dal.get_driver('synthetic-owner')
    assert {field: before[field] for field in expected} == expected
    # Старые клиенты повторяют подписанные URL или пустые значения при PATCH.
    response = client.patch('/api/v1/users/me', json={'city': 'Алматы', 'passport_intl_url': 'signed:expired', 'tir_book_url': '', 'cmr_insurance_url': 'foreign-ref'})
    assert response.status_code == 200, response.text
    after = registration_dal.get_driver('synthetic-owner')
    assert after['city'] == 'Алматы'
    assert {field: after[field] for field in expected} == expected
