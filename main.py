import asyncio
import logging
import os
import json
import sqlite3
from time import monotonic
from urllib.parse import urlencode

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, ValidationError
from google import genai
from travel_settings import SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, TRAVEL_LOG_TABLE

app = FastAPI()
logger = logging.getLogger(__name__)
bearer_auth = HTTPBearer(auto_error=False)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

API_KEY = os.environ.get("GEMINI_API_KEY")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
client = genai.Client(api_key=API_KEY) if API_KEY else None

NOMINATIM_BASE_URL = os.environ.get(
    "NOMINATIM_SEARCH_URL", "https://nominatim.openstreetmap.org/search"
)
NOMINATIM_USER_AGENT = os.environ.get(
    "NOMINATIM_USER_AGENT", "StrategicTravelCommand/1.0 (uptonke7@gmail.com)"
)
MAX_RECOMMEND_BYTES = 128 * 1024
RECOMMEND_COOLDOWN = 30
next_recommendation = 0.0
next_geocode = 0.0
geocode_lock = asyncio.Lock()
COUNTRY_CODE_MAP = {
    "china": "cn",
    "prc": "cn",
    "中國": "cn",
    "中国": "cn",
    "taiwan": "tw",
    "roc": "tw",
    "台灣": "tw",
    "臺灣": "tw",
    "japan": "jp",
    "thailand": "th",
    "singapore": "sg",
    "malaysia": "my",
    "united states": "us",
    "united states of america": "us",
    "usa": "us",
    "uk": "gb",
    "united kingdom": "gb",
    "france": "fr",
    "germany": "de",
    "italy": "it",
    "spain": "es",
    "netherlands": "nl",
    "portugal": "pt",
    "united arab emirates": "ae",
    "uae": "ae",
}

class TravelLog(BaseModel):
    country: str = Field(min_length=1, max_length=120)
    region: str = Field(min_length=1, max_length=120)
    ranking: int = Field(ge=1, le=9007199254740991)
    days: int = Field(ge=1, le=37000)

class RecommendRequest(BaseModel):
    logs: list[TravelLog] = Field(min_length=1, max_length=250)

class RecommendResponse(BaseModel):
    analysis: str = Field(min_length=1, max_length=500)
    recommend_country: str = Field(min_length=1, max_length=120)
    recommend_city: str = Field(min_length=1, max_length=120)
    reason: str = Field(min_length=1, max_length=500)

conn = sqlite3.connect(os.environ.get("TRAVEL_GEOCODE_CACHE", "geocode_cache.db"), check_same_thread=False)
conn.execute('CREATE TABLE IF NOT EXISTS cache (query_url TEXT PRIMARY KEY, response_json TEXT)')
conn.commit()

def normalize_text(value: str) -> str:
    return (value or "").strip()

def get_country_code(country: str) -> str | None:
    return COUNTRY_CODE_MAP.get(normalize_text(country).lower())

def build_nominatim_url(params: dict) -> str:
    base_params = {
        "format": "json",
        "addressdetails": 1,
        "limit": 5,
        "polygon_geojson": 1,
        "polygon_threshold": 0.005,
    }
    base_params.update({k: v for k, v in params.items() if v not in (None, "")})
    return f"{NOMINATIM_BASE_URL}?{urlencode(base_params)}"

async def fetch_from_nominatim(url: str):
    global next_geocode
    cached_data = conn.execute('SELECT response_json FROM cache WHERE query_url = ?', (url,)).fetchone()
    if cached_data:
        return json.loads(cached_data[0])

    if geocode_lock.locked():
        raise HTTPException(status_code=429, detail="Location lookup is busy", headers={"Retry-After": "2"})

    async with geocode_lock:
        await asyncio.sleep(max(next_geocode - monotonic(), 0))
        next_geocode = monotonic() + 1
        try:
            async with httpx.AsyncClient(timeout=8.0) as session:
                response = await session.get(url, headers={
                    "User-Agent": NOMINATIM_USER_AGENT,
                    "Accept-Language": "en,zh-TW;q=0.8,zh;q=0.7",
                })
            response.raise_for_status()
            data = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise HTTPException(status_code=502, detail="Location lookup unavailable") from error
        if not isinstance(data, list):
            raise HTTPException(status_code=502, detail="Invalid location lookup response")
        conn.execute(
            'INSERT OR REPLACE INTO cache (query_url, response_json) VALUES (?, ?)',
            (url, json.dumps(data, ensure_ascii=False))
        )
        conn.commit()
        return data

def sort_geocode_results(results: list[dict], region: str) -> list[dict]:
    region_lower = normalize_text(region).lower()

    def score(item: dict) -> int:
        score_value = 0
        name = normalize_text(item.get("name") or item.get("display_name")).lower()
        geojson = item.get("geojson") or {}
        if region_lower and region_lower in name:
            score_value += 4
        if geojson.get("type") in {"Polygon", "MultiPolygon"}:
            score_value += 3
        if item.get("class") == "boundary" or item.get("type") in {"administrative", "city", "municipality"}:
            score_value += 2
        if item.get("lat") and item.get("lon"):
            score_value += 1
        return score_value

    return sorted(results, key=score, reverse=True)

async def query_location_candidates(region: str, country: str) -> list[dict]:
    region = normalize_text(region)
    country = normalize_text(country)
    country_code = get_country_code(country)

    query_variants = [
        {"city": region, "country": country, "countrycodes": country_code},
        {"q": f"{region}, {country}" if country else region, "countrycodes": country_code},
        {"q": f"{region} city, {country}" if country else f"{region} city", "countrycodes": country_code},
    ]

    seen_urls = set()
    for params in query_variants:
        url = build_nominatim_url(params)
        if url in seen_urls:
            continue
        seen_urls.add(url)
        data = await fetch_from_nominatim(url)
        if data:
            return sort_geocode_results(data, region)
    return []

async def require_travel_reader(credentials: HTTPAuthorizationCredentials | None = Depends(bearer_auth)):
    if credentials is None or len(credentials.credentials) > 4096:
        raise HTTPException(status_code=401, detail="Sign in required")
    headers = {
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": f"Bearer {credentials.credentials}",
    }
    try:
        async with httpx.AsyncClient(timeout=5.0) as session:
            user = await session.get(f"{SUPABASE_URL}/auth/v1/user", headers=headers)
            if user.status_code in (400, 401, 403):
                raise HTTPException(status_code=401, detail="Session expired or invalid")
            user.raise_for_status()
            identity = user.json()
            if not identity.get("id") or identity.get("is_anonymous"):
                raise HTTPException(status_code=403, detail="Travel account required")
            access = await session.head(
                f"{SUPABASE_URL}/rest/v1/{TRAVEL_LOG_TABLE}",
                headers={**headers, "Prefer": "count=exact"},
                params={"select": "id", "limit": 1},
            )
            if access.status_code in (401, 403):
                raise HTTPException(status_code=403, detail="Travel access required")
            access.raise_for_status()
            if int(access.headers.get("content-range", "*/0").rsplit("/", 1)[-1]) < 1:
                raise HTTPException(status_code=403, detail="Travel access required")
    except (httpx.HTTPError, ValueError) as error:
        raise HTTPException(status_code=503, detail="Travel sign-in check unavailable") from error

@app.post("/api/recommend", response_model=RecommendResponse, dependencies=[Depends(require_travel_reader)])
async def get_ai_recommendation(request: Request):
    global next_recommendation
    if client is None:
        raise HTTPException(status_code=503, detail="AI service unavailable")

    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_RECOMMEND_BYTES:
            raise HTTPException(status_code=413, detail="Trip data is too large")
        body.extend(chunk)
    try:
        data = RecommendRequest.model_validate_json(body)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="Invalid trip data") from error

    now = monotonic()
    if now < next_recommendation:
        raise HTTPException(status_code=429, detail="AI rate limit", headers={"Retry-After": str(RECOMMEND_COOLDOWN)})
    next_recommendation = now + RECOMMEND_COOLDOWN

    history_text = "\n".join([f"- 國家:{log.country}, 據點:{log.region}, 停留:{log.days}天, 排名:No.{log.ranking}" for log in data.logs])
    prompt = f"""你是一位全球戰略旅遊分析師。分析出征紀錄：\n{history_text}\n任務：\n1. 排名越小越喜歡。停留越長代表越深度。\n2. 總結偏好。\n3. 推薦「下一個最該去」的未造訪國家與城市。\n4. 給出精準理由。\n嚴格輸出 JSON：\n{{"analysis":"一句話總結","recommend_country":"國家","recommend_city":"城市","reason":"30字理由"}}"""

    try:
        response = await asyncio.wait_for(
            client.aio.models.generate_content(
                model=GEMINI_MODEL, contents=prompt,
                config=genai.types.GenerateContentConfig(
                    response_mime_type="application/json", max_output_tokens=768
                ),
            ),
            timeout=25,
        )
        return RecommendResponse.model_validate_json(response.text or "")
    except Exception as error:
        logger.warning("Gemini recommendation failed (%s)", type(error).__name__)
        raise HTTPException(status_code=502, detail="AI response unavailable") from error

@app.get("/api/search")
async def search_location(q: str = Query(..., min_length=2, max_length=120),
                          country: str = Query("", max_length=120)):
    q = normalize_text(q)
    if len(q) < 2:
        raise HTTPException(status_code=422, detail="Enter a place name")
    if country.strip():
        return await query_location_candidates(q, country)
    url = build_nominatim_url({"q": q, "limit": 5})
    return await fetch_from_nominatim(url)

@app.get("/api/boundary")
async def get_boundary(region: str = Query(..., min_length=1, max_length=120),
                       country: str = Query("", max_length=120)):
    if not normalize_text(region):
        raise HTTPException(status_code=422, detail="Enter a place name")
    return await query_location_candidates(region, country)
