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
        if (filterTitle) filterTitle.innerHTML = '<span class="panel-title-icon">⚙️</span> 篩選';

        const insights = document.getElementById('section-insights');
        if (insights && !document.getElementById('city-ranking-list')) {
            const panel = document.createElement('details');
            panel.className = 'secondary-panel';
            panel.open = true;
            panel.innerHTML = '<summary class="secondary-panel-summary"><span>Vibe 城市排名</span><span class="secondary-panel-hint">每座城市只出現一次</span></summary><div class="city-ranking-shell"><div class="city-ranking-intro">重複造訪會合併；排名採最新一次評價，並顯示造訪次數與累計天數。</div><div id="city-ranking-list" class="city-ranking-list"></div></div>';
            insights.querySelector('.secondary-panel')?.before(panel) || insights.appendChild(panel);
        }

        if (!document.getElementById('city-ranking-style')) {
            const style = document.createElement('style');
            style.id = 'city-ranking-style';
            style.textContent = '.city-ranking-shell{padding:6px 0 2px}.city-ranking-intro{color:var(--text-sub);font-size:12px;line-height:1.65;margin:0 2px 12px}.city-ranking-list{display:grid;gap:8px}.city-rank-card{width:100%;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.035);color:var(--text-main);border-radius:16px;padding:13px 14px;display:grid;grid-template-columns:48px 1fr 18px;align-items:center;gap:10px;text-align:left;cursor:pointer;font:inherit}.city-rank-number{font-family:"JetBrains Mono",monospace;font-size:15px;font-weight:700;color:var(--gold,#f5c842)}.city-rank-main{min-width:0;display:grid;gap:4px}.city-rank-place{font-weight:700;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.city-rank-meta{color:var(--text-sub);font-size:11px}.city-rank-chevron{color:var(--text-sub);font-size:22px}.city-ranking-empty{padding:18px;color:var(--text-sub);text-align:center;border:1px dashed rgba(255,255,255,.08);border-radius:14px}';
            document.head.appendChild(style);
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

    function renderCityRanking() {
        const root = document.getElementById('city-ranking-list');
        if (!root) return;
        const cities = cityRankingData(locations);
        if (!cities.length) {
            root.innerHTML = '<div class="city-ranking-empty">目前沒有城市排名。</div>';
            return;
        }
        root.innerHTML = cities.map(s => {
            const l = s.latest;
            const rank = Number.isFinite(s.rank) ? '#' + s.rank : '—';
            return '<button type="button" class="city-rank-card" data-city-rank-log-id="' + l.id + '"><span class="city-rank-number">' + rank + '</span><span class="city-rank-main"><span class="city-rank-place">' + getFlag(l.country) + ' ' + escapeHTML(formatPlaceName(l.region)) + '</span><span class="city-rank-meta">' + escapeHTML(formatPlaceName(l.country)) + ' · ' + s.visits + ' 次造訪 · 累計 ' + s.totalDays + ' 天</span></span><span class="city-rank-chevron">›</span></button>';
        }).join('');
    }

    installRankingUI();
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
        return '<div class="log-item-main"><div class="log-item-info"><div class="log-item-place">' + getFlag(loc.country) + ' ' + escapeHTML(formatPlaceName(loc.region)) + '</div><div class="log-item-meta">' + escapeHTML(formatPlaceName(loc.country)) + ' · ' + days + ' 天</div><div class="log-date">' + UI_TEXT.popup.date + ' ' + escapeHTML(buildDateRangeLabel(loc)) + '</div></div><div class="log-item-side"><span class="log-chevron">›</span></div></div><div class="action-group"><button class="action-btn edit-btn" data-action="edit" data-id="' + loc.id + '">' + UI_TEXT.log.edit + '</button><button class="action-btn delete-btn" data-action="delete" data-id="' + loc.id + '">' + UI_TEXT.log.delete + '</button></div>';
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