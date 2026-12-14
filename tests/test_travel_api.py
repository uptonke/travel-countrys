import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi.testclient import TestClient

os.environ.setdefault("TRAVEL_GEOCODE_CACHE", ":memory:")

import backup
import main


class TravelAPITest(unittest.TestCase):
    logs = {"logs": [{"country": "Japan", "region": "Tokyo", "ranking": 1, "days": 3}]}
    session_headers = {"Authorization": "Bearer test-session"}

    def setUp(self):
        self.http = TestClient(main.app)
        self.addCleanup(self.http.close)
        self.generate = AsyncMock(return_value=SimpleNamespace(text=json.dumps({
            "analysis": "Sample analysis", "recommend_country": "Spain",
            "recommend_city": "Madrid", "reason": "Sample reason",
        })))
        self.session = AsyncMock()
        self.session.get.return_value = self.response(200, {"id": "test-account"})
        self.session.head.return_value = self.response(200, headers={"Content-Range": "0-0/2"})
        self.auth_transport = AsyncMock()
        self.auth_transport.__aenter__.return_value = self.session
        self.auth_client = Mock(return_value=self.auth_transport)
        self.enterContext(patch.object(main.httpx, "AsyncClient", self.auth_client))
        self.enterContext(patch.object(main, "client", SimpleNamespace(
            aio=SimpleNamespace(models=SimpleNamespace(generate_content=self.generate))
        )))
        self.enterContext(patch.object(main, "next_recommendation", 0.0))

    @staticmethod
    def response(status, body=None, headers=None):
        return httpx.Response(status, json=body, headers=headers, request=httpx.Request("GET", "https://example.invalid"))

    def test_ai_requires_a_session(self):
        response = self.http.post("/api/recommend", json=self.logs)
        self.assertEqual(response.status_code, 401)
        self.auth_client.assert_not_called()
        self.generate.assert_not_awaited()

    def test_ai_requires_read_access_to_travel_logs(self):
        self.session.head.return_value = self.response(200, headers={"Content-Range": "*/0"})
        response = self.http.post("/api/recommend", json=self.logs, headers=self.session_headers)
        self.assertEqual(response.status_code, 403)
        self.generate.assert_not_awaited()

    def test_authorized_ai_request_and_rate_limit(self):
        response = self.http.post("/api/recommend", json=self.logs, headers=self.session_headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["recommend_city"], "Madrid")
        self.assertTrue(self.session.get.call_args.args[0].endswith("/auth/v1/user"))
        self.assertTrue(self.session.head.call_args.args[0].endswith("/rest/v1/travel_logs"))
        again = self.http.post("/api/recommend", json=self.logs, headers=self.session_headers)
        self.assertEqual(again.status_code, 429)
        self.generate.assert_awaited_once()

    def test_ai_validates_body_and_size_before_calling_provider(self):
        invalid = self.http.post("/api/recommend", json={"logs": []}, headers=self.session_headers)
        self.assertEqual(invalid.status_code, 422)
        large = self.http.post(
            "/api/recommend", content=b" " * (main.MAX_RECOMMEND_BYTES + 1),
            headers=self.session_headers,
        )
        self.assertEqual(large.status_code, 413)
        self.generate.assert_not_awaited()

    def test_duplicate_city_search_uses_the_geocode_cache(self):
        self.session.get.return_value = self.response(200, [{"name": "Kyoto"}])
        params = {"q": "Kyoto"}
        first = self.http.get("/api/search", params=params)
        second = self.http.get("/api/search", params=params)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.json(), first.json())
        self.session.get.assert_awaited_once()


class BackupTest(unittest.TestCase):
    def test_unchanged_snapshot_is_reused_and_changes_are_written(self):
        records = [{"id": 42, "country": "Japan", "date_start": "2026-01-20"}]
        fake_auth = Mock()
        fake_auth.json.return_value = {"access_token": "test-session"}
        fake_page = Mock()
        fake_page.json.return_value = records
        fake_page.headers = {"Content-Range": "0-0/1"}
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            previous = directory / "travel_log_20000101.json"
            previous.write_text(json.dumps(records), encoding="utf-8")
            with (
                patch.dict(os.environ, {"TRAVEL_BACKUP_EMAIL": "test@example.invalid", "TRAVEL_BACKUP_PASSWORD": "test"}),
                patch.object(backup, "Path", return_value=directory),
                patch.object(backup.requests, "post", return_value=fake_auth),
                patch.object(backup.requests, "get", return_value=fake_page) as download,
                redirect_stdout(io.StringIO()),
            ):
                backup.backup()
                self.assertEqual(list(directory.glob("*.json")), [previous])
                self.assertEqual(download.call_args.kwargs["params"]["select"], backup.TRAVEL_LOG_COLUMNS)

                fake_page.json.return_value = [{**records[0], "date_start": "2026-01-21"}]
                backup.backup()
                snapshots = sorted(directory.glob("*.json"))
                self.assertEqual(len(snapshots), 2)
                self.assertEqual(json.loads(snapshots[-1].read_text())[0]["date_start"], "2026-01-21")


if __name__ == "__main__":
    unittest.main()
