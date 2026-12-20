"""HTTP-клиент к публичным реестрам cgr.qoldau.kz.

Только GET, только публичные URL, честный User-Agent (TZ §4.1, §4.2).
"""
import asyncio
import logging
import os
from typing import Any

import httpx

from .exceptions import (
    CGRException,
    CGRForbiddenError,
    CGRNotAvailableError,
    CGRRateLimitError,
)
from .settings import cgr_settings

logger = logging.getLogger("cgr.client")


class CGRClient:
    """Async-клиент. Один shared instance на процесс (см. DECISIONS §9)."""

    def __init__(self):
        self._client: httpx.AsyncClient | None = None
        self._consecutive_5xx = 0

    async def _ensure(self) -> httpx.AsyncClient:
        if self._client is None:
            transport_options = {}
            test_socket = os.getenv("CGR_TEST_UNIX_SOCKET", "")
            if test_socket:
                # The isolated TestFlight service has PrivateNetwork=yes. Its
                # dedicated Unix relay can only open TCP to official CGR:443;
                # HTTPX still performs the HTTPS hostname/certificate check.
                if (os.getenv("URTRUCK_ENV") != "test"
                    or os.getenv("ENV") != "test"
                    or test_socket != "/run/urtruck-test-cgr-20261220/cgr.sock"
                    or cgr_settings.base_url != "https://cgr.qoldau.kz"):
                    raise ValueError("Invalid isolated TEST CGR relay configuration")
                transport_options = {
                    "transport": httpx.AsyncHTTPTransport(uds=test_socket, verify=True),
                    "trust_env": False,
                }
            self._client = httpx.AsyncClient(
                base_url=cgr_settings.base_url,
                timeout=httpx.Timeout(
                    connect=10.0,
                    read=float(cgr_settings.request_timeout_sec),
                    write=10.0,
                    pool=10.0,
                ),
                headers={"User-Agent": cgr_settings.user_agent},
                follow_redirects=True,
                **transport_options,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def get(self, path: str, params: dict | None = None) -> httpx.Response:
        """GET к CGR с обработкой 429/403/5xx.

        Retry для 5xx — на стороне caller (через tenacity в сервисах).
        Здесь — только классификация ошибок в специфичные CGRException.
        """
        client = await self._ensure()
        try:
            r = await client.get(path, params=params)
        except httpx.RequestError as e:
            self._consecutive_5xx += 1
            if self._consecutive_5xx >= 5:
                logger.error("cgr: 5+ consecutive network errors — likely unavailable")
                raise CGRNotAvailableError(str(e)) from e
            raise CGRException(f"network error: {e}") from e

        if r.status_code == 429:
            retry_after = int(r.headers.get("Retry-After", "60"))
            logger.warning("cgr: 429 rate limit, sleeping %ds", retry_after)
            await asyncio.sleep(min(retry_after, 300))
            raise CGRRateLimitError(retry_after_sec=retry_after)

        if r.status_code == 403:
            logger.error("cgr: 403 Forbidden — IP blocked or anti-bot triggered")
            raise CGRForbiddenError(f"403 from {path}")

        if 500 <= r.status_code < 600:
            self._consecutive_5xx += 1
            if self._consecutive_5xx >= 5:
                raise CGRNotAvailableError(f"5xx repeated ({r.status_code})")
            raise CGRException(f"5xx from {path}: {r.status_code}")

        # success path
        self._consecutive_5xx = 0
        r.raise_for_status()
        return r

    # --- High-level helpers (Поток А, публичные реестры) ---
    async def fetch_checkpoint_list(
        self,
        country_code: str | None = None,
        page: int = 1,
    ) -> str:
        """Справочник погранпереходов /ru/registry/checkpoint/list (HTML).

        CGR paginates the directory (currently 4 pages / 51 records), so callers
        must explicitly walk ``p`` until no new checkpoint rows appear.

        ``country_code`` is the optional ``flBorderCountry`` reference value
        (x045=China, x181=Russia, x225=Uzbekistan, x109=Kyrgyzstan,
        x210=Turkmenistan).  The authoritative full-catalogue seed intentionally
        does not depend on those filters; it reads the country shown on each
        checkpoint card instead.
        """
        params: dict[str, Any] = {"p": max(1, int(page))}
        if country_code:
            params["flBorderCountry"] = country_code
        r = await self.get("/ru/registry/checkpoint/list", params=params)
        return r.text

    async def fetch_public_list(self, status: str | None = None, page: int = 1) -> str:
        """Страница реестра очереди /ru/registry/public-list (HTML).

        status — значение фильтра flStatus (напр. 'Pending' = «В очереди»).
        """
        params: dict = {"p": page}
        if status:
            params["flStatus"] = status
        r = await self.get("/ru/registry/public-list", params=params)
        return r.text

    async def fetch_scoreboard(self) -> str:
        """Сырьё для табло = страница реестра, отфильтрованная по «В очереди».

        Раньше дёргали /ru/registry/scoreboard (там — список броней одного
        маршрута, не агрегат). Реальную загруженность собираем агрегацией
        public-list?flStatus=Pending (см. scoreboard_service).
        """
        return await self.fetch_public_list(status="Pending", page=1)

    async def fetch_booking_lookup(
        self, plate: str, date_from: str, date_to: str, page: int = 1,
    ) -> str:
        """Одна страница реестра с явным госномером и диапазоном дат."""
        r = await self.get("/ru/registry/public-list", params={
            "flTruckNumber": plate,
            "flDate_from": date_from,
            "flDate_to": date_to,
            "p": max(1, int(page)),
        })
        return r.text

    async def fetch_blocklist_page(self, page: int = 1) -> str | dict:
        # TODO: после разведки 1.4 — заменить на реальную пагинацию
        r = await self.get("/ru/information/blocked-users", params={"page": page})
        ct = r.headers.get("content-type", "")
        return r.json() if "json" in ct else r.text


# Singleton — main.py закрывает на shutdown.
cgr_client = CGRClient()
