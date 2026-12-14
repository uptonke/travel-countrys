const TRAVEL_LOG_COLUMNS = 'id,date_start,date_end,date_range,country,region,ranking,lat,lng,geojson';

function textValue(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function numericValue(value) {
    if (typeof value === 'number' || (typeof value === 'string' && value.trim())) {
        const number = Number(value);
        if (Number.isFinite(number)) return number;
    }
    return null;
}

function dateOnly(value) {
    const text = textValue(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
    const date = new Date(text);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(text) ? text : '';
}

function readTravelRow(row) {
    const ranking = numericValue(row.ranking ?? row.rating);
    return {
        id: numericValue(row.id),
        dateStart: textValue(row.date_start ?? row.dateStart),
        dateEnd: textValue(row.date_end ?? row.dateEnd),
        dateRange: textValue(row.date_range ?? row.dateRange),
        country: textValue(row.country),
        region: textValue(row.region),
        ranking: Number.isSafeInteger(ranking) && ranking > 0 ? ranking : null,
        lat: numericValue(row.lat),
        lng: numericValue(row.lng),
        geojson: row.geojson ?? null
    };
}

function hasCoordinates(place) {
    return Number.isFinite(place?.lat) && Math.abs(place.lat) <= 90
        && Number.isFinite(place?.lng) && Math.abs(place.lng) <= 180;
}

function validGeoJSON(geometry) {
    if (geometry === null) return true;
    if (!geometry || typeof geometry !== 'object') return false;

    const position = value => Array.isArray(value) && value.length >= 2
        && value.every(Number.isFinite) && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
    const listOf = (values, check, minimum = 1) =>
        Array.isArray(values) && values.length >= minimum && values.every(check);
    const line = value => listOf(value, position, 2);
    const polygon = value => listOf(value, ring => listOf(ring, position, 4)
        && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]);

    const { coordinates } = geometry;
    switch (geometry.type) {
        case 'Point': return position(coordinates);
        case 'MultiPoint': return listOf(coordinates, position);
        case 'LineString': return line(coordinates);
        case 'MultiLineString': return listOf(coordinates, line);
        case 'Polygon': return polygon(coordinates);
        case 'MultiPolygon': return listOf(coordinates, polygon);
        case 'GeometryCollection': return listOf(geometry.geometries, validGeoJSON, 0);
        default: return false;
    }
}

function readTravelBackup(rows) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('JSON 必須包含旅程紀錄陣列。');
    const ids = new Set();
    return rows.map((row, index) => {
        const invalid = message => new Error(`第 ${index + 1} 筆紀錄${message}`);
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid('應為物件。');
        const log = readTravelRow(row);
        if (!Number.isSafeInteger(log.id) || ids.has(log.id)) throw invalid('的 ID 無效或重複。');
        if (!log.country || !log.region) throw invalid('缺少國家或城市。');
        if ((log.dateStart && !dateOnly(log.dateStart)) || (log.dateEnd && !dateOnly(log.dateEnd))
            || (log.dateStart && log.dateEnd && log.dateEnd < log.dateStart)) {
            throw invalid('的日期無效。');
        }
        if ((row.ranking ?? row.rating) != null && (row.ranking ?? row.rating) !== '' && log.ranking === null) {
            throw invalid('的排名應為正整數。');
        }
        if (((row.lat != null && row.lat !== '') || (row.lng != null && row.lng !== '')) && !hasCoordinates(log)) {
            throw invalid('的座標無效。');
        }
        if (!validGeoJSON(log.geojson)) throw invalid('的地理邊界無效。');
        ids.add(log.id);
        return log;
    });
}

function writeTravelRow(log) {
    return {
        id: log.id,
        date_start: log.dateStart || null,
        date_end: log.dateEnd || null,
        date_range: log.dateRange || null,
        country: log.country,
        region: log.region,
        ranking: log.ranking === null ? null : String(log.ranking),
        lat: log.lat,
        lng: log.lng,
        geojson: log.geojson
    };
}

function generateTravelId() {
    const [high, low] = crypto.getRandomValues(new Uint32Array(2));
    return (0x100000 + (high & 0xfffff)) * 0x100000000 + low;
}

const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => HTML_ENTITIES[character]);
}
