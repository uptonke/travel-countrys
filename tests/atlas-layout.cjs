// Offline Chrome smoke test. Use real application markup, CSS and controls in
// fixed-width frames so the browser's minimum window width cannot mask issues.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

function fixtures() {
    window.supabase = { createClient: () => ({
        auth: { getSession: async () => ({ data: { session: null } }) }
    }) };
    const layer = () => ({ addTo() { return this; }, clearLayers() {} });
    window.L = {
        map: () => ({ setView() { return this; }, zoomControl: { setPosition() {} }, addLayer() {} }),
        layerGroup: layer, tileLayer: layer
    };
}

function checkAtlas() {
    const $ = id => document.getElementById(id);
    const check = (ok, name) => { if (!ok) throw Error(name); };
    try {
        $('login-overlay').style.display = 'none';
        syncOverlayFocus();
        locations = Array.from({ length: 14 }, (_, i) => ({
            id: i + 1, region: 'Example ' + i, country: 'Japan', ranking: i + 1,
            dateStart: '2026-01-01', dateEnd: '2026-01-02'
        }));
        renderAll();
        const nav = document.querySelector('nav');
        const map = $('map-main').getBoundingClientRect();
        const rect = nav.getBoundingClientRect();
        check(getComputedStyle(nav).position === 'fixed' && rect.bottom <= innerHeight && rect.top > 0, 'navigation');
        check(map.top < innerHeight * 0.45 && map.height >= 295, 'map ' + map.top);
        check(document.documentElement.scrollWidth <= innerWidth, 'overflow');
        check($('log-list').scrollHeight <= $('log-list').clientHeight + 1, 'nested scroll');
        check($('city-ranking-list').childElementCount === 10, 'top ten');
        $('ranking-toggle').click();
        check($('city-ranking-list').childElementCount === 14, 'all cities');
        check($('annualChart-text').textContent.includes('14 筆'), 'chart fallback');
        const trigger = $('topbar-open-filters');
        trigger.focus();
        trigger.click();
        check(document.activeElement === $('search-log'), 'search focus');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(document.activeElement === trigger, 'return focus');
        editLocation(1);
        document.querySelector('[data-close-sheet="compose"]').click();
        $('topbar-open-compose').click();
        check(editingId === null && !$('input-region').value, 'edit reset');
        return 'ok';
    } catch (error) {
        return error.message;
    }
}

test('Chrome atlas layout and keyboard controls', { skip: !process.env.GITHUB_ACTIONS && !process.env.CHROME_BIN }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'travel-ui-'));
    const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    try {
        const html = read('index.html').replace(/<link[^>]*>|<script[^>]*><\/script>/g, '')
            .replace('</head>', () => '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'"><style>' + read('style.css') + '</style></head>');
        const scripts = ['travel-data.js', 'app-core-travel-db.js', 'app-overrides-v2.js', 'timeline-v3.js']
            .map(file => '<script>' + read(file) + '</script>').join('');
        const page = html.replace('</body>', () => '<script>(' + fixtures + ')()</script>' + scripts + '</body>');
        const widths = [375, 390, 768, 1280];
        const frames = widths.map(w => '<iframe height="812" width="' + w + '"></iframe>').join('');
        const runner = frames + '<script>for(const frame of document.querySelectorAll("iframe")){' +
            'frame.onload=()=>{frame.dataset.result=frame.contentWindow.checkAtlas()};frame.srcdoc=' +
            JSON.stringify(page.replace('</body>', () => '<script>' + checkAtlas + '</script></body>')).replaceAll('<', '\\u003c') +
            '}</script>';
        const file = path.join(tmp, 'index.html');
        fs.writeFileSync(file, runner);
        const output = execFileSync(process.env.CHROME_BIN || 'google-chrome', [
            '--headless', '--disable-background-networking', '--disable-gpu', '--no-first-run',
            '--user-data-dir=' + tmp, '--virtual-time-budget=4000', '--dump-dom', pathToFileURL(file).href
        ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
        const results = Array.from(output.matchAll(/data-result="([^"]*)"/g), match => match[1]);
        assert.deepEqual(results, widths.map(() => 'ok'));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
});
