"""Read-only backup from Travel DB. Output is intentionally public."""
import json
from datetime import datetime, timezone
import os
from pathlib import Path
import requests

URL = "https://fzhwircbxlawfhjxeupa.supabase.co"
PUBLIC_KEY = "sb_publishable_IaJxwCHvTqPTHvzBhApEgg_F4lMlK70"
TABLE = "travel_logs"

def backup():
    email = os.environ["TRAVEL_BACKUP_EMAIL"]
    password = os.environ["TRAVEL_BACKUP_PASSWORD"]
    if not email or not password:
        raise RuntimeError("Backup credentials missing")
    response = requests.post(
        URL + "/auth/v1/token?grant_type=password",
        headers={"apikey": PUBLIC_KEY},
        json={"email": email, "password": password},
        timeout=30,
    )
    response.raise_for_status()
    token = response.json()["access_token"]
    headers = {"apikey": PUBLIC_KEY, "Authorization": "Bearer " + token,
               "Prefer": "count=exact"}
    data = []
    expected = None
    while True:
        response = requests.get(
            URL + "/rest/v1/" + TABLE,
            headers=headers,
            params={"select": "*", "order": "id.asc", "limit": 500, "offset": len(data)},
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
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    path = directory / f"travel_log_{stamp}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Verified {len(data)} records")

if __name__ == "__main__":
    backup()
