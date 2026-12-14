"""Read-only backup from Travel DB. Output is intentionally public."""
import json
from datetime import datetime, timezone
import os
from pathlib import Path
import requests
from travel_settings import SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, TRAVEL_LOG_TABLE, TRAVEL_LOG_COLUMNS

def backup():
    email = os.environ["TRAVEL_BACKUP_EMAIL"]
    password = os.environ["TRAVEL_BACKUP_PASSWORD"]
    if not email or not password:
        raise RuntimeError("Backup credentials missing")
    response = requests.post(
        SUPABASE_URL + "/auth/v1/token?grant_type=password",
        headers={"apikey": SUPABASE_PUBLISHABLE_KEY},
        json={"email": email, "password": password},
        timeout=30,
    )
    response.raise_for_status()
    token = response.json()["access_token"]
    headers = {"apikey": SUPABASE_PUBLISHABLE_KEY, "Authorization": "Bearer " + token,
               "Prefer": "count=exact"}
    data = []
    expected = None
    while True:
        response = requests.get(
            SUPABASE_URL + "/rest/v1/" + TRAVEL_LOG_TABLE,
            headers=headers,
            params={"select": TRAVEL_LOG_COLUMNS, "order": "id.asc",
                    "limit": 500, "offset": len(data)},
            timeout=60,
        )
        response.raise_for_status()
        page = response.json()
        total = int(response.headers["Content-Range"].split("/")[-1])
        if expected is None:
            expected = total
        if total != expected or not isinstance(page, list):
            raise RuntimeError("Dataset changed or invalid response")
        if not page:
            break
        data.extend(page)
        if len(data) >= expected:
            break
    if not data or len(data) != expected or len({row["id"] for row in data}) != expected:
        raise RuntimeError("Refusing empty or incomplete backup")
    directory = Path("backups")
    directory.mkdir(exist_ok=True)
    latest = max(directory.glob("travel_log_*.json"), default=None)
    if latest is not None:
        try:
            previous = json.loads(latest.read_text(encoding="utf-8"))
        except ValueError:
            previous = None
        if previous == data:
            print(f"Verified {len(data)} records. Backup content unchanged.")
            return

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    path = directory / f"travel_log_{stamp}.json"
    temporary = path.with_suffix(".tmp")
    try:
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Verified {len(data)} records")

if __name__ == "__main__":
    backup()
