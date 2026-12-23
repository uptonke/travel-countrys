// ==========================================
// 1. SUPABASE 初始化設定
// ==========================================
const supabaseUrl = 'https://fzhwircbxlawfhjxeupa.supabase.co';
const supabaseKey = 'sb_publishable_IaJxwCHvTqPTHvzBhApEgg_F4lMlK70';
const supabaseClient = supabase.createClient(supabaseUrl, supabaseKey);

// ==========================================
// 2. 核心變數
// ==========================================
const EARTH_LAND_AREA_KM2 = 148940000;
let currentMode = 'country';
let worldGeoJSON = null;
const countryAreaCache = new WeakMap();
let locations = [];
let editingId = null;
let loadingTravelLogs = false;

const REMOTE_API_BASE = 'https://travel-command-api.onrender.com';
const WORLD_BOUNDARIES_URL = 'https://raw.githubusercontent.com/datasets/geo-boundaries-world-110m/master/countries.geojson';

function getApiBase() {
    if (window.TRAVEL_API_BASE) return new URL(window.TRAVEL_API_BASE).origin;
    const { hostname, protocol, port, origin } = window.location;
    if (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
        return port === '8000' ? origin : `http://${hostname}:8000`;
    }
    return REMOTE_API_BASE;
}

async function fetchJSON(url, { signal, ...options } = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return await response.json();
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

function apiFetch(path, options = {}, { timeoutMs = 12000 } = {}) {
    return fetchJSON(`${getApiBase()}${path}`, options, timeoutMs);
}

async function readTravelLogs() {
    const logs = [];
    let count = null;
    let lastId = null;
    while (true) {
        const firstPage = lastId === null;
        let query = supabaseClient.from('travel_logs')
            .select(TRAVEL_LOG_COLUMNS, firstPage ? { count: 'exact' } : undefined)
            .order('id', { ascending: true })
            .limit(500);
        if (!firstPage) query = query.gt('id', lastId);
        const { data, error, count: total } = await query;
        if (error) throw error;
        if (!data?.length) return logs;
        logs.push(...data.map(readTravelRow));
        if (firstPage) count = total;
        if (count != null && logs.length >= count) return logs;
        lastId = data[data.length - 1].id;
    }
}

async function loadWorldBoundaries() {
    if (worldGeoJSON) return;
    try {
        const boundaries = await fetchJSON(WORLD_BOUNDARIES_URL);
        if (!Array.isArray(boundaries?.features) || !boundaries.features.length) throw new Error('Invalid country boundaries');
        worldGeoJSON = boundaries;
        document.getElementById('boundary-status').textContent = '';
        renderMapCountries(getFilteredLocations(), { drawLayer: currentMode === 'country' });
    } catch (error) {
        document.getElementById('boundary-status').textContent = '國界載入失敗，可切換據點或重新整理。';
        document.getElementById('explore-percent').textContent = '—';
        document.getElementById('explore-area').textContent = '國界資料暫時無法使用';
        console.warn('世界地圖載入失敗:', error);
    }
}

async function initApp() {
    if (loadingTravelLogs) return;
    loadingTravelLogs = true;
    const boundaries = loadWorldBoundaries();
    try {
        locations = await readTravelLogs();
        document.getElementById('records-status').textContent = '';
        renderAll();
    } catch (error) {
        document.getElementById('records-status').textContent = '紀錄讀取失敗，請重新整理。';
        console.error('Supabase 讀取失敗:', error);
        showToast('旅遊紀錄讀取失敗，請重新整理後再試。', 'error', 3600);
    } finally {
        loadingTravelLogs = false;
    }
    await boundaries;
}
// ==========================================
// 3. 輔助函數
// ==========================================
function extractYear(loc) {
    if (loc.dateStart && loc.dateStart.length >= 4) return loc.dateStart.substring(0, 4);
    if (loc.dateRange) { const match = loc.dateRange.match(/\d{4}/); if (match) return match[0]; }
    return null;
}
function calculateDays(start, end) {
    if (!start || !end) return 1;
    const s = new Date(start), e = new Date(end);
    if (isNaN(s) || isNaN(e)) return 1;
    return Math.ceil(Math.abs(e - s) / 86400000) + 1;
}
const continentMapping = {
    "Asia": ["japan","taiwan","thailand","malaysia","china","south korea","united arab emirates","singapore","vietnam","indonesia","philippines","india","hong kong","macau"],
    "Europe": ["united kingdom","france","germany","italy","spain","ukraine","netherlands","switzerland","sweden","austria","belgium","portugal","greece","russia"],
    "Americas": ["united states of america","united states","canada","mexico","brazil","argentina","peru","chile"],
    "Oceania": ["australia","new zealand","fiji"],
    "Africa": ["egypt","south africa","morocco","kenya","nigeria"]
};
const countryAliasMap = { "us":"United States of America","usa":"United States of America","uk":"United Kingdom","prc":"China","roc":"Taiwan","ua":"Ukraine" };
const continentLabelMap = {
    Asia: '亞洲',
    Europe: '歐洲',
    Americas: '美洲',
    Oceania: '大洋洲',
    Africa: '非洲',
    Other: '其他'
};
function getContinentLabel(continent) {
    return continentLabelMap[continent] || continent || '全部';
}
const flagCodeMap = {
    "japan":"jp","taiwan":"tw","united kingdom":"gb","united states of america":"us","united states":"us",
    "thailand":"th","malaysia":"my","china":"cn","south korea":"kr","france":"fr","germany":"de","italy":"it",
    "spain":"es","indonesia":"id","vietnam":"vn","singapore":"sg","australia":"au","switzerland":"ch",
    "hong kong":"hk","macau":"mo","philippines":"ph","india":"in","united arab emirates":"ae","ukraine":"ua",
    "netherlands":"nl","sweden":"se","austria":"at","belgium":"be","portugal":"pt","greece":"gr","russia":"ru",
    "canada":"ca","mexico":"mx","brazil":"br","argentina":"ar","peru":"pe","chile":"cl","new zealand":"nz",
    "fiji":"fj","egypt":"eg","south africa":"za","morocco":"ma","kenya":"ke","nigeria":"ng","colombia":"co"
};
function standardizeCountry(input) {
    const text = textValue(input);
    const key = text.toLowerCase();
    return Object.hasOwn(countryAliasMap, key) ? countryAliasMap[key] : text;
}
function formatPlaceName(text) {
    const raw = (text || '').trim();
    if (!raw) return '';

    const lower = raw.toLowerCase();

    const specialMap = {
        'uk': 'UK',
        'usa': 'USA',
        'uae': 'UAE',
        'hong kong': 'Hong Kong',
        'hong kong sar': 'Hong Kong SAR',
        'macau': 'Macau',
        'new york': 'New York',
        'los angeles': 'Los Angeles',
        'las vegas': 'Las Vegas',
        'united kingdom': 'United Kingdom',
        'united states of america': 'United States of America',
        'south korea': 'South Korea',
        'taipei': 'Taipei',
        'tokyo': 'Tokyo',
        'osaka': 'Osaka',
        'kyoto': 'Kyoto',
        'london': 'London',
        'paris': 'Paris',
        'bangkok': 'Bangkok',
        'beijing': 'Beijing',
        'tianjin': 'Tianjin'
    };

    if (Object.hasOwn(specialMap, lower)) return specialMap[lower];

    return lower.replace(/\b\w/g, c => c.toUpperCase());
}
function buildRegionPopup(loc, days) {
    return `<strong>${getFlag(loc.country)} ${escapeHTML(formatPlaceName(loc.region))}</strong><br>${escapeHTML(formatPlaceName(loc.country))}<br>${UI_TEXT.popup.vibeRank}: No.${escapeHTML(loc.ranking)}<br>${UI_TEXT.popup.stayDays}: ${days} 天`;
}

function buildTimelinePopup(loc) {
    return `<strong>${getFlag(loc.country)} ${escapeHTML(formatPlaceName(loc.region))}</strong><br>${escapeHTML(formatPlaceName(loc.country))}<br>${UI_TEXT.popup.date} ${escapeHTML(buildDateRangeLabel(loc))}`;
}

function buildLogItemHTML(loc, days) {
    return `
        <div class="log-item-main">
            <div class="log-item-info">
                <div class="log-item-place">${getFlag(loc.country)} ${escapeHTML(formatPlaceName(loc.region))}</div>
                <div class="log-item-meta">${escapeHTML(formatPlaceName(loc.country))} · ${days} 天</div>
                <div class="log-date">${UI_TEXT.popup.date} ${escapeHTML(loc.dateRange || UI_TEXT.log.noRecord)}</div>
            </div>
            <div class="log-item-side">
                <span class="log-rank-pill">#${escapeHTML(loc.ranking)}</span>
                <span class="log-chevron">›</span>
            </div>
        </div>
        <div class="action-group">
            <button class="action-btn edit-btn" data-action="edit" data-id="${loc.id}">${UI_TEXT.log.edit}</button>
            <button class="action-btn delete-btn" data-action="delete" data-id="${loc.id}">${UI_TEXT.log.delete}</button>
        </div>
    `;
}
const UI_TEXT = {
    popup: {
        vibeRank: 'Vibe 排名',
        stayDays: '停留',
        date: '日期'
    },
    log: {
        noRecord: '未紀錄',
        edit: '編輯',
        delete: '刪除'
    },
    summary: {
        stay: '停留',
        avgRank: '排名均值',
        cityCountSuffix: '座城市'
    },
    buttons: {
        submitCreate: '新增旅程',
        submitEdit: '儲存變更',
        submitLoading: '搜尋地點中…',
        importIdle: '匯入 JSON',
        importLoading: '匯入中…',
        timelineIdle: '▶ 軌跡推演',
        timelineLoading: '推演中…',
        aiLoading: '分析偏好中…'
    },
    modal: {
        aiTitle: 'AI 旅行建議',
        aiClose: '關閉',
        confirmDeleteTitle: '刪除這筆旅遊紀錄？',
        confirmDeleteMessage: '刪除後不會自動復原。',
        confirmDeleteYes: '確認刪除',
        confirmDeleteNo: '先不要'
    },
    toast: {
        geoNotFound: '找不到地理資料，請確認拼寫是否正確。',
        noExportData: '尚未有任何旅遊紀錄可匯出。',
        noTimelineData: '沒有包含日期的旅遊紀錄可推演。',
        timelineDone: '軌跡推演已完成。',
        aiNoData: '請先輸入旅遊紀錄，AI 才能進行偏好分析。',
        aiUnavailable: '無法連線到 AI 服務，伺服器可能正在喚醒中，稍後再試。',
        importFormatError: 'JSON 格式有誤，必須是陣列格式。',
        importParseError: '檔案解析失敗。',
        deleteDone: '已刪除這筆旅遊紀錄。'
    },
    ai: {
        header: 'AI 旅行建議',
        analysis: '偏好解析：',
        target: '建議地點：',
        reason: '推薦理由：'
    }
};
function formatDisplayDate(dateStr) {
    if (!dateStr) return '未紀錄';
    return dateOnly(dateStr).replaceAll('-', '/') || dateStr;
}

function buildDateRangeLabel(loc) {
    if (loc?.dateStart && loc?.dateEnd) {
        return `${formatDisplayDate(loc.dateStart)} – ${formatDisplayDate(loc.dateEnd)}`;
    }
    if (loc?.dateRange) return loc.dateRange;
    if (loc?.dateStart) return formatDisplayDate(loc.dateStart);
    return '未紀錄';
}

function buildSummaryCardHTML(countryName, stat, cityCnt) {
    const avgRank = (stat.totalRank / stat.visits).toFixed(1);

    return `
        <article class="summary-card" data-open-country-detail="${escapeHTML(countryName)}" tabindex="0" role="button" aria-label="查看 ${escapeHTML(formatPlaceName(countryName))} 詳情">
            <div class="summary-card-top">
                <div class="summary-card-name">${getFlag(countryName)} ${escapeHTML(formatPlaceName(countryName))}</div>
                <div class="summary-card-pill">${stat.totalDays} 天</div>
            </div>
            <div class="summary-card-meta">${cityCnt} ${UI_TEXT.summary.cityCountSuffix} · ${UI_TEXT.summary.avgRank} ${avgRank}</div>
        </article>
    `;
}

function buildCountrySummaryHeroHTML(countryName, stat, cityCount, totalDaysAll) {
    const avgRank = (stat.totalRank / stat.visits).toFixed(1);
    const share = totalDaysAll > 0 ? ((stat.totalDays / totalDaysAll) * 100).toFixed(0) : '0';

    return `
        <article class="country-hero-card" data-open-country-detail="${escapeHTML(countryName)}" tabindex="0" role="button" aria-label="查看 ${escapeHTML(formatPlaceName(countryName))} 國家摘要">
            <div class="country-hero-copy">
                <div class="country-hero-kicker">Primary Destination</div>
                <div class="country-hero-name">${getFlag(countryName)} ${escapeHTML(formatPlaceName(countryName))}</div>
                <div class="country-hero-meta">${cityCount} ${UI_TEXT.summary.cityCountSuffix} · 平均排名 ${avgRank}</div>
            </div>
            <div class="country-hero-stats">
                <div class="country-hero-stat">
                    <span>停留</span>
                    <strong>${stat.totalDays} 天</strong>
                </div>
                <div class="country-hero-stat">
                    <span>占比</span>
                    <strong>${share}%</strong>
                </div>
                <div class="country-hero-stat">
                    <span>造訪</span>
                    <strong>${stat.visits} 次</strong>
                </div>
            </div>
        </article>
    `;
}


function getCountryLocations(countryName) {
    return getFilteredLocations().filter(loc => formatPlaceName(loc.country || '') === formatPlaceName(countryName || ''));
}

function mapMotion() {
    return { animate: !document.body.classList.contains('reduced-motion'), duration: 1.1 };
}

function focusMapOnLocation(loc) {
    if (!hasCoordinates(loc)) return;
    switchMode('region');
    mapMain.addLayer(regionLayerGroup);
    mapMain.flyTo([loc.lat, loc.lng], 6, mapMotion());
}

function focusMapOnCountry(countryName) {
    const matching = getCountryLocations(countryName).filter(hasCoordinates);
    if (!matching.length) return;

    switchMode('region');
    mapMain.addLayer(regionLayerGroup);

    if (matching.length === 1) {
        mapMain.flyTo([matching[0].lat, matching[0].lng], 5, mapMotion());
        return;
    }

    const bounds = L.latLngBounds(matching.map(loc => [loc.lat, loc.lng]));
    mapMain.fitBounds(bounds.pad(0.32), mapMotion());
}

function buildLogDetailHTML(loc) {
    const days = calculateDays(loc.dateStart, loc.dateEnd);
    const continent = getContinentLabel(getContinent(loc.country));
    const hasBoundary = Boolean(loc.geojson && (loc.geojson.type === 'Polygon' || loc.geojson.type === 'MultiPolygon'));

    return `
        <section class="detail-hero">
            <div class="detail-hero-topline">
                <div>
                    <div class="detail-hero-title">${getFlag(loc.country)} ${escapeHTML(formatPlaceName(loc.region))}</div>
                    <div class="detail-hero-subtitle">${escapeHTML(formatPlaceName(loc.country))} · ${escapeHTML(buildDateRangeLabel(loc))}</div>
                </div>
                <div class="detail-rank-badge">Vibe #${escapeHTML(loc.ranking || '—')}</div>
            </div>
            <div class="detail-chip-row">
                <span class="detail-chip">停留 ${days} 天</span>
                <span class="detail-chip">${continent}</span>
                <span class="detail-chip">${hasBoundary ? '區域邊界' : '座標點位'}</span>
            </div>
            <div class="detail-actions">
                <button type="button" class="drawer-action-btn drawer-action-btn--primary" data-detail-action="focus-log" data-id="${loc.id}">在地圖查看</button>
                <button type="button" class="drawer-action-btn" data-detail-action="edit-log" data-id="${loc.id}">編輯這筆</button>
                <button type="button" class="drawer-action-btn drawer-action-btn--danger" data-detail-action="delete-log" data-id="${loc.id}">刪除</button>
            </div>
        </section>

        <section class="detail-section">
            <div class="detail-section-head">
                <div class="detail-section-title">旅程資訊</div>
            </div>
            <div class="detail-meta-list">
                <div class="detail-meta-row"><span class="detail-meta-label">日期</span><span class="detail-meta-value">${escapeHTML(buildDateRangeLabel(loc))}</span></div>
                <div class="detail-meta-row"><span class="detail-meta-label">國家 / 城市</span><span class="detail-meta-value">${escapeHTML(formatPlaceName(loc.country))} · ${escapeHTML(formatPlaceName(loc.region))}</span></div>
                <div class="detail-meta-row"><span class="detail-meta-label">座標</span><span class="detail-meta-value">${loc.lat?.toFixed(4) ?? '—'}, ${loc.lng?.toFixed(4) ?? '—'}</span></div>
                <div class="detail-meta-row"><span class="detail-meta-label">資料型態</span><span class="detail-meta-value">${hasBoundary ? '行政區域邊界' : '單一座標點位'}</span></div>
            </div>
        </section>
    `;
}

function buildCountryDetailHTML(countryName) {
    const countryLocs = getCountryLocations(countryName);
    const sortedByDate = [...countryLocs].sort((a, b) => {
        const ta = a.dateStart ? new Date(a.dateStart).getTime() : a.id;
        const tb = b.dateStart ? new Date(b.dateStart).getTime() : b.id;
        return tb - ta;
    });

    if (!countryLocs.length) {
        return '<div class="drawer-empty-state">找不到這個國家的旅程資料。</div>';
    }

    const totalDays = countryLocs.reduce((sum, loc) => sum + calculateDays(loc.dateStart, loc.dateEnd), 0);
    const avgRank = (countryLocs.reduce((sum, loc) => sum + (parseInt(loc.ranking) || 0), 0) / countryLocs.length).toFixed(1);
    const uniqueCities = new Map();
    const yearSet = new Set();

    countryLocs.forEach(loc => {
        const key = formatPlaceName(loc.region || '未知地點');
        const days = calculateDays(loc.dateStart, loc.dateEnd);
        const prev = uniqueCities.get(key) || { visits: 0, days: 0, bestRank: Infinity };
        uniqueCities.set(key, {
            visits: prev.visits + 1,
            days: prev.days + days,
            bestRank: Math.min(prev.bestRank, parseInt(loc.ranking) || Infinity)
        });
        const year = extractYear(loc);
        if (year) yearSet.add(year);
    });

    const cityEntries = [...uniqueCities.entries()]
        .sort((a, b) => b[1].days - a[1].days || a[1].bestRank - b[1].bestRank)
        .slice(0, 6);

    const years = [...yearSet].sort();
    const yearsLabel = years.length ? `${years[0]}${years.length > 1 ? ` – ${years[years.length - 1]}` : ''}` : '未紀錄';

    const tripRows = sortedByDate.map(loc => {
        const days = calculateDays(loc.dateStart, loc.dateEnd);
        return `
            <button type="button" class="drawer-trip-row" data-detail-action="open-log" data-id="${loc.id}">
                <div class="drawer-trip-main">
                    <div class="drawer-trip-place">${escapeHTML(formatPlaceName(loc.region))}</div>
                    <div class="drawer-trip-date">${escapeHTML(buildDateRangeLabel(loc))}</div>
                </div>
                <div class="drawer-trip-pills">
                    <span class="detail-micro-pill">${days} 天</span>
                    <span class="detail-micro-pill">#${escapeHTML(loc.ranking || '—')}</span>
                </div>
            </button>
        `;
    }).join('');

    const cityRows = cityEntries.map(([cityName, stat]) => `
        <div class="city-breakdown-item">
            <div class="city-breakdown-top">
                <div>
                    <div class="city-breakdown-name">${escapeHTML(cityName)}</div>
                    <div class="city-breakdown-meta">${stat.visits} 次造訪 · 最佳排名 #${Number.isFinite(stat.bestRank) ? stat.bestRank : '—'}</div>
                </div>
                <div class="city-pill-row">
                    <span class="detail-micro-pill">${stat.days} 天</span>
                </div>
            </div>
        </div>
    `).join('');

    return `
        <section class="detail-hero detail-hero--country">
            <div class="detail-hero-topline">
                <div>
                    <div class="detail-hero-title">${getFlag(countryName)} ${escapeHTML(formatPlaceName(countryName))}</div>
                    <div class="detail-hero-subtitle">${countryLocs.length} 筆旅程 · ${uniqueCities.size} 座城市 · 活動年份 ${escapeHTML(yearsLabel)}</div>
                </div>
            </div>
            <div class="detail-stat-grid">
                <div class="detail-stat-card"><span class="detail-stat-label">停留天數</span><span class="detail-stat-value">${totalDays}</span></div>
                <div class="detail-stat-card"><span class="detail-stat-label">造訪次數</span><span class="detail-stat-value">${countryLocs.length}</span></div>
                <div class="detail-stat-card"><span class="detail-stat-label">城市數</span><span class="detail-stat-value">${uniqueCities.size}</span></div>
                <div class="detail-stat-card"><span class="detail-stat-label">平均排名</span><span class="detail-stat-value">#${avgRank}</span></div>
            </div>
            <div class="detail-actions">
                <button type="button" class="drawer-action-btn drawer-action-btn--primary" data-detail-action="focus-country" data-country="${escapeHTML(countryName)}">在地圖查看</button>
                <button type="button" class="drawer-action-btn" data-detail-action="filter-country" data-country="${escapeHTML(countryName)}">篩選這個國家</button>
            </div>
        </section>

        <section class="detail-section">
            <div class="detail-section-head">
                <div class="detail-section-title">城市分布</div>
                <div class="detail-section-note">依停留天數排序</div>
            </div>
            <div class="city-breakdown-list">${cityRows || '<div class="drawer-empty-state">沒有城市資料。</div>'}</div>
        </section>

        <section class="detail-section">
            <div class="detail-section-head">
                <div class="detail-section-title">旅程列表</div>
                <div class="detail-section-note">點擊查看單筆詳情</div>
            </div>
            <div class="detail-trip-list">${tripRows}</div>
        </section>
    `;
}

function getContinent(cName) {
    const c = standardizeCountry(cName).toLowerCase();
    for (const [continent, countries] of Object.entries(continentMapping)) { if (countries.includes(c)) return continent; }
    return "Other";
}
function getFlag(c) {
    const name = textValue(c).toLowerCase();
    const code = Object.hasOwn(flagCodeMap, name) ? flagCodeMap[name] : null;
    if (!code) return '<span class="flag-fallback" aria-hidden="true">📍</span>';
    const emoji = getFlagText(c);
    return `<img class="flag-img" src="https://flagcdn.com/w20/${code}.png" alt="" loading="lazy" decoding="async" data-flag-fallback="${escapeHTML(emoji)}">`;
}
function getFlagText(c) {
    const name = textValue(c).toLowerCase();
    const code = Object.hasOwn(flagCodeMap, name) ? flagCodeMap[name] : null;
    if (!code) return "📍";
    return String.fromCodePoint(...code.toUpperCase().split('').map(char => 127397 + char.charCodeAt(0)));
}
function getCountryArea(feature) {
    if (typeof turf === 'undefined') return 0;
    if (!countryAreaCache.has(feature)) countryAreaCache.set(feature, turf.area(feature) / 1_000_000);
    return countryAreaCache.get(feature);
}
const varCSS = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const toastRoot = document.getElementById('toast-root');
const appModal = document.getElementById('app-modal');
const appModalTitle = document.getElementById('app-modal-title');
const appModalBody = document.getElementById('app-modal-body');
const appModalActions = document.getElementById('app-modal-actions');
const appModalClose = document.getElementById('app-modal-close');
const appModalBackdrop = appModal?.querySelector('[data-close-modal]');
let resolveAppModal = null;

function showToast(message, type = 'info', duration = 2600) {
    if (!toastRoot) return;

    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.textContent = message;

    toastRoot.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.add('show');
    });

    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 220);
    }, duration);
}

let modalOpener;
function syncOverlayFocus() {
    const modalOpen = Boolean(resolveAppModal);
    const blocked = modalOpen || Boolean(appShellState.openSheet);
    document.querySelectorAll('.page-wrapper, .bottom-tabbar').forEach(node => { node.inert = blocked; });
    Object.values(sheetRegistry).forEach(node => { if (node) node.inert = modalOpen; });
}

function closeAppModal(confirmed = false) {
    if (!appModal) return;
    const resolve = resolveAppModal;
    resolveAppModal = null;
    appModal.classList.remove('is-open');
    appModal.setAttribute('aria-hidden', 'true');
    appModalActions.innerHTML = '';
    if (resolve) {
        syncOverlayFocus();
        modalOpener?.focus({ preventScroll: true });
        modalOpener = null;
        resolve(confirmed);
    }
}

function openAppModal({ title = '提示', message = '', actions = [] }, resolve) {
    if (!appModal) { resolve(false); return; }
    closeAppModal();
    modalOpener = document.activeElement;
    resolveAppModal = resolve;
    syncOverlayFocus();

    appModalTitle.textContent = title;
    appModalBody.textContent = message;
    appModalActions.innerHTML = '';

    actions.forEach(action => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = action.className || 'app-modal-btn';
        btn.textContent = action.label;
        btn.addEventListener('click', action.onClick);
        appModalActions.appendChild(btn);
    });

    appModal.classList.add('is-open');
    appModal.setAttribute('aria-hidden', 'false');
    appModalClose?.focus();
}

function showMessageModal({ title = '提示', message = '', confirmText = '知道了' }) {
    return new Promise(resolve => {
        openAppModal({
            title,
            message,
            actions: [
                {
                    label: confirmText,
                    className: 'app-modal-btn app-modal-btn--primary',
                    onClick: () => closeAppModal(true)
                }
            ]
        }, resolve);
    });
}

function showConfirmModal({
    title = '請確認',
    message = '',
    confirmText = '確認',
    cancelText = '取消',
    danger = false
}) {
    return new Promise(resolve => {
        openAppModal({
            title,
            message,
            actions: [
                {
                    label: cancelText,
                    className: 'app-modal-btn',
                    onClick: () => closeAppModal()
                },
                {
                    label: confirmText,
                    className: danger
                        ? 'app-modal-btn app-modal-btn--danger'
                        : 'app-modal-btn app-modal-btn--primary',
                    onClick: () => closeAppModal(true)
                }
            ]
        }, resolve);
    });
}

appModalClose?.addEventListener('click', () => closeAppModal());
appModalBackdrop?.addEventListener('click', () => closeAppModal());

document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && appModal?.classList.contains('is-open')) {
        e.stopPropagation();
        closeAppModal();
    }
});

function getFilteredLocations() {
    const searchKeyword = (document.getElementById('search-log')?.value || '').toLowerCase();
    const filterYear = document.getElementById('filter-year')?.value || 'all';
    const filterContinent = document.getElementById('filter-continent')?.value || 'all';

    return locations.filter(loc => {
        const c = (loc.country || '').toLowerCase();
        const r = (loc.region || '').toLowerCase();
        const locCont = getContinent(loc.country);
        const locYear = extractYear(loc) || 'none';

        return (c.includes(searchKeyword) || r.includes(searchKeyword))
            && (filterYear === 'all' || locYear === filterYear)
            && (filterContinent === 'all' || locCont === filterContinent);
    });
}

function updateHeatLayer(sourceLocations = locations) {
    if (heatLayerGroup) {
        mapMain.removeLayer(heatLayerGroup);
        heatLayerGroup = null;
    }

    const heatPoints = sourceLocations
        .filter(hasCoordinates)
        .map(l => {
            const days = calculateDays(l.dateStart, l.dateEnd);
            const rank = parseInt(l.ranking) || 10;
            return [l.lat, l.lng, days * (1 / rank)];
        });

    heatLayerGroup = L.heatLayer(heatPoints, {
        radius: 35,
        blur: 20,
        max: 15,
        maxZoom: 6,
        gradient: {
            0.2: 'blue',
            0.4: 'cyan',
            0.6: 'lime',
            0.8: 'yellow',
            1.0: 'red'
        }
    }).addTo(mapMain);
}
const chartRegistry = {
    annual: null,
    continent: null
};

function updateTravelChart(name, canvas, config) {
    const chart = chartRegistry[name];
    if (!chart) {
        chartRegistry[name] = new Chart(canvas, config);
        return;
    }
    chart.data = config.data;
    chart.options = config.options;
    chart.update('none');
}

function getLegendOptions(position = 'top') {
    return {
        position,
        align: position === 'right' ? 'center' : 'start',
        labels: {
            color: '#98a4b8',
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 8,
            boxHeight: 8,
            padding: 16,
            font: { family: 'Inter', size: 11, weight: '600' }
        }
    };
}

function getMonoTicks({ size = 10, stepSize } = {}) {
    return {
        color: '#7f8a9f',
        padding: 6,
        maxTicksLimit: 6,
        ...(stepSize !== undefined ? { stepSize } : {}),
        font: { family: 'JetBrains Mono', size }
    };
}

function getTooltipOptions() {
    return {
        backgroundColor: 'rgba(28, 31, 39, 0.96)',
        titleColor: '#f5f7fb',
        bodyColor: '#d9e0ec',
        borderColor: 'rgba(255,255,255,0.08)',
        borderWidth: 1,
        titleFont: { family: 'Inter', size: 12, weight: '700' },
        bodyFont: { family: 'Inter', size: 12, weight: '500' },
        cornerRadius: 14,
        displayColors: true,
        boxPadding: 4,
        padding: 12
    };
}

function getAnnualChartConfig(labels, dataCounts, dataDays, cumulativeCountries) {
    return {
        type: 'bar',
        data: {
            labels,
            datasets: [
                {
                    type: 'bar',
                    label: '旅行次數',
                    data: dataCounts,
                    backgroundColor: 'rgba(86, 184, 255, 0.78)',
                    hoverBackgroundColor: 'rgba(106, 198, 255, 0.92)',
                    borderRadius: 10,
                    borderSkipped: false,
                    maxBarThickness: 28,
                    yAxisID: 'y'
                },
                {
                    type: 'line',
                    label: '停留天數',
                    data: dataDays,
                    borderColor: '#ffd37a',
                    backgroundColor: '#ffd37a',
                    borderWidth: 2.5,
                    tension: 0.34,
                    pointRadius: 3.5,
                    pointHoverRadius: 5,
                    pointBackgroundColor: '#ffd37a',
                    pointBorderWidth: 0,
                    fill: false,
                    yAxisID: 'y1'
                },
                {
                    type: 'line',
                    label: '累積國家數',
                    data: cumulativeCountries,
                    borderColor: '#8fe3c0',
                    backgroundColor: '#8fe3c0',
                    borderWidth: 2,
                    tension: 0.28,
                    borderDash: [6, 6],
                    pointRadius: 2.5,
                    pointHoverRadius: 4,
                    pointBackgroundColor: '#8fe3c0',
                    pointBorderWidth: 0,
                    fill: false,
                    yAxisID: 'y'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: getLegendOptions(),
                tooltip: getTooltipOptions()
            },
            scales: {
                y: {
                    type: 'linear',
                    position: 'left',
                    beginAtZero: true,
                    ticks: getMonoTicks({ size: 10, stepSize: 1 }),
                    grid: { color: 'rgba(255,255,255,0.06)', drawBorder: false }
                },
                y1: {
                    type: 'linear',
                    position: 'right',
                    beginAtZero: true,
                    ticks: getMonoTicks({ size: 10 }),
                    grid: { display: false },
                    border: { display: false }
                },
                x: {
                    ticks: getMonoTicks({ size: 10 }),
                    grid: { display: false },
                    border: { display: false }
                }
            }
        }
    };
}

function getContinentChartConfig(continentCounts) {
    const labels = Object.keys(continentCounts).map(c => continentLabelMap[c] || c);

    return {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data: Object.values(continentCounts),
                backgroundColor: ['#77c8ff', '#8fe3c0', '#ffd37a', '#ff8f8f', '#bca7ff', '#8e96a3'],
                borderWidth: 0,
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            plugins: {
                legend: getLegendOptions('right'),
                tooltip: getTooltipOptions()
            }
        }
    };
}
function setButtonLoading(btn, label, { useHtml = false, opacity = '0.72', background } = {}) {
    if (!btn) return;

    if (useHtml) btn.innerHTML = label;
    else btn.innerText = label;

    btn.disabled = true;
    btn.style.opacity = opacity;

    if (background !== undefined) {
        btn.style.background = background;
    }
}

function setButtonIdle(btn, label, { useHtml = false, opacity = '1', background = '' } = {}) {
    if (!btn) return;

    if (useHtml) btn.innerHTML = label;
    else btn.innerText = label;

    btn.disabled = false;
    btn.style.opacity = opacity;
    btn.style.background = background;
}

function syncSubmitButtonUI() {
    const submitBtn = document.getElementById('submit-btn');
    const cancelBtn = document.getElementById('cancel-edit-btn');

    if (!submitBtn || !cancelBtn) return;

    if (editingId !== null) {
        submitBtn.classList.add('is-editing');
        setButtonIdle(submitBtn, UI_TEXT.buttons.submitEdit, { background: '' });
        cancelBtn.style.display = 'block';
    } else {
        submitBtn.classList.remove('is-editing');
        setButtonIdle(submitBtn, UI_TEXT.buttons.submitCreate, { background: '' });
        cancelBtn.style.display = 'none';
    }
}

// ==========================================
// 4. 地圖初始化
// ==========================================
const mapMain = L.map('map-main', { zoomControl: true }).setView([25, 0], 2);
mapMain.zoomControl.setPosition('topright');
// CARTO serves a key-required image with HTTP 200 on anonymous requests.
// Only use it with a browser-public, origin-restricted Basemaps key.
const cartoKey = document.querySelector('meta[name="carto-basemaps-key"]')?.content.trim();
const rasterBasemap = cartoKey
    ? L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=' + encodeURIComponent(cartoKey), {
        attribution: '&copy; OpenStreetMap contributors, &copy; CARTO', minZoom: 2, maxZoom: 18
    })
    : L.tileLayer('https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png', {
        attribution: 'OpenFreeMap · Natural Earth', className: 'natural-earth',
        minZoom: 2, maxNativeZoom: 6, maxZoom: 18
    });
rasterBasemap.addTo(mapMain);
document.getElementById('basemap-label').textContent = cartoKey ? 'CartoDB Dark' : 'Natural Earth · 地形';
const countryLayerGroup = L.layerGroup().addTo(mapMain);
const regionLayerGroup = L.layerGroup();
let heatLayerGroup = null;


function updateMapModeLabel(mode = currentMode) {
    for (const key of ['country', 'region', 'heat']) {
        document.getElementById('btn-mode-' + key)?.setAttribute('aria-pressed', String(mode === key));
        const legend = document.getElementById('legend-' + key);
        if (legend) legend.hidden = key !== mode;
    }
    const modeLabel = document.getElementById('map-mode-label');
    if (!modeLabel) return;
    const mapModeText = {
        country: '國家檢視',
        region: '據點檢視',
        heat: '熱區檢視'
    };
    modeLabel.textContent = mapModeText[mode] || '地圖檢視';
}

function switchMode(mode) {
    currentMode = mode;

    ['country', 'region', 'heat'].forEach(m => {
        document.getElementById(`btn-mode-${m}`)?.classList.remove('active');
    });
    document.getElementById(`btn-mode-${mode}`)?.classList.add('active');
    updateMapModeLabel(mode);

    mapMain.removeLayer(countryLayerGroup);
    mapMain.removeLayer(regionLayerGroup);

    if (heatLayerGroup) {
        mapMain.removeLayer(heatLayerGroup);
        heatLayerGroup = null;
    }

    const filtered = getFilteredLocations();

    if (mode === 'country') {
        renderMapCountries(filtered);
        mapMain.addLayer(countryLayerGroup);
    } else if (mode === 'region') {
        renderMapRegions(filtered);
        mapMain.addLayer(regionLayerGroup);
    } else if (mode === 'heat') {
        updateHeatLayer(filtered);
    }
}

// ==========================================
// 5. 地圖國家渲染
// ==========================================
let countryRenderState = null;

function renderMapCountries(sourceLocations = locations, { drawLayer = true } = {}) {
    if (!worldGeoJSON?.features) return;
    const { features } = worldGeoJSON;
    if (countryRenderState?.geometry !== worldGeoJSON) {
        countryLayerGroup.clearLayers();
        const cleanName = name => textValue(name).toLowerCase().replace(/^the\s+/, '')
            .replace(/[’'().,]/g, '').replace(/\s+/g, ' ');
        const byName = new Map();
        for (const feature of features) {
            const properties = feature.properties || {};
            for (const name of [properties.name, properties.ADMIN, properties.NAME, properties.NAME_EN].filter(Boolean)) {
                byName.set(cleanName(name), feature);
            }
        }
        countryRenderState = { geometry: worldGeoJSON, cleanName, byName, byLocation: new WeakMap(), layer: null };
    }
    const state = countryRenderState;
    const daysByFeature = new Map();
    for (const loc of sourceLocations) {
        if (!state.byLocation.has(loc)) {
            let feature = null;
            if (hasCoordinates(loc) && typeof turf !== 'undefined') {
                const point = turf.point([loc.lng, loc.lat]);
                feature = features.find(item => ['Polygon', 'MultiPolygon'].includes(item.geometry?.type)
                    && turf.booleanPointInPolygon(point, item));
            }
            state.byLocation.set(loc, feature ?? state.byName.get(state.cleanName(loc.country)) ?? null);
        }
        const feature = state.byLocation.get(loc);
        if (feature) daysByFeature.set(feature, (daysByFeature.get(feature) || 0) + calculateDays(loc.dateStart, loc.dateEnd));
    }

    const area = [...daysByFeature.keys()].reduce((sum, feature) => sum + getCountryArea(feature), 0);
    document.getElementById('explore-percent').textContent = ((area / EARTH_LAND_AREA_KM2) * 100).toFixed(4) + '%';
    document.getElementById('explore-area').textContent = Math.round(area).toLocaleString() + ' km² / 1.48億 km²';
    if (!drawLayer) return;

    const maxDays = Math.max(1, ...daysByFeature.values());
    const defaultColor = varCSS('--country-default');
    const borderColor = varCSS('--country-border');
    const style = feature => {
        const days = daysByFeature.get(feature) || 0;
        return {
            fillColor: days > 14 ? '#166534' : days > 5 ? '#22c55e' : days ? '#4ade80' : defaultColor,
            fillOpacity: days ? 0.4 + 0.5 * days / maxDays : 0.2,
            weight: 1,
            color: borderColor
        };
    };
    if (state.layer) state.layer.setStyle(style);
    else state.layer = L.geoJSON(worldGeoJSON, { style }).addTo(countryLayerGroup);
}

function renderMapRegions(sourceLocations = locations) {
    regionLayerGroup.clearLayers();

    sourceLocations.forEach(loc => {
        const days = calculateDays(loc.dateStart, loc.dateEnd);
        const popupContent = buildRegionPopup(loc, days);

        if (loc.geojson && (loc.geojson.type === 'Polygon' || loc.geojson.type === 'MultiPolygon')) {
            L.geoJSON(loc.geojson, {
                style: {
                    fillColor: varCSS('--cyan'),
                    weight: 2,
                    color: varCSS('--cyan'),
                    fillOpacity: 0.4
                }
            }).bindPopup(popupContent).addTo(regionLayerGroup);
        } else if (hasCoordinates(loc)) {
            L.circleMarker([loc.lat, loc.lng], {
                color: varCSS('--cyan'),
                fillColor: varCSS('--cyan'),
                fillOpacity: 0.85,
                radius: 7
            }).bindPopup(popupContent).addTo(regionLayerGroup);
        }
    });
}

// ==========================================
// 6. Charts
// ==========================================
function renderChart(filteredLocs = locations) {
    const barCanvas = document.getElementById('annualChart');
    const pieCanvas = document.getElementById('continentPieChart');
    if (!barCanvas || !pieCanvas) return;


    const yearCounts = {};
    const yearDays = {};
    const continentCounts = {};

    filteredLocs.forEach(loc => {
        const days = calculateDays(loc.dateStart, loc.dateEnd);
        const y = extractYear(loc) || '未知';

        yearCounts[y] = (yearCounts[y] || 0) + 1;
        yearDays[y] = (yearDays[y] || 0) + days;

        const cont = getContinent(loc.country);
        continentCounts[cont] = (continentCounts[cont] || 0) + 1;
    });

    const labels = Object.keys(yearCounts).filter(y => y !== '未知').sort();
    const dataCounts = labels.map(y => yearCounts[y]);
    const dataDays = labels.map(y => yearDays[y]);

    const cumulativeCountries = labels.map(year => {
        const locsUp = filteredLocs.filter(l => {
            const ly = extractYear(l);
            return ly && ly <= year;
        });
        return new Set(locsUp.map(l => (l.country || '').toLowerCase())).size;
    });

    const annualText = document.getElementById('annualChart-text');
    const continentText = document.getElementById('continentPieChart-text');
    annualText.textContent = labels.map((year, i) =>
        `${year} 年 · ${dataCounts[i]} 筆 · ${dataDays[i]} 天 · 累計 ${cumulativeCountries[i]} 國`
    ).join('\n') || '無年度資料';
    continentText.textContent = Object.entries(continentCounts).map(([key, count]) =>
        `${getContinentLabel(key)} · ${count} 筆`
    ).join('\n') || '無洲別資料';
    try {
        if (typeof Chart === 'undefined') throw new Error('Chart.js 未載入');
        updateTravelChart('annual', barCanvas,
            getAnnualChartConfig(labels, dataCounts, dataDays, cumulativeCountries)
        );

        updateTravelChart('continent', pieCanvas,
            getContinentChartConfig(continentCounts)
        );
    } catch (error) {
        for (const item of [annualText, continentText]) {
            item.closest('details').open = true;
            item.textContent = '圖表無法顯示，以下為統計數據。\n' + item.textContent;
        }
        console.error('圖表渲染失敗:', error);
    }
}

// ==========================================
// 7. UI 渲染
// ==========================================
function renderUI(filteredLocations = getFilteredLocations()) {
    const list = document.getElementById('log-list');
    const summaryList = document.getElementById('country-summary-list');
    const summaryHero = document.getElementById('country-summary-hero');
    if (!list || !summaryList || !summaryHero) return;

    list.innerHTML = '';
    summaryList.innerHTML = '';
    summaryHero.innerHTML = '';

    const sortBy = document.getElementById('sort-by')?.value || 'date';

    const years = new Set(locations.map(l => extractYear(l)).filter(y => y !== null));
    const yearSelect = document.getElementById('filter-year');

    if (yearSelect) {
        const cur = yearSelect.value;
        yearSelect.innerHTML = '<option value="all">所有年份</option>';

        [...years].sort().reverse().forEach(year => {
            const o = document.createElement('option');
            o.value = year;
            o.text = `${year} 年`;
            yearSelect.appendChild(o);
        });

        if (Array.from(yearSelect.options).some(o => o.value === cur)) {
            yearSelect.value = cur;
        }
    }

    const countriesData = Object.create(null);
    const uniqueCities = new Set();
    let totalDaysAll = 0;

    filteredLocations.forEach(loc => {
        const days = calculateDays(loc.dateStart, loc.dateEnd);
        const cName = formatPlaceName(loc.country || '未知國家');
        const rank = parseInt(loc.ranking) || 10;

        if (!countriesData[cName]) {
            countriesData[cName] = { totalDays: 0, visits: 0, totalRank: 0 };
        }

        countriesData[cName].totalDays += days;
        countriesData[cName].visits += 1;
        countriesData[cName].totalRank += rank;
        totalDaysAll += days;

        uniqueCities.add(`${cName}_${(loc.region || '').toLowerCase()}`);
    });

    const sortedCountryKeys = Object.keys(countriesData)
    .sort((a, b) => countriesData[b].totalDays - countriesData[a].totalDays);

    if (sortedCountryKeys.length) {
        const topCountry = sortedCountryKeys[0];
        const topStat = countriesData[topCountry];
        const topCityCnt = Array.from(uniqueCities).filter(city => city.startsWith(`${topCountry}_`)).length;
        summaryHero.innerHTML = buildCountrySummaryHeroHTML(topCountry, topStat, topCityCnt, totalDaysAll);
    } else {
        summaryHero.innerHTML = `
            <article class="country-hero-card country-hero-card--empty">
                <div class="country-hero-kicker">Primary Destination</div>
                <div class="country-hero-name">尚未建立旅遊摘要</div>
                <div class="country-hero-meta">新增幾筆旅程後，這裡會自動顯示你的主要目的地。</div>
            </article>
        `;
    }

    const secondaryCountries = sortedCountryKeys.slice(1, 5);
    summaryList.hidden = secondaryCountries.length === 0;
    secondaryCountries.forEach(c => {
        const stat = countriesData[c];
        const cityCnt = Array.from(uniqueCities).filter(city => city.startsWith(`${c}_`)).length;

        summaryList.innerHTML += buildSummaryCardHTML(c, stat, cityCnt);
    });

    let hhi = 0;
    let entropy = 0;

    Object.values(countriesData).forEach(c => {
        if (totalDaysAll > 0) {
            const p = c.totalDays / totalDaysAll;
            hhi += Math.pow(p, 2);
            entropy -= p * Math.log2(p);
        }
    });

    const concentrationText =
        hhi >= 0.25 ? '高度集中' :
        hhi >= 0.15 ? '中度集中' :
        '高度分散';

    document.getElementById('exposure-continent').innerText = hhi > 0 ? hhi.toFixed(2) : '0.00';
    document.getElementById('exposure-country').innerText =
        totalDaysAll > 0 ? `${concentrationText} (H: ${entropy.toFixed(2)})` : '無資料';

    const sorted = [...filteredLocations].sort((a, b) => {
        if (sortBy === 'rank') {
            return parseInt(a.ranking || 999) - parseInt(b.ranking || 999);
        }

        const ta = a.dateStart ? new Date(a.dateStart).getTime() : a.id;
        const tb = b.dateStart ? new Date(b.dateStart).getTime() : b.id;
        return tb - ta;
    });

    if (!sorted.length) {
        list.innerHTML = `
            <div class="log-empty-state">
                <div class="log-empty-icon">🧭</div>
                <div class="log-empty-title">沒有符合的旅遊紀錄</div>
                <div class="log-empty-copy">試著清掉篩選，或直接新增一筆新的旅程。</div>
            </div>
        `;
    } else {
        let groupedLogs = {};
        let orderedGroupKeys = [];

        if (sortBy === 'rank') {
            const rankBuckets = [
                { key: 'Top 3', label: 'Top 3', test: rank => rank <= 3 },
                { key: '4-6', label: '4–6 名', test: rank => rank >= 4 && rank <= 6 },
                { key: '7+', label: '7 名之後', test: rank => rank >= 7 }
            ];

            rankBuckets.forEach(bucket => {
                groupedLogs[bucket.label] = sorted.filter(loc => bucket.test(parseInt(loc.ranking || 999)));
            });
            orderedGroupKeys = rankBuckets.map(bucket => bucket.label).filter(label => groupedLogs[label].length);
        } else {
            groupedLogs = sorted.reduce((acc, loc) => {
                const year = extractYear(loc) || '未分類';
                if (!acc[year]) acc[year] = [];
                acc[year].push(loc);
                return acc;
            }, {});

            orderedGroupKeys = Object.keys(groupedLogs).sort((a, b) => {
                if (a === '未分類') return 1;
                if (b === '未分類') return -1;
                return Number(b) - Number(a);
            });
        }

        list.innerHTML = orderedGroupKeys.map(groupKey => {
            const entries = groupedLogs[groupKey];
            const totalDays = entries.reduce((sum, loc) => sum + calculateDays(loc.dateStart, loc.dateEnd), 0);
            const rows = entries.map(loc => {
                const days = calculateDays(loc.dateStart, loc.dateEnd);
                return `
                    <article class="log-item ${editingId === loc.id ? 'editing' : ''}" data-open-log-detail="${loc.id}">
                        ${buildLogItemHTML(loc, days)}
                    </article>
                `;
            }).join('');

            return `
                <section class="log-year-group">
                    <div class="log-year-header">
                        <div>
                            <div class="log-year-title">${escapeHTML(groupKey)}</div>
                            <div class="log-year-meta">${entries.length} 筆旅程 · ${totalDays} 天</div>
                        </div>
                    </div>
                    <div class="log-year-card">${rows}</div>
                </section>
            `;
        }).join('');
    }

    document.getElementById('count-country').innerText = Object.keys(countriesData).length;
    document.getElementById('count-region').innerText = uniqueCities.size;

    renderChart(filteredLocations);
}

let filterTimer;
document.getElementById('search-log')?.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => renderAll(), 150);
});
['filter-year', 'filter-continent', 'sort-by'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => renderAll());
});

document.getElementById('log-list')?.addEventListener('click', async function(e) {
    const btn = e.target.closest('[data-action]');
    if (btn) {
        const id = Number(btn.dataset.id);
        const action = btn.dataset.action;

        if (action === 'edit') {
            editLocation(id);
        } else if (action === 'delete') {
            await deleteLocation(id);
        }
        return;
    }

    const logCard = e.target.closest('[data-open-log-detail]');
    if (logCard) {
        openLogDetail(Number(logCard.dataset.openLogDetail));
    }
});

function renderAll() {
    const filtered = getFilteredLocations();

    renderUI(filtered);
    renderMapCountries(filtered, { drawLayer: currentMode === 'country' });

    if (currentMode === 'heat') {
        updateHeatLayer(filtered);
    } else if (currentMode === 'country') {
        mapMain.addLayer(countryLayerGroup);
    } else if (currentMode === 'region') {
        renderMapRegions(filtered);
        mapMain.addLayer(regionLayerGroup);
    }
}

// ==========================================
// 8. 互動邏輯
// ==========================================
const regionInput = document.getElementById('input-region');
const countryInput = document.getElementById('input-country');
const autocompleteList = document.getElementById('autocomplete-list');
const placeSearchButton = document.getElementById('btn-search-place');
const dateStartEl = document.getElementById('input-date-start');
const dateEndEl = document.getElementById('input-date-end');
const rankInput = document.getElementById('input-ranking');
const trackerForm = document.getElementById('tracker-form');
let placeSearchRequest = null;
let selectedPlace = null;
let travelWritePending = false;
let createId = null;

function placeFromCandidate(item) {
    const place = {
        lat: numericValue(item?.lat),
        lng: numericValue(item?.lon),
        geojson: item?.geojson ?? null,
        country: textValue(item?.address?.country),
        region: textValue(item?.name)
    };
    return hasCoordinates(place) ? place : null;
}

function closePlaceSearch() {
    placeSearchRequest?.abort();
    placeSearchRequest = null;
    autocompleteList.style.display = 'none';
    autocompleteList.replaceChildren();
}

[regionInput, countryInput].forEach(input => {
    input.addEventListener('input', () => {
        selectedPlace = null;
        closePlaceSearch();
    });
});

trackerForm.addEventListener('input', () => { createId = null; });
trackerForm.addEventListener('reset', () => {
    createId = null;
    selectedPlace = null;
    closePlaceSearch();
});

placeSearchButton.addEventListener('click', async () => {
    const region = regionInput.value.trim();
    if (region.length < 2) { showToast('請輸入至少兩個字的地點。', 'info'); return; }

    closePlaceSearch();
    const request = new AbortController();
    placeSearchRequest = request;
    const params = new URLSearchParams({ q: region, country: standardizeCountry(countryInput.value) });
    setButtonLoading(placeSearchButton, '搜尋中…');
    try {
        const matches = await apiFetch('/api/search?' + params, { signal: request.signal }, { timeoutMs: 25000 });
        if (request.signal.aborted) return;

        const candidates = (Array.isArray(matches) ? matches : []).map(placeFromCandidate)
            .filter(place => place?.region);
        if (!candidates.length) {
            showToast('找不到地點，請加上國家再試。', 'info');
            return;
        }

        for (const place of candidates) {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'autocomplete-item';
            option.textContent = [place.region, place.country].filter(Boolean).join(' · ');
            option.addEventListener('click', () => {
                selectedPlace = place;
                regionInput.value = place.region;
                if (place.country) countryInput.value = place.country;
                createId = null;
                closePlaceSearch();
            });
            autocompleteList.appendChild(option);
        }
        autocompleteList.style.display = 'block';
    } catch (error) {
        if (!request.signal.aborted) showToast('地點搜尋暫時無法使用，請稍後再試。', 'error');
    } finally {
        if (!placeSearchRequest || placeSearchRequest === request) {
            placeSearchRequest = null;
            setButtonIdle(placeSearchButton, '搜尋');
            if (travelWritePending) placeSearchButton.disabled = true;
        }
    }
});

document.addEventListener('click', event => {
    if (event.target !== regionInput && event.target !== countryInput && !placeSearchButton.contains(event.target)
        && !autocompleteList.contains(event.target)) closePlaceSearch();
});

async function fetchRegionBoundary(region, country) {
    const params = new URLSearchParams({ region, country });
    const matches = await apiFetch('/api/boundary?' + params, {}, { timeoutMs: 30000 });
    return (Array.isArray(matches) ? matches : []).map(placeFromCandidate).find(Boolean) ?? null;
}

function formatSavedDate(value) {
    const [year, month, day] = value.split('-');
    return year + '年' + month + '月' + day + '日';
}

trackerForm.addEventListener('submit', async function(event) {
    event.preventDefault();
    if (travelWritePending || loadingTravelLogs) return;

    const current = locations.find(log => log.id === editingId);
    if (editingId !== null && !current) {
        showToast('找不到這筆旅程，請重新整理後再試。', 'warning');
        return;
    }
    const dateStart = dateOnly(dateStartEl.value);
    const dateEnd = dateOnly(dateEndEl.value);
    const region = regionInput.value.trim();
    const country = standardizeCountry(countryInput.value);
    const ranking = numericValue(rankInput.value);
    if (!region || !dateStart || !dateEnd || dateEnd < dateStart || !Number.isSafeInteger(ranking) || ranking < 1) {
        showToast('請確認地點、日期和排名。', 'warning');
        return;
    }

    const reusePlace = current && current.region === region && standardizeCountry(current.country) === country;
    const chosenPlace = reusePlace ? current : selectedPlace;
    const id = editingId ?? (createId ??= generateTravelId());
    const submitButton = document.getElementById('submit-btn');
    const fields = [regionInput, countryInput, dateStartEl, dateEndEl, rankInput, placeSearchButton];
    travelWritePending = true;
    closePlaceSearch();
    fields.forEach(field => { field.disabled = true; });
    setButtonLoading(submitButton, UI_TEXT.buttons.submitLoading);

    let saved;
    try {
        const place = chosenPlace ?? await fetchRegionBoundary(region, country);
        if (!place) { showToast(UI_TEXT.toast.geoNotFound, 'error', 3200); return; }
        if (!reusePlace) selectedPlace = place;
        const changes = writeTravelRow({
            id, dateStart, dateEnd, ranking,
            dateRange: formatSavedDate(dateStart) + ' 到 ' + formatSavedDate(dateEnd),
            country: reusePlace ? current.country : formatPlaceName(standardizeCountry(place.country || country)),
            region: reusePlace ? current.region : formatPlaceName(region),
            lat: place.lat, lng: place.lng, geojson: place.geojson
        });
        if (!changes.country) { showToast('請填寫國家後再儲存。', 'warning'); return; }

        const table = supabaseClient.from('travel_logs');
        const { id: rowId, ...values } = changes;
        const query = current ? table.update(values).eq('id', rowId) : table.insert(changes);
        const { data, error } = await query.select(TRAVEL_LOG_COLUMNS).single();

        if (error && !current && error.code === '23505') {
            const { data: existing, error: readError } = await supabaseClient.from('travel_logs')
                .select(TRAVEL_LOG_COLUMNS).eq('id', rowId).maybeSingle();
            if (readError) throw readError;
            const known = existing && writeTravelRow(readTravelRow(existing));
            const savedFields = ['date_start', 'date_end', 'country', 'region', 'ranking', 'lat', 'lng'];
            if (!known || !savedFields.every(field => known[field] === changes[field])) {
                createId = null;
                throw new Error('旅程編號重複，請再按一次儲存。');
            }
            saved = readTravelRow(existing);
        } else {
            if (error) throw error;
            saved = readTravelRow(data);
        }
    } catch (error) {
        showToast('儲存失敗：' + error.message, 'error', 3600);
    } finally {
        travelWritePending = false;
        fields.forEach(field => { field.disabled = false; });
        syncSubmitButtonUI();
    }

    if (!saved) return;
    locations = [...locations.filter(log => log.id !== saved.id), saved];
    editingId = null;
    trackerForm.reset();
    syncSubmitButtonUI();
    if (appShellState.openSheet === 'compose') closeSheet('compose');
    renderAll();
    if (hasCoordinates(saved)) mapMain.flyTo([saved.lat, saved.lng], currentMode === 'country' ? 4 : 6, mapMotion());
});

function editLocation(id) {
    if (travelWritePending) return;
    const loc = locations.find(log => log.id === id);
    if (!loc) return;
    createId = null;
    selectedPlace = null;
    closePlaceSearch();
    countryInput.value = loc.country;
    regionInput.value = loc.region;
    dateStartEl.value = loc.dateStart || '';
    dateEndEl.value = loc.dateEnd || '';
    rankInput.value = loc.ranking ?? '';
    editingId = id;
    syncSubmitButtonUI();
    openComposeSheet();
}

function cancelEdit() {
    if (travelWritePending) return;
    editingId = null;
    trackerForm.reset();
    syncSubmitButtonUI();
}

async function deleteLocation(id) {
    const confirmed = await showConfirmModal({
        title: UI_TEXT.modal.confirmDeleteTitle,
        message: UI_TEXT.modal.confirmDeleteMessage,
        confirmText: UI_TEXT.modal.confirmDeleteYes,
        cancelText: UI_TEXT.modal.confirmDeleteNo,
        danger: true
    });
    if (!confirmed || travelWritePending) return;

    travelWritePending = true;
    try {
        const { error } = await supabaseClient.from('travel_logs').delete().eq('id', id).select('id').single();
        if (error) throw error;
    } catch (error) {
        showToast('刪除失敗：' + error.message, 'error', 3600);
        return;
    } finally {
        travelWritePending = false;
    }
    locations = locations.filter(log => log.id !== id);
    if (editingId === id) cancelEdit();
    renderAll();
    showToast(UI_TEXT.toast.deleteDone, 'success');
}

async function importData(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || travelWritePending || loadingTravelLogs) return;

    const button = document.getElementById('btn-import-open');
    travelWritePending = true;
    setButtonLoading(button, UI_TEXT.buttons.importLoading);
    let saved = false;
    try {
        const imported = readTravelBackup(JSON.parse(await file.text()));
        const { error } = await supabaseClient.from('travel_logs').upsert(imported.map(writeTravelRow));
        if (error) throw error;
        saved = true;

        const merged = new Map(locations.map(log => [log.id, log]));
        imported.forEach(log => merged.set(log.id, log));
        locations = [...merged.values()];
        locations = await readTravelLogs();
        document.getElementById('records-status').textContent = '';
        showToast('成功匯入 ' + imported.length + ' 筆旅程。', 'success', 3000);
    } catch (error) {
        if (saved) {
            console.warn('Reload after import failed:', error);
            showToast('匯入已儲存。請重新整理以核對最新紀錄。', 'warning', 3600);
        } else {
            const message = error instanceof SyntaxError ? UI_TEXT.toast.importParseError : error.message;
            showToast('匯入失敗：' + message, 'error', 3600);
        }
    } finally {
        travelWritePending = false;
        setButtonIdle(button, UI_TEXT.buttons.importIdle);
        if (saved) renderAll();
    }
}

function exportData(type) {
    if (!locations.length) {
        showToast(UI_TEXT.toast.noExportData, 'warning', 2800);
        return;
    }

    let content = JSON.stringify(locations, null, 2);
    let mimeType = 'application/json';
    if (type === 'csv') {
        const headers = ['id', 'dateStart', 'dateEnd', 'country', 'region', 'ranking', 'lat', 'lng'];
        const csvField = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
        const rows = locations.map(log => headers.map(key => csvField(log[key])).join(','));
        content = [headers.join(','), ...rows].join('\n');
        mimeType = 'text/csv;charset=utf-8;';
    }
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'travel_log.' + type;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function recommendNext() {
    if (!locations.length) {
        showToast(UI_TEXT.toast.aiNoData, 'warning', 3200);
        return;
    }

    const button = document.getElementById('btn-ai');
    const originalLabel = button.innerHTML;
    setButtonLoading(button, UI_TEXT.buttons.aiLoading, { useHtml: true });

    try {
        const { data, error } = await supabaseClient.auth.getSession();
        const token = data?.session?.access_token;
        if (error || !token) {
            showToast('請重新登入後再使用 AI 建議。', 'warning', 3200);
            return;
        }
        const logs = locations.map(log => ({
            country: log.country,
            region: log.region,
            ranking: log.ranking ?? 10,
            days: calculateDays(log.dateStart, log.dateEnd)
        }));
        const result = await apiFetch('/api/recommend', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ logs })
        }, { timeoutMs: 38000 });

        const message = [
            UI_TEXT.ai.header,
            UI_TEXT.ai.analysis + ' ' + result.analysis,
            UI_TEXT.ai.target + ' ' + getFlagText(result.recommend_country) + ' '
                + result.recommend_country + ' - ' + result.recommend_city,
            UI_TEXT.ai.reason + ' ' + result.reason
        ].join('\n\n');
        await showMessageModal({
            title: UI_TEXT.modal.aiTitle,
            message,
            confirmText: UI_TEXT.modal.aiClose
        });
    } catch (error) {
        console.warn('AI request failed:', error);
        const messages = {
            401: '登入已過期，請重新登入後再試。',
            403: '這個帳號無法使用旅遊推薦。',
            413: '旅遊紀錄過多，暫時無法送出。',
            422: '紀錄欄位或筆數超出 AI 推薦可處理的範圍。',
            429: 'AI 推薦剛執行過，請稍候再試。'
        };
        await showMessageModal({
            title: 'AI 服務暫時不可用',
            message: messages[error.status] || UI_TEXT.toast.aiUnavailable,
            confirmText: '知道了'
        });
    } finally {
        setButtonIdle(button, originalLabel, { useHtml: true });
    }
}

// ==========================================
// 🔒 Auth & Session Management (登入閘門)
// ==========================================
async function checkAuth() {
    try {
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw error;
        if (data?.session) {
            hideLoginOverlay();
            await initApp();
            return;
        }
    } catch (error) {
        console.warn('Session check failed:', error);
    }
    document.getElementById('login-overlay').style.display = 'flex';
    document.getElementById('login-email')?.focus();
}

async function handleLogin(e) {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;
    const btn = document.getElementById('login-btn');
    const errorDiv = document.getElementById('login-error');

    setButtonLoading(btn, '登入中…');
    errorDiv.style.display = 'none';

    try {
        const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;
        hideLoginOverlay();
        await initApp();
    } catch (error) {
        errorDiv.innerText = '登入失敗：' + error.message;
        errorDiv.style.display = 'block';
    } finally {
        setButtonIdle(btn, '登入');
    }
}

async function handleLogout() {
    await supabaseClient.auth.signOut();
    window.location.reload(); // 刷新重置
}

function hideLoginOverlay() {
    syncOverlayFocus();
    const overlay = document.getElementById('login-overlay');
    overlay.style.opacity = '0';
    setTimeout(() => { overlay.style.display = 'none'; }, 300);
}
document.getElementById('loginForm')?.addEventListener('submit', handleLogin);



document.getElementById('btn-mode-country')?.addEventListener('click', () => switchMode('country'));
document.getElementById('btn-mode-region')?.addEventListener('click', () => switchMode('region'));
document.getElementById('btn-mode-heat')?.addEventListener('click', () => switchMode('heat'));

document.getElementById('btn-ai')?.addEventListener('click', recommendNext);

document.getElementById('btn-export-json')?.addEventListener('click', () => exportData('json'));
document.getElementById('btn-export-csv')?.addEventListener('click', () => exportData('csv'));

document.getElementById('btn-import-open')?.addEventListener('click', () => {
    document.getElementById('import-file')?.click();
});

document.getElementById('import-file')?.addEventListener('change', importData);

document.getElementById('btn-logout')?.addEventListener('click', handleLogout);

// ==========================================
// iOS-style interaction layer
// ==========================================
const sheetBackdrop = document.getElementById('sheet-backdrop');
const composeSheet = document.getElementById('compose-sheet');
const filtersSheet = document.getElementById('filters-sheet');
const detailDrawer = document.getElementById('detail-drawer');
const composeSheetTitle = document.getElementById('compose-sheet-title');
const detailDrawerKicker = document.getElementById('detail-drawer-kicker');
const detailDrawerTitle = document.getElementById('detail-drawer-title');
const detailDrawerSubtitle = document.getElementById('detail-drawer-subtitle');
const detailDrawerContent = document.getElementById('detail-drawer-content');
const bottomTabs = Array.from(document.querySelectorAll('.tabbar-btn[data-target]'));
const scrollSections = ['section-map', 'section-log', 'section-insights', 'section-settings']
    .map(id => document.getElementById(id))
    .filter(Boolean);

function hoistOverlayNodes() {
    [composeSheet, filtersSheet, detailDrawer, sheetBackdrop].forEach(node => {
        if (node && node.parentElement !== document.body) {
            document.body.appendChild(node);
        }
    });
}

const sheetRegistry = {
    compose: composeSheet,
    filters: filtersSheet,
    detail: detailDrawer
};

const appShellState = {
    openSheet: null,
    activeSection: 'section-map',
    detailContext: null
};

hoistOverlayNodes();

function applyAccessibilityPreferences() {
    const mediaQueries = [
        ['reduced-motion', '(prefers-reduced-motion: reduce)'],
        ['reduced-transparency', '(prefers-reduced-transparency: reduce)'],
        ['high-contrast', '(prefers-contrast: more)']
    ];

    mediaQueries.forEach(([className, query]) => {
        try {
            const mq = window.matchMedia(query);
            const sync = () => document.body.classList.toggle(className, mq.matches);
            sync();
            if (mq.addEventListener) mq.addEventListener('change', sync);
            else if (mq.addListener) mq.addListener(sync);
        } catch (_) {
            // Some media queries are not supported in all browsers.
        }
    });
}

function updateComposeHeader() {
    if (!composeSheetTitle) return;
    composeSheetTitle.innerHTML = editingId !== null
        ? '<span class="panel-title-icon">✏️</span> 編輯旅程'
        : '<span class="panel-title-icon">✈️</span> 新增旅程';
}

function syncFilterShortcutState() {
    const currentContinent = document.getElementById('filter-continent')?.value || 'all';
    const currentSort = document.getElementById('sort-by')?.value || 'date';

    document.querySelectorAll('[data-filter-continent]').forEach(btn => {
        const active = btn.getAttribute('data-filter-continent') === currentContinent;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('[data-filter-sort]').forEach(btn => {
        btn.classList.toggle('is-active', btn.getAttribute('data-filter-sort') === currentSort);
    });
}

function resetFilters() {
    const searchInput = document.getElementById('search-log');
    const continentSelect = document.getElementById('filter-continent');
    const yearSelect = document.getElementById('filter-year');
    const sortSelect = document.getElementById('sort-by');

    if (searchInput) searchInput.value = '';
    if (continentSelect) continentSelect.value = 'all';
    if (yearSelect) yearSelect.value = 'all';
    if (sortSelect) sortSelect.value = 'date';

    syncFilterShortcutState();
    renderAll();
}

function openSheet(name) {
    const targetSheet = sheetRegistry[name];
    if (!appShellState.openSheet) appShellState.opener = document.activeElement;
    if (!targetSheet) return;

    Object.entries(sheetRegistry).forEach(([key, sheet]) => {
        const shouldOpen = key === name;
        sheet.classList.toggle('is-open', shouldOpen);
        sheet.setAttribute('aria-hidden', String(!shouldOpen));
    });

    appShellState.openSheet = name;
    syncOverlayFocus();
    const initial = { compose: regionInput, filters: document.getElementById('search-log'),
        detail: targetSheet.querySelector('[data-close-sheet]') };
    initial[name]?.focus({ preventScroll: true });
    document.body.classList.add('has-sheet');
    sheetBackdrop?.classList.add('is-visible');
    sheetBackdrop?.setAttribute('aria-hidden', 'false');
}

function closeSheet(name = appShellState.openSheet) {
    if (name === 'compose') {
        if (travelWritePending) return;
        closePlaceSearch();
        if (editingId !== null) cancelEdit();
    }
    if (name && sheetRegistry[name]) {
        sheetRegistry[name].classList.remove('is-open');
        sheetRegistry[name].setAttribute('aria-hidden', 'true');
        if (name === 'detail') appShellState.detailContext = null;
    } else {
        Object.values(sheetRegistry).forEach(sheet => {
            sheet?.classList.remove('is-open');
            sheet?.setAttribute('aria-hidden', 'true');
        });
        appShellState.detailContext = null;
    }

    appShellState.openSheet = null;
    syncOverlayFocus();
    const opener = appShellState.opener;
    appShellState.opener = null;
    if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    else document.getElementById('topbar-open-compose')?.focus({ preventScroll: true });
    document.body.classList.remove('has-sheet');
    sheetBackdrop?.classList.remove('is-visible');
    sheetBackdrop?.setAttribute('aria-hidden', 'true');
}

function openComposeSheet() {
    updateComposeHeader();
    openSheet('compose');
}

function openFilterSheet() {
    openSheet('filters');
}

function openDetailDrawer({ kicker, title, subtitle, html, context }) {
    if (detailDrawerKicker) detailDrawerKicker.textContent = kicker || 'Detail';
    if (detailDrawerTitle) detailDrawerTitle.innerHTML = title || '<span class="panel-title-icon">🧭</span> 詳情';
    if (detailDrawerSubtitle) detailDrawerSubtitle.textContent = subtitle || '';
    if (detailDrawerContent) detailDrawerContent.innerHTML = html || '<div class="drawer-empty-state">沒有更多內容。</div>';
    appShellState.detailContext = context || null;
    openSheet('detail');
}

function refreshDetailDrawer() {
    const context = appShellState.detailContext;
    if (!context || appShellState.openSheet !== 'detail') return;

    if (context.type === 'log') {
        const loc = locations.find(item => item.id === context.id);
        if (!loc) { closeSheet('detail'); return; }
        openDetailDrawer({
            kicker: 'Travel Record',
            title: '<span class="panel-title-icon">🧭</span> 旅程詳情',
            subtitle: '查看停留日期、排名與地圖位置。',
            html: buildLogDetailHTML(loc),
            context
        });
    }

    if (context.type === 'country') {
        const locs = getCountryLocations(context.country);
        if (!locs.length) { closeSheet('detail'); return; }
        openDetailDrawer({
            kicker: 'Country Detail',
            title: '<span class="panel-title-icon">🌐</span> 國家摘要',
            subtitle: '僅包含目前篩選範圍內的旅程。',
            html: buildCountryDetailHTML(context.country),
            context
        });
    }
}

function openLogDetail(id) {
    const loc = locations.find(item => item.id === id);
    if (!loc) return;
    openDetailDrawer({
        kicker: 'Travel Record',
        title: '<span class="panel-title-icon">🧭</span> 旅程詳情',
        subtitle: '查看停留日期、排名與地圖位置。',
        html: buildLogDetailHTML(loc),
        context: { type: 'log', id }
    });
}

function openCountryDetail(countryName) {
    if (!countryName) return;
    openDetailDrawer({
        kicker: 'Country Detail',
        title: '<span class="panel-title-icon">🌐</span> 國家摘要',
        subtitle: '僅包含目前篩選範圍內的旅程。',
        html: buildCountryDetailHTML(countryName),
        context: { type: 'country', country: formatPlaceName(countryName) }
    });
}

function handleSheetTriggers() {
    document.querySelectorAll('[data-open-sheet]').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-open-sheet');
            if (target === 'compose') openComposeSheet();
            if (target === 'filters') openFilterSheet();
        });
    });

    document.querySelectorAll('[data-close-sheet]').forEach(btn => {
        btn.addEventListener('click', () => closeSheet(btn.getAttribute('data-close-sheet')));
    });

    document.getElementById('country-summary-hero')?.addEventListener('click', (e) => {
        const card = e.target.closest('[data-open-country-detail]');
        if (card) openCountryDetail(card.getAttribute('data-open-country-detail'));
    });

    document.getElementById('country-summary-list')?.addEventListener('click', (e) => {
        const card = e.target.closest('[data-open-country-detail]');
        if (card) openCountryDetail(card.getAttribute('data-open-country-detail'));
    });

    document.getElementById('detail-drawer-content')?.addEventListener('click', async (e) => {
        const actionEl = e.target.closest('[data-detail-action]');
        if (!actionEl) return;

        const action = actionEl.getAttribute('data-detail-action');
        const id = Number(actionEl.getAttribute('data-id'));
        const country = actionEl.getAttribute('data-country');

        if (action === 'focus-log') {
            const loc = locations.find(item => item.id === id);
            if (loc && !getFilteredLocations().includes(loc)) {
                showToast('此旅程不在篩選範圍內，請先清除篩選。', 'warning');
                return;
            }
            if (loc) { focusMapOnLocation(loc); closeSheet('detail'); scrollToSection('section-map'); }
            return;
        }
        if (action === 'edit-log') {
            closeSheet('detail');
            editLocation(id);
            return;
        }
        if (action === 'delete-log') {
            await deleteLocation(id);
            return;
        }
        if (action === 'focus-country') {
            focusMapOnCountry(country);
            closeSheet('detail');
            scrollToSection('section-map');
            return;
        }
        if (action === 'filter-country') {
            const searchInput = document.getElementById('search-log');
            if (searchInput) searchInput.value = country || '';
            renderAll();
            closeSheet('detail');
            scrollToSection('section-log');
            return;
        }
        if (action === 'open-log') {
            openLogDetail(id);
        }
    });

    const bindEnterToDetail = (selector, opener) => {
        document.querySelector(selector)?.addEventListener('keydown', (e) => {
            if (e.target.closest('button, input, select, a')) return;
            if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-open-country-detail], [data-open-log-detail]')) {
                e.preventDefault();
                const target = e.target.closest('[data-open-country-detail], [data-open-log-detail]');
                if (target?.dataset.openCountryDetail) opener('country', target.dataset.openCountryDetail);
                if (target?.dataset.openLogDetail) opener('log', Number(target.dataset.openLogDetail));
            }
        });
    };

    bindEnterToDetail('#country-summary-hero', (type, payload) => type === 'country' && openCountryDetail(payload));
    bindEnterToDetail('#country-summary-list', (type, payload) => type === 'country' && openCountryDetail(payload));
    bindEnterToDetail('#log-list', (type, payload) => type === 'log' && openLogDetail(payload));

    document.querySelectorAll('[data-filter-continent]').forEach(btn => {
        btn.addEventListener('click', () => {
            const select = document.getElementById('filter-continent');
            if (select) select.value = btn.getAttribute('data-filter-continent') || 'all';
            syncFilterShortcutState();
            renderAll();
        });
    });

    document.querySelectorAll('[data-filter-sort]').forEach(btn => {
        btn.addEventListener('click', () => {
            const select = document.getElementById('sort-by');
            if (select) select.value = btn.getAttribute('data-filter-sort') || 'date';
            syncFilterShortcutState();
            renderAll();
        });
    });

    document.getElementById('reset-filters-btn')?.addEventListener('click', resetFilters);

    sheetBackdrop?.addEventListener('click', () => closeSheet());
    document.getElementById('cancel-edit-btn')?.addEventListener('click', () => closeSheet('compose'));
}

function scrollToSection(targetId) {
    const section = document.getElementById(targetId);
    if (!section) return;

    const topOffset = 12;
    const top = section.getBoundingClientRect().top + window.scrollY - topOffset;
    window.scrollTo({ top, behavior: document.body.classList.contains('reduced-motion') ? 'auto' : 'smooth' });
}

function setActiveTab(targetId) {
    bottomTabs.forEach(btn => {
        const active = btn.dataset.target === targetId;
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'location');
        else btn.removeAttribute('aria-current');
    });
    appShellState.activeSection = targetId;
}

function initBottomTabs() {
    bottomTabs.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.dataset.target;
            setActiveTab(targetId);
            scrollToSection(targetId);
        });
    });

    if (!bottomTabs.length) return;
    function syncSection() {
        const nearEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
        const current = nearEnd ? scrollSections.at(-1) :
            scrollSections.findLast(section => section.getBoundingClientRect().top <= window.innerHeight * 0.25);
        const id = current?.id || 'section-map';
        if (appShellState.activeSection !== id) setActiveTab(id);
    }
    setActiveTab('section-map');
    window.addEventListener('scroll', syncSection, { passive: true });
    window.addEventListener('resize', syncSection);
    syncSection();
}

function updateHeroMetrics(filteredLocations = getFilteredLocations()) {
    const totalDays = filteredLocations.reduce((sum, loc) => sum + calculateDays(loc.dateStart, loc.dateEnd), 0);
    const countryCount = new Set(filteredLocations.map(loc => (loc.country || '').toLowerCase()).filter(Boolean)).size;
    const regionCount = new Set(filteredLocations.map(loc => `${(loc.country || '').toLowerCase()}__${(loc.region || '').toLowerCase()}`)).size;

    const countryEl = document.getElementById('hero-stat-countries');
    const regionEl = document.getElementById('hero-stat-regions');
    const daysEl = document.getElementById('hero-stat-days');

    if (countryEl) countryEl.textContent = String(countryCount);
    if (regionEl) regionEl.textContent = String(regionCount);
    if (daysEl) daysEl.textContent = String(totalDays);
}

function updateActiveFilterSummary(filteredLocations = getFilteredLocations()) {
    const chipsRoot = document.getElementById('active-filter-chips');
    if (!chipsRoot) return;

    const searchKeyword = (document.getElementById('search-log')?.value || '').trim();
    const filterYear = document.getElementById('filter-year')?.value || 'all';
    const filterContinent = document.getElementById('filter-continent')?.value || 'all';
    const sortSelect = document.getElementById('sort-by');
    const sortBy = sortSelect?.value || 'date';

    const active = searchKeyword || filterYear !== 'all' || filterContinent !== 'all';
    document.getElementById('map-scope').textContent = active ? '已篩選 · ' + filteredLocations.length + ' 筆' : '全部旅程';
    document.getElementById('topbar-open-filters').textContent = active ? '已篩選' : '篩選';
    const chips = [
        `<span class="filter-chip"><span>顯示</span><strong>${filteredLocations.length}</strong><span>筆</span></span>`
    ];
    if (sortSelect) {
        chips.push(`<span class="filter-chip"><span>排序</span><strong>${sortBy === 'rank' ? 'Vibe 排名' : '旅行日期'}</strong></span>`);
    }

    if (searchKeyword) {
        chips.push(`<span class="filter-chip"><span>搜尋</span><strong>${escapeHTML(searchKeyword)}</strong></span>`);
    }
    if (filterContinent !== 'all') {
        chips.push(`<span class="filter-chip"><span>洲別</span><strong>${getContinentLabel(filterContinent)}</strong></span>`);
    }
    if (filterYear !== 'all') {
        chips.push(`<span class="filter-chip"><span>年份</span><strong>${escapeHTML(filterYear)}</strong></span>`);
    }

    chipsRoot.innerHTML = chips.join('');
    syncFilterShortcutState();
}

function updateChartInsights(filteredLocs = locations) {
    const annualEl = document.getElementById('annual-chart-insight');
    const continentEl = document.getElementById('continent-chart-insight');
    const annualBadge = document.getElementById('annual-chart-badge');
    const continentBadge = document.getElementById('continent-chart-badge');

    if (!annualEl || !continentEl) return;
    if (!filteredLocs.length) {
        annualEl.textContent = '等待資料中。';
        continentEl.textContent = '等待資料中。';
        if (annualBadge) annualBadge.textContent = 'Trend';
        if (continentBadge) continentBadge.textContent = 'Mix';
        return;
    }

    const yearCountMap = {};
    const continentCountMap = {};
    let bestYear = null;

    filteredLocs.forEach(loc => {
        const year = extractYear(loc);
        if (year) yearCountMap[year] = (yearCountMap[year] || 0) + 1;
        const continent = getContinent(loc.country);
        continentCountMap[continent] = (continentCountMap[continent] || 0) + 1;
    });

    const yearEntries = Object.entries(yearCountMap).sort((a, b) => b[1] - a[1] || String(b[0]).localeCompare(String(a[0])));
    const continentEntries = Object.entries(continentCountMap).sort((a, b) => b[1] - a[1]);

    if (yearEntries.length) {
        bestYear = yearEntries[0];
        annualEl.textContent = `${bestYear[0]} 是目前最密集的一年，共 ${bestYear[1]} 筆旅程。`;
        if (annualBadge) annualBadge.textContent = `Peak ${bestYear[0]}`;
    } else {
        annualEl.textContent = '目前沒有足夠日期資料可形成年度趨勢。';
        if (annualBadge) annualBadge.textContent = 'Trend';
    }

    if (continentEntries.length) {
        const [continent, count] = continentEntries[0];
        const share = ((count / filteredLocs.length) * 100).toFixed(0);
        continentEl.textContent = `${continentLabelMap[continent] || continent} 目前占 ${share}% ，是你的主要目的地。`;
        if (continentBadge) continentBadge.textContent = `${share}% ${continentLabelMap[continent] || continent}`;
    } else {
        continentEl.textContent = '目前沒有足夠地區資料可形成洲別結構。';
        if (continentBadge) continentBadge.textContent = 'Mix';
    }
}

const originalRenderUI = renderUI;
renderUI = function(filteredLocations = getFilteredLocations()) {
    originalRenderUI(filteredLocations);
    updateActiveFilterSummary(filteredLocations);
    updateHeroMetrics(filteredLocations);
    updateChartInsights(filteredLocations);
    updateComposeHeader();
    updateMapModeLabel(currentMode);
    refreshDetailDrawer();
};

const originalSyncSubmitButtonUI = syncSubmitButtonUI;
syncSubmitButtonUI = function() {
    originalSyncSubmitButtonUI();
    updateComposeHeader();
};

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && appShellState.openSheet) {
        closeSheet();
    }
});

document.addEventListener('error', (event) => {
    const img = event.target;
    if (img && img.tagName === 'IMG' && img.dataset?.flagFallback) {
        const span = document.createElement('span');
        span.className = 'flag-fallback';
        span.setAttribute('aria-hidden', 'true');
        span.textContent = img.dataset.flagFallback;
        img.replaceWith(span);
    }
}, true);

document.addEventListener('DOMContentLoaded', () => {
    applyAccessibilityPreferences();
    handleSheetTriggers();
    initBottomTabs();
    updateComposeHeader();
    syncFilterShortcutState();
    updateMapModeLabel();
    const chipsRoot = document.getElementById('active-filter-chips');
    if (chipsRoot) chipsRoot.innerHTML = '<span class="filter-chip"><span>讀取旅程中…</span></span>';
    const mapScope = document.getElementById('map-scope');
    if (mapScope) mapScope.textContent = '讀取中…';
    checkAuth();
}, { once: true });
