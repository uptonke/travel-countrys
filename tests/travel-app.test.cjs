const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const row = {
    id: 42, date_start: '2026-01-20', date_end: '2026-01-22', date_range: '1/20 – 1/22',
    country: 'Japan', region: 'Tokyo', ranking: '3', lat: 35.6, lng: 139.7,
    geojson: { type: 'Point', coordinates: [139.7, 35.6] }
};

function element(id = '') {
    const listeners = new Map();
    const children = [];
    return {
        id, value: '', disabled: false, style: {}, listeners, children, options: [],
        classList: { add() {}, remove() {}, contains() { return true; }, toggle() {} },
        addEventListener(type, listener) {
            listeners.set(type, [...(listeners.get(type) || []), listener]);
        },
        emit(type, values = {}) {
            return Promise.all((listeners.get(type) || []).map(visit =>
                visit.call(this, { target: this, preventDefault() {}, ...values })));
        },
        appendChild(child) { children.push(child); },
        replaceChildren() { children.length = 0; },
        contains(child) { return child === this || children.includes(child); },
        querySelector() { return null; },
        closest() { return null; },
        setAttribute() {}, removeAttribute() {}, setCustomValidity() {}, focus() {},
        reset() { return this.emit('reset'); }
    };
}

function setup(rows = [row], { installUI = false, pageLimit = Infinity, cartoKey } = {}) {
    const db = new Map(rows.map(r => [r.id, { ...r }]));
    const dbCalls = [];
    const ui = new Map();
    const view = id => {
        if (!ui.has(id)) ui.set(id, element(id));
        return ui.get(id);
    };
    let authChecks = 0;
    let renders = 0;
    let queryError = null;
    const document = Object.assign(element(), {
        getElementById: view,
        body: element('body'),
        querySelectorAll(selector) {
            return selector === '[data-open-sheet]' ? [view('topbar-open-compose')] : [];
        },
        querySelector(selector) {
            return selector === 'meta[name="carto-basemaps-key"]' && cartoKey ? { content: cartoKey } : null;
        },
        createElement() { return element(); }
    });
    const map = { zoomControl: { setPosition() {} }, setView() { return this; }, flyTo() {} };
    const layer = () => ({ addTo() { return this; } });

    function query(action, value, options) {
        const state = { action, value, options, count: options?.count, limit: pageLimit };
        const builder = {
            select(_columns, selectOptions) { state.count = selectOptions?.count; return this; },
            order() { return this; },
            limit(limit) { state.limit = Math.min(limit, pageLimit); return this; },
            gt(_column, value) { state.after = value; return this; },
            eq(_column, value) { state.id = value; return this; },
            single() { state.single = true; return this; },
            maybeSingle() { state.single = true; return this; },
            async then(resolve, reject) {
                try {
                    dbCalls.push(state);
                    if (queryError) return resolve({ error: queryError });
                    if (state.action === 'insert' && db.has(value.id)) {
                        return resolve({ error: { code: '23505', message: 'Duplicate ID' } });
                    }
                    if (state.action === 'insert') db.set(value.id, value);
                    if (state.action === 'update' && db.has(state.id)) {
                        db.set(state.id, { ...db.get(state.id), ...value });
                    }
                    if (state.action === 'upsert') value.forEach(row => db.set(row.id, row));
                    const data = state.single
                        ? db.get(state.id ?? value?.id) ?? null
                        : [...db.values()].filter(row => state.after == null || row.id > state.after)
                            .sort((a, b) => a.id - b.id).slice(0, state.limit);
                    return resolve({ data, error: null, count: state.count === 'exact' ? db.size : null });
                } catch (error) {
                    return reject(error);
                }
            }
        };
        return builder;
    }

    const session = { access_token: 'test-session' };
    const context = vm.createContext({
        document,
        window: { location: { protocol: 'https:', hostname: 'example.invalid' }, addEventListener() {} },
        console: { error() {}, warn() {} },
        L: { map: () => map, tileLayer: (url, options) => ({ ...layer(), url, options }), layerGroup: layer },
        supabase: { createClient: () => ({
            auth: { async getSession() { authChecks++; return { data: { session } }; } },
            from: () => ({
                select: (_columns, options) => query('select', null, options),
                insert: values => query('insert', values),
                update: values => query('update', values),
                upsert: values => query('upsert', values)
            })
        }) },
        AbortController, URLSearchParams, setTimeout, clearTimeout,
        crypto: require('node:crypto').webcrypto,
        fetch: async () => { throw new Error('Offline test'); },
        renderSpy() { renders++; }
    });
    const run = code => vm.runInContext(code, context);
    const load = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
    ['travel-data.js', 'app-core-travel-db.js'].forEach(load);
    if (installUI) ['app-overrides-v2.js', 'timeline-v3.js'].forEach(load);
    run('renderAll = renderSpy; renderUI = () => {}; showToast = () => {};');
    return {
        run, context, document, db, dbCalls, view,
        get authChecks() { return authChecks; },
        get renders() { return renders; },
        failWrites(error) { queryError = error; },
        importRows(rows) { return view('import-file').emit('change', { target: {
            files: [{ text: async () => JSON.stringify(rows) }], value: ''
        } }); }
    };
}

test('anonymous maps use real relief tiles within their native zoom range', () => {
    const app = setup();
    const raster = app.run('rasterBasemap');
    assert.equal(raster.url, 'https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png');
    assert.equal(raster.options.maxNativeZoom, 6);
    assert.equal(raster.options.maxZoom, 18);
    assert.equal(app.view('basemap-label').textContent, 'Natural Earth · 地形');
});

test('configured CARTO maps keep Dark and encode the public key', () => {
    const app = setup([], { cartoKey: 'test&only' });
    assert.match(app.run('rasterBasemap.url'), /cartocdn\.com\/dark_all\/.*\?key=test%26only$/);
    assert.equal(app.view('basemap-label').textContent, 'CartoDB Dark');
});

test('deferred local scripts initialize auth and controls once', async () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]+)\bsrc="([^"]+)"/g)];
    const localScripts = scripts.filter(([, , src]) => !src.startsWith('http'));
    assert.deepEqual(localScripts.map(([, , src]) => src.split('?')[0]), [
        'travel-data.js', 'app-core-travel-db.js', 'app-overrides-v2.js', 'basemap-v2.js', 'timeline-v3.js'
    ]);
    assert(localScripts.every(([, attrs]) => /\bdefer\b/.test(attrs)));
    const app = setup([row], { installUI: true });
    await app.document.emit('DOMContentLoaded');
    assert.equal(app.authChecks, 1);
    assert.equal(app.view('topbar-open-compose').listeners.get('click').length, 1);
    assert.equal(app.view('btn-timeline').listeners.get('click').length, 1);
});

test('reads records across small API pages even when world boundaries fail', async () => {
    const app = setup([row, { ...row, id: 43 }, { ...row, id: 44 }], { pageLimit: 1 });
    await app.run('initApp()');
    assert.equal(app.run('locations.length'), 3);
    assert.equal(app.renders, 1);
    assert.deepEqual(app.dbCalls.map(call => call.after ?? null), [null, 42, 43]);
});

test('restores database and browser backups without hiding existing rows', async () => {
    const app = setup();
    await app.run('initApp()');
    await app.importRows([
        { ...row, id: 43 },
        { id: 44, region: 'Kyoto', country: 'Japan', dateStart: '2026-02-04',
            dateEnd: '2026-02-06', rating: 2 }
    ]);
    assert.equal(app.db.get(43).date_start, '2026-01-20');
    assert.equal(app.db.get(44).date_end, '2026-02-06');
    assert.equal(app.db.get(44).ranking, '2');
    assert.equal(app.run('locations.length'), 3);
    await app.importRows([{ ...row, id: 45 }, { ...row, id: 45 }]);
    assert.equal(app.db.has(45), false);
    assert.equal(app.view('btn-import-open').disabled, false);
});

test('a failed import unlocks the controls and leaves the visible records intact', async () => {
    const app = setup();
    await app.run('initApp()');
    app.failWrites({ message: 'Test failure' });
    await app.importRows([{ ...row, id: 43 }]);
    assert.equal(app.view('btn-import-open').disabled, false);
    assert.equal(app.run('travelWritePending'), false);
    assert.equal(app.run('locations.length'), 1);
    assert.equal(app.db.size, 1);
});

test('edits keep coordinates for an unchanged place and cannot switch records mid-save', async () => {
    const app = setup([{ ...row, lng: 0 }, { ...row, id: 43, region: 'Kyoto' }]);
    await app.run('initApp()');
    app.run('openComposeSheet = () => {}; fetchRegionBoundary = () => { throw Error("Unexpected lookup"); }; editLocation(42);');
    app.view('input-ranking').value = '1';
    await app.view('tracker-form').emit('submit');
    assert.equal(app.db.get(42).ranking, '1');
    assert.equal(app.db.get(42).lng, 0);

    app.run('editLocation(42); fetchRegionBoundary = () => new Promise(resolve => { globalThis.finishLookup = resolve; });');
    app.view('input-region').value = 'Osaka';
    const pending = app.view('tracker-form').emit('submit');
    app.run('editLocation(43); finishLookup({ country: "Japan", lat: 34.7, lng: 135.5, geojson: null });');
    await pending;
    assert.equal(app.db.get(42).region, 'Osaka');
    assert.equal(app.db.get(43).region, 'Kyoto');
});

test('new trips use INSERT and preserve other records on an ID conflict', async () => {
    const app = setup();
    await app.run('initApp()');
    app.run('generateTravelId = () => 42; fetchRegionBoundary = async () => ({ country: "Japan", lat: 34.7, lng: 135.5, geojson: null });');
    app.view('input-region').value = 'Osaka';
    app.view('input-country').value = 'Japan';
    app.view('input-date-start').value = '2026-01-20';
    app.view('input-date-end').value = '2026-01-22';
    app.view('input-ranking').value = '1';
    await app.view('tracker-form').emit('submit');
    assert.equal(app.db.get(42).region, 'Tokyo');
    assert(app.dbCalls.some(call => call.action === 'insert'));
    app.run('generateTravelId = () => 43;');
    await app.view('tracker-form').emit('submit');
    assert.equal(app.db.get(43).region, 'Osaka');
});

test('city lookup runs on search and saves the selected candidate without a second lookup', async () => {
    const app = setup([]);
    app.run('globalThis.lookups = 0; apiFetch = async () => { lookups++; return ['
        + '{name: "Osaka", address: {country: "Japan"}, lat: "34.7", lon: "135.5"}'
        + ']; }; fetchRegionBoundary = () => { throw Error("Unexpected lookup"); };');
    app.view('input-region').value = 'Osaka';
    await app.view('input-region').emit('input');
    assert.equal(app.run('lookups'), 0);
    await app.view('btn-search-place').emit('click');
    await app.view('autocomplete-list').children[0].emit('click');

    app.view('input-date-start').value = '2026-01-20';
    app.view('input-date-end').value = '2026-01-22';
    app.view('input-ranking').value = '1';
    await app.view('tracker-form').emit('submit');
    assert.equal(app.run('lookups'), 1);
    const saved = [...app.db.values()][0];
    assert.equal(saved.country, 'Japan');
    assert.equal(saved.lat, 34.7);
});

test('AI uses the signed-in session and re-enables the button when its modal is dismissed', async () => {
    const app = setup();
    await app.run('initApp()');
    app.run('apiFetch = async (_url, { headers }) => { globalThis.sentAuthorization = headers.Authorization; '
        + 'return { analysis: "A", recommend_country: "Japan", recommend_city: "Osaka", reason: "B" }; };');
    const pending = app.run('recommendNext()');
    await new Promise(setImmediate);
    assert.equal(app.run('sentAuthorization'), 'Bearer test-session');
    assert.equal(app.view('btn-ai').disabled, true);
    await app.view('app-modal-close').emit('click');
    await pending;
    assert.equal(app.view('btn-ai').disabled, false);
});

test('calendar dates survive local time zone changes and display names are escaped', () => {
    const app = setup();
    assert.equal(app.run('formatDisplayDate("2026-01-20")'), '2026/01/20');
    assert.equal(app.run('dateOnly("2026-02-31")'), '');
    assert.equal(app.run('escapeHTML("A & B")'), 'A &amp; B');
});

test('closing an edit releases the old record and restores the opener', async () => {
    const app = setup();
    await app.run('initApp()');
    let focused = false;
    app.document.activeElement = { isConnected: true, focus() { focused = true; } };
    app.run("editLocation(42); closeSheet('compose')");
    assert.equal(focused, true);
    app.run('openComposeSheet()');
    assert.equal(app.run('editingId'), null);
    assert.equal(app.dbCalls.length, 1);
    assert.match(app.view('boundary-status').textContent, /失敗/);
});

test('country drill-down respects the selected year and mode legends are exclusive', async () => {
    const app = setup([row, { ...row, id: 43, date_start: '2025-01-01', date_end: '2025-01-02' }]);
    await app.run('initApp()');
    app.view('filter-year').value = '2025';
    assert.equal(app.run("getCountryLocations('Japan').length"), 1);
    assert.equal(app.run("getCountryLocations('Japan')[0].id"), 43);
    for (const mode of ['country', 'region', 'heat']) {
        app.run("updateMapModeLabel('" + mode + "')");
        for (const key of ['country', 'region', 'heat']) {
            assert.equal(app.view('legend-' + key).hidden, key !== mode);
        }
    }
});

require('./atlas-layout.cjs');
require('./basemap.cjs');
