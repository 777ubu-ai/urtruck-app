"""Регрессии двухшагового onboarding-профиля UrTruck.

Текущий канон после auth + выбора роли:
- имя обязательно для driver и client;
- реальный телефон обязателен для driver и client;
- компания/ИП обязательна для client и остаётся опциональной для короткого
  onboarding driver;
- страна/город не блокируют завершение короткого onboarding;
- preferred messenger необязателен;
- выбранный messenger без контакта не блокирует регистрацию;
- messenger_type=other поддерживается.
"""

import pytest
from fastapi import HTTPException

from api import profile
from database import db as dbm
from database import registration_dal as reg_dal

_ensure_profile_columns = profile._ensure_columns


@pytest.fixture(autouse=True)
def isolate_profile_side_effects(monkeypatch):
    monkeypatch.setattr(profile, "_ensure_columns", lambda: None)


def _run(monkeypatch, body, current=None):
    current_row = {
        "id": "user-1",
        "phone": "auth_user-1",
        "full_name": "",
        "company_name": "",
        "role": "guest",
        **(current or {}),
    }
    captured = {}
    monkeypatch.setattr(profile.reg_dal, "get_driver", lambda _uid: current_row)

    def _update(uid, values):
        captured["uid"] = uid
        captured["values"] = dict(values)

    monkeypatch.setattr(profile.reg_dal, "update_driver", _update)
    def _save_role_profile(uid, role, values, **kwargs):
        captured["profile_uid"] = uid
        captured["profile_role"] = role
        captured["profile_values"] = dict(values)
        return True

    monkeypatch.setattr(profile.reg_dal, "save_role_profile", _save_role_profile)
    result = profile.update_profile(body, user={"id": "user-1"})
    return result, captured


def test_client_completes_short_profile_without_country_or_city(monkeypatch):
    result, captured = _run(
        monkeypatch,
        profile.UpdateProfileIn(
            role="client",
            name="Иван Петров",
            phone="+7 777 123 45 67",
            company_name="ТОО LogiTrans",
        ),
    )

    assert result == {"ok": True}
    assert captured["values"]["role"] == "client"
    assert captured["values"]["full_name"] == "Иван Петров"
    assert captured["values"]["phone"] == "+77771234567"
    assert captured["values"]["company_name"] == "ТОО LogiTrans"
    assert "country" not in captured["values"]
    assert "city" not in captured["values"]


def test_driver_name_is_required(monkeypatch):
    monkeypatch.setattr(
        profile.reg_dal,
        "get_driver",
        lambda _uid: {"id": "user-1", "phone": "auth_user-1", "full_name": "", "company_name": "Logistics"},
    )

    with pytest.raises(HTTPException) as exc:
        profile.update_profile(
            profile.UpdateProfileIn(role="driver", name="", phone="+7 777 123 45 67", company_name="Logistics"),
            user={"id": "user-1"},
        )

    assert exc.value.status_code == 400
    assert exc.value.detail["error"] == "NAME_REQUIRED"


@pytest.mark.parametrize("role", ["driver", "client"])
def test_real_phone_is_required_for_every_role(monkeypatch, role):
    monkeypatch.setattr(
        profile.reg_dal,
        "get_driver",
        lambda _uid: {"id": "user-1", "phone": "auth_user-1", "full_name": "Owner", "company_name": "Owner Logistics"},
    )

    with pytest.raises(HTTPException) as exc:
        profile.update_profile(
            profile.UpdateProfileIn(role=role, name="Owner", company_name="Owner Logistics"),
            user={"id": "user-1"},
        )

    assert exc.value.status_code == 400
    assert exc.value.detail["error"] == "PHONE_REQUIRED"


def test_driver_company_is_optional_in_short_onboarding(monkeypatch):
    result, captured = _run(
        monkeypatch,
        profile.UpdateProfileIn(
            role="driver",
            name="Wei Zhang",
            phone="+86 138 0013 8000",
            company_name="",
        ),
    )

    assert result == {"ok": True}
    assert captured["values"]["role"] == "driver"
    assert captured["values"]["full_name"] == "Wei Zhang"


def test_other_messenger_and_company_are_persisted(monkeypatch):
    result, captured = _run(
        monkeypatch,
        profile.UpdateProfileIn(
            role="driver",
            name="Wei Zhang",
            phone="+86 138 0013 8000",
            company_name="Wei Logistics",
            messenger_type="other",
            messenger_id="cargo_contact_88",
        ),
    )

    assert result == {"ok": True}
    assert captured["values"]["role"] == "driver"
    assert captured["values"]["company_name"] == "Wei Logistics"
    assert captured["values"]["messenger_type"] == "other"
    assert captured["values"]["messenger_id"] == "cargo_contact_88"


def test_whatsapp_contact_can_equal_primary_phone(monkeypatch):
    result, captured = _run(
        monkeypatch,
        profile.UpdateProfileIn(
            role="client",
            name="Aidan",
            phone="+7 701 111 22 33",
            company_name="Aidan Logistics",
            messenger_type="whatsapp",
            messenger_id="+7 701 111 22 33",
        ),
    )

    assert result == {"ok": True}
    assert captured["values"]["phone"] == "+77011112233"
    assert captured["values"]["company_name"] == "Aidan Logistics"
    assert captured["values"]["messenger_type"] == "whatsapp"
    assert captured["values"]["messenger_id"] == "+7 701 111 22 33"


@pytest.mark.parametrize("role", ["client", "driver"])
@pytest.mark.parametrize("messenger", ["whatsapp", "wechat", "telegram", "other"])
def test_selected_messenger_without_contact_does_not_block_onboarding(monkeypatch, role, messenger):
    result, captured = _run(monkeypatch, profile.UpdateProfileIn(
        role=role, name="Owner", phone="+7 701 111 22 33",
        messenger_type=messenger, messenger_id="",
    ))
    assert result == {"ok": True}
    assert captured["values"]["messenger_type"] == messenger
    assert captured["values"]["messenger_id"] == ""


def test_invalid_messenger_type_is_rejected(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        profile.update_profile(
            profile.UpdateProfileIn(
                role="driver",
                name="Owner",
                phone="+7 701 111 22 33",
                company_name="Owner Logistics",
                messenger_type="unknown-chat",
                messenger_id="owner42",
            ),
            user={"id": "user-1"},
        )

    assert exc.value.status_code == 400
    assert exc.value.detail["error"] == "INVALID_MESSENGER_TYPE"

@pytest.mark.parametrize("role", ["driver", "client"])
def test_omitted_optional_profile_fields_preserve_existing_values(monkeypatch, role):
    existing = {
        "company_name": "ТОО Сохранено", "country": "KZ", "city": "Алматы",
        "messenger_type": "telegram", "messenger_id": "owner-contact",
        "phone": "+77771234567", "full_name": "Владелец", "role": role,
    }
    _, captured = _run(monkeypatch, profile.UpdateProfileIn(role=role, name="Владелец", phone="+77771234567"), current=existing)
    for field in ("company_name", "country", "city", "messenger_type", "messenger_id"):
        assert field not in captured["values"]


def test_explicit_empty_optional_field_is_cleared_without_affecting_others(monkeypatch):
    _, captured = _run(monkeypatch, profile.UpdateProfileIn(company_name=""), current={
        "company_name": "Компания", "country": "KZ", "city": "Алматы",
        "messenger_type": "telegram", "messenger_id": "owner-contact",
    })
    assert captured["values"] == {"company_name": ""}


@pytest.mark.parametrize("role", ["driver", "client"])
def test_real_isolated_database_keeps_untouched_profile_and_vehicle_data(monkeypatch, tmp_path, role):
    """Exercise the actual PATCH handler and SQLite DAL against a disposable DB."""
    monkeypatch.setattr(dbm.config, "DB_PATH", str(tmp_path / "profile-preservation.sqlite3"))
    dbm.init_db()
    reg_dal.init_registration_schema()
    _ensure_profile_columns()
    driver = reg_dal.get_or_create_driver_by_email(f"{role}@example.test")
    user_id = driver["id"]
    original = {
        "phone": "+77015554322",
        "role": role,
        "full_name": "Сохранённый пользователь",
        "company_name": "ТОО Сохранено",
        "country": "KZ",
        "city": "Алматы",
        "messenger_type": "telegram",
        "messenger_id": "owner-contact",
        "vehicle_brand": "Existing Truck",
        "vehicle_plate": "A123BC01",
    }
    reg_dal.update_driver(user_id, original)

    result = profile.update_profile(
        profile.UpdateProfileIn(role=role, name="Сохранённый пользователь", phone=original["phone"]),
        user={"id": user_id},
    )

    assert result == {"ok": True}
    saved = reg_dal.get_driver(user_id)
    for field in ("company_name", "country", "city", "messenger_type", "messenger_id", "vehicle_brand", "vehicle_plate"):
        assert saved[field] == original[field]

    # Explicit clearing is distinct from an omitted field and does not clear
    # the other optional profile values or an existing vehicle.
    result = profile.update_profile(profile.UpdateProfileIn(company_name=""), user={"id": user_id})
    assert result == {"ok": True}
    saved = reg_dal.get_driver(user_id)
    assert saved["company_name"] == ""
    for field in ("country", "city", "messenger_type", "messenger_id", "vehicle_brand", "vehicle_plate"):
        assert saved[field] == original[field]
