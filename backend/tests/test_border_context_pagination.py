from api import borders


class _Cursor:
    def __init__(self, one=None, many=None):
        self._one = one
        self._many = many or []

    def fetchone(self):
        return self._one

    def fetchall(self):
        return self._many


class _ContextConnection:
    def __init__(self, deals, vehicles=None):
        self.deals = deals
        self.vehicles = vehicles or []
        self.queries = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, sql, params=()):
        self.queries.append((sql, params))
        if "FROM vehicles WHERE owner_user_id" in sql:
            return _Cursor(many=[vehicle for vehicle in self.vehicles if vehicle["owner_user_id"] == params[0]])
        if "FROM trips WHERE driver_id" in sql:
            return _Cursor()
        if sql.startswith("SELECT COUNT(*) FROM deals"):
            return _Cursor(one=(len(self.deals),))
        if sql.startswith("SELECT * FROM deals"):
            limit, offset = params[-2:]
            return _Cursor(many=self.deals[offset:offset + limit])
        if "FROM deal_locations" in sql:
            return _Cursor(one=None)
        if "SELECT full_name FROM drivers_registration" in sql:
            return _Cursor(one={"full_name": "Тестовый водитель"})
        raise AssertionError(f"unexpected query: {sql}")


def test_border_context_returns_exact_total_and_pages_past_thirty(monkeypatch):
    rows = [
        {
            "id": f"deal-{index:02}", "driver_id": "driver-a", "shipper_id": "shipper-a",
            "vehicle_id": f"vehicle-{index:02}", "status": "accepted",
            "from_city": "Алматы", "to_city": "Шымкент",
            "updated_at": f"2026-12-06T10:{index:02}:00", "created_at": f"2026-12-06T09:{index:02}:00",
        }
        for index in range(31)
    ]
    connection = _ContextConnection(rows)
    monkeypatch.setattr(borders, "get_conn", lambda: connection)
    monkeypatch.setattr(borders, "_context_vehicle", lambda *_args: None)

    user = {"id": "shipper-a", "role": "client"}
    first = borders.border_context(user=user, deals_limit=30, deals_offset=0)
    second = borders.border_context(user=user, deals_limit=30, deals_offset=first["deals_next_offset"])

    assert first["deals_total"] == 31
    assert len(first["deals"]) == 30
    assert first["deals_next_offset"] == 30
    assert len(second["deals"]) == 1
    assert second["deals"][0]["deal_id"] == "deal-30"
    assert second["deals_total"] == 31
    assert second["deals_next_offset"] is None
    assert len({row["deal_id"] for row in first["deals"] + second["deals"]}) == 31

    count_sql, count_params = next((sql, params) for sql, params in connection.queries if sql.startswith("SELECT COUNT(*) FROM deals"))
    assert "shipper_id = ?" in count_sql
    assert count_params[0] == "shipper-a"

def test_driver_context_after_switch_uses_session_role_and_owned_vehicles(monkeypatch):
    own = {"id": "vehicle-a", "owner_user_id": "account-a", "license_plate": "QA-A"}
    other = {"id": "vehicle-b", "owner_user_id": "account-b", "license_plate": "QA-B"}
    connection = _ContextConnection([], [own, other])
    monkeypatch.setattr(borders, "get_conn", lambda: connection)

    result = borders.border_context(
        user={"id": "account-a", "role": "client", "active_role": "driver"},
        deals_limit=30, deals_offset=0,
    )

    assert result["role"] == "driver"
    assert result["vehicles"] == [own]
    count_sql, count_params = next((sql, params) for sql, params in connection.queries if sql.startswith("SELECT COUNT(*) FROM deals"))
    assert "driver_id = ?" in count_sql
    assert count_params[0] == "account-a"
