"""Общие контракты и авторизация Finance V2 и записной книжки."""
from typing import Literal

from fastapi import Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from api.driver_expenses import verified_user

Currency = Literal["KZT", "USD", "CNY", "RUB", "EUR", "KGS", "UZS", "BYN"]


def actor(user=Depends(verified_user)):
    role = user.get("role")
    if role not in ("driver", "client") or int(user.get("verification_level") or 0) < 1:
        raise HTTPException(403, "expense_account_required")
    return user["id"], role


class StrictBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Receipt(StrictBody):
    mime: Literal["image/jpeg", "image/png"]
    data: str = Field(min_length=12, max_length=6990508)


def scope(response: Response, profile: str, platform_role: str, who=Depends(actor)):
    # Защита от смены токена между чтением локальной очереди и отправкой.
    if (profile, platform_role) != who:
        raise HTTPException(403, "profile_changed")
    response.headers["Cache-Control"] = "private, no-store"
    return who
