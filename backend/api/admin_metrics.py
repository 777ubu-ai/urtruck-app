"""Read-only operational metrics for the control center."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from fastapi import Depends
from api.admin import check_admin
from database.db import get_conn
from services import activity_metrics
from api.admin_clients import router

@router.get("/metrics")
def metrics(_admin=Depends(check_admin)):
    today = datetime.now(ZoneInfo("Asia/Almaty")).date()
    start = datetime.combine(today, datetime.min.time(), ZoneInfo("Asia/Almaty")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with get_conn() as c:
        counts = {}
        counts["accounts"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client')").fetchone()[0]
        counts["onboarded"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client') AND basic_onboarding_completed=1").fetchone()[0]
        counts["incomplete"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client') AND coalesce(basic_onboarding_completed,0)=0").fetchone()[0]
        counts["review"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client') AND (manual_review_required=1 OR status IN ('under_review','manual_review'))").fetchone()[0]
        counts["pending_accounts"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client') AND status='pending'").fetchone()[0]
        counts["guest_unverified"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role='guest' AND coalesce(verification_level,0)=0").fetchone()[0]
        counts["guest_verified"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role='guest' AND verification_level>=1").fetchone()[0]
        for table, owner, role, key in [('cargos','owner_id','client','cargo'),('trips','driver_id','driver','trip')]:
            n, owners = c.execute(f"SELECT count(*),count(DISTINCT t.{owner}) FROM {table} t JOIN drivers_registration r ON r.id=t.{owner} WHERE r.role=?", (role,)).fetchone()
            counts[key+'_listings'] = n
            counts[key+'_owners'] = owners
        counts["new_records_today"] = c.execute("SELECT count(*) FROM drivers_registration WHERE role IN ('driver','client') AND datetime(created_at)>=?",(start,)).fetchone()[0]
    return {"day":today.isoformat(),"counts":counts,"activity":activity_metrics.snapshot()}
