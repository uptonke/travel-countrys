// Local overrides layered on top of the original full app core.
(function () {
    // ---------- Timeline vs city ranking ----------
    function installRankingUI() {
        document.querySelectorAll('[data-filter-sort]').forEach(el => el.remove());
        const sort = document.getElementById('sort-by');
        if (sort) sort.closest('.settings-row')?.remove();

        const logTitle = document.querySelector('#section-log .log-title');
        if (logTitle) logTitle.textContent = '旅遊時間軸';
        const filterBtn = document.querySelector('#section-log [data-open-sheet="filters"]');
        if (filterBtn) filterBtn.textContent = '篩選';
        const filterTitle = document.querySelector('#filters-sheet .panel-title');
        if (filterTitle) filterTitle.innerHTML = '<span class="panel-title-icon" aria-hidden="true">⚙️</span> 篩選';

        const insights = document.getElementById('section-insights');
        if (insights && !document.getElementById('city-ranking-list')) {
            const panel = document.createElement('details');
            panel.className = 'secondary-panel';
            panel.open = true;
            panel.innerHTML = '<summary class="secondary-panel-summary"><span>Vibe 城市排名</span><span class="secondary-panel-hint">全部旅程</span></summary><div class="city-ranking-shell"><div class="city-ranking-intro">重複造訪會合併；排名採最新一次評價，並顯示造訪次數與累計天數。</div><div id="city-ranking-list" class="city-ranking-list"></div><button type="button" id="ranking-toggle" class="sheet-secondary-btn" aria-controls="city-ranking-list" aria-expanded="false" hidden>顯示全部</button></div>';
            insights.appendChild(panel);
        }

    }

    function cityKey(loc) {
        const lat = parseFloat(loc?.lat), lng = parseFloat(loc?.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) return 'geo:' + lat.toFixed(2) + ',' + lng.toFixed(2);
        const norm = v => String(v || '').trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9\u3400-\u9fff]+/g,' ').trim();
        return 'text:' + norm(loc?.country) + '|' + norm(loc?.region);
    }

    function visitTime(loc) {
        const t = loc?.dateStart ? new Date(loc.dateStart).getTime() : NaN;
        return Number.isFinite(t) ? t : Number(loc?.id) || 0;
    }

    function cityRankingData(source = locations) {
        const map = new Map();
        source.forEach(loc => {
            const key = cityKey(loc);
            const days = calculateDays(loc.dateStart, loc.dateEnd);
            const t = visitTime(loc);
            const s = map.get(key) || {visits:0,totalDays:0,latest:null,latestTime:-Infinity,best:Infinity};
            s.visits += 1;
            s.totalDays += days;
            const rank = parseInt(loc.ranking,10);
            if (Number.isFinite(rank)) s.best = Math.min(s.best, rank);
            if (!s.latest || t >= s.latestTime) {
                s.latest = loc;
                s.latestTime = t;
            }
            map.set(key,s);
        });
        return [...map.values()]
            .map(s => ({...s, rank:Number.isFinite(parseInt(s.latest?.ranking,10)) ? parseInt(s.latest.ranking,10) : s.best}))
            .filter(s => s.latest)
            .sort((a,b) => (a.rank || 9999) - (b.rank || 9999) || b.totalDays - a.totalDays);
    }

    let expanded = false;
    function renderCityRanking() {
        const root = document.getElementById('city-ranking-list');
        if (!root) return;
        const cities = cityRankingData(locations);
        const toggle = document.getElementById('ranking-toggle');
        toggle.hidden = cities.length <= 10;
        toggle.textContent = expanded ? '只顯示前 10 名' : '顯示全部 ' + cities.length + ' 座城市';
        toggle.setAttribute('aria-expanded', String(expanded));
        if (!cities.length) {
            root.innerHTML = '<div class="city-ranking-empty">目前沒有城市排名。</div>';
            return;
        }
        root.innerHTML = (expanded ? cities : cities.slice(0, 10)).map(s => {
            const l = s.latest;
            const rank = Number.isFinite(s.rank) ? '#' + s.rank : '—';
            return '<button type="button" class="city-rank-card" data-city-rank-log-id="' + l.id + '"><span class="city-rank-number">' + rank + '</span><span class="city-rank-main"><span class="city-rank-place">' + getFlag(l.country) + ' ' + escapeHTML(formatPlaceName(l.region)) + '</span><span class="city-rank-meta">' + escapeHTML(formatPlaceName(l.country)) + ' · ' + s.visits + ' 次造訪 · 累計 ' + s.totalDays + ' 天</span></span><span class="city-rank-chevron" aria-hidden="true">›</span></button>';
        }).join('');
    }

    installRankingUI();
    document.getElementById('ranking-toggle')?.addEventListener('click', () => {
        expanded = !expanded;
        renderCityRanking();
        document.getElementById('city-ranking-list').scrollIntoView({ block: 'start' });
    });
    document.getElementById('city-ranking-list')?.addEventListener('click', e => {
        const card = e.target.closest('[data-city-rank-log-id]');
        if (card && typeof openLogDetail === 'function') openLogDetail(Number(card.dataset.cityRankLogId));
    });

    const coreRenderAll = typeof renderAll === 'function' ? renderAll : null;
    if (coreRenderAll) {
        renderAll = function(...args) {
            const result = coreRenderAll.apply(this, args);
            renderCityRanking();
            return result;
        };
    }

    // Remove ranking badge from timeline rows; ranking now lives in Insights.
    buildLogItemHTML = function(loc, days) {
        const place = escapeHTML(formatPlaceName(loc.region));
        return '<div class="log-item-main" role="button" tabindex="0" aria-label="查看旅程詳情 ' + place + '"><div class="log-item-info"><div class="log-item-place">' + getFlag(loc.country) + ' ' + place + '</div><div class="log-item-meta">' + escapeHTML(formatPlaceName(loc.country)) + ' · ' + days + ' 天</div><div class="log-date">' + UI_TEXT.popup.date + ' ' + escapeHTML(buildDateRangeLabel(loc)) + '</div></div><div class="log-item-side"><span class="log-chevron" aria-hidden="true">›</span></div></div><div class="action-group"><button type="button" class="action-btn edit-btn" data-action="edit" data-id="' + loc.id + '" aria-label="編輯 ' + place + '">' + UI_TEXT.log.edit + '</button><button type="button" class="action-btn delete-btn" data-action="delete" data-id="' + loc.id + '" aria-label="刪除 ' + place + '">' + UI_TEXT.log.delete + '</button></div>';
    };

    // ---------- Date validation fix ----------
    const startInput = document.getElementById('input-date-start');
    const endInput = document.getElementById('input-date-end');
    const trackerForm = document.getElementById('tracker-form');

    function syncEndDateMinimum({repairValue = false} = {}) {
        if (!startInput || !endInput) return;
        const start = startInput.value || '';
        if (start) endInput.min = start;
        else endInput.removeAttribute('min');
        endInput.setCustomValidity('');
        if (repairValue && start && endInput.value && endInput.value < start) endInput.value = start;
    }

    startInput?.addEventListener('input', () => syncEndDateMinimum());
    startInput?.addEventListener('change', () => syncEndDateMinimum({repairValue:true}));

    const originalEditLocation = typeof editLocation === 'function' ? editLocation : null;
    if (originalEditLocation) {
        editLocation = function(id) {
            originalEditLocation(id);
            syncEndDateMinimum();
        };
    }

    trackerForm?.addEventListener('reset', () => {
        requestAnimationFrame(() => {
            endInput?.removeAttribute('min');
            endInput?.setCustomValidity('');
        });
    });

    syncEndDateMinimum();
})();