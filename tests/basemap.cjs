const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'basemap-v2.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup({ webgl = true, scriptError = false } = {}) {
    const raster = {};
    const layers = new Set([raster]);
    const timers = new Set();
    const label = { textContent: 'Natural Earth · 地形' };
    const buttons = [];
    const candidates = [];
    let saved;
    const mapMain = {
        hasLayer: layer => layers.has(layer),
        removeLayer(layer) {
            layer.onRemove?.();
            layers.delete(layer);
        }
    };
    const L = {
        maplibreGL({ style }) {
            const container = { style: {}, remove() { this.removed = true; } };
            const layer = {
                style, getContainer: () => container,
                getMaplibreMap() { return this.gl; },
                addTo() {
                    layers.add(this); // Leaflet registers the layer before bridge onAdd.
                    if (!webgl) throw Error('Failed to initialize WebGL');
                    this.gl = new EventEmitter();
                    this.gl.remove = () => container.remove();
                },
                onRemove() { this.gl.remove(); }
            };
            candidates.push(layer);
            return layer;
        },
        Control: { extend: spec => class { addTo() { spec.onAdd(); } } },
        DomUtil: { create: () => ({ setAttribute() {}, appendChild: b => buttons.push(b) }) },
        DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} }
    };
    const document = {
        scripts: [], styleSheets: [],
        head: { appendChild(node) { if (node.src) node.dispatchEvent(new Event('error')); } },
        getElementById: id => id === 'basemap-label' ? label : null,
        querySelectorAll: () => buttons,
        createElement: () => Object.assign(new EventTarget(), {
            dataset: {}, classList: { toggle() {} },
            setAttribute(key, value) { this[key] = value; }
        })
    };
    const done = vm.runInNewContext(source, {
        document, mapMain, L, rasterBasemap: raster, window: scriptError ? {} : { maplibregl: {} },
        localStorage: { getItem: () => null, setItem: (_, value) => { saved = value; } },
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn)
    });
    await flush();
    return { done, layers, raster, timers, candidates, label, buttons, saved: () => saved };
}

for (const failure of ['WebGL', 'script', 'style', 'timeout']) {
    test('Raster survives ' + failure + ' failure without a stale bridge', async () => {
        const app = await setup({ webgl: failure !== 'WebGL', scriptError: failure === 'script' });
        const [layer] = app.candidates;
        if (failure === 'style') layer.gl.emit('error', Error('style unavailable'));
        if (failure === 'timeout') app.timers.forEach(fn => fn());
        await app.done;
        assert.deepEqual([...app.layers], [app.raster]);
        assert.equal(app.label.textContent, 'Natural Earth · 地形');
        assert.equal(app.buttons.length, 0);
        assert.equal(app.timers.size, 0);
        if (failure === 'WebGL') assert.ok(layer.getContainer().removed);
        if (layer?.gl) assert.deepEqual(layer.gl.eventNames(), []);
    });
}

test('only a rendered candidate replaces raster or commits a style', async () => {
    const app = await setup();
    const [dark] = app.candidates;
    dark.gl.emit('styledata');
    await flush();
    assert.ok(app.layers.has(app.raster));
    assert.equal(dark.getContainer().style.visibility, 'hidden');
    assert.equal(app.label.textContent, 'Natural Earth · 地形');
    dark.gl.emit('load');
    await app.done;
    assert.deepEqual([...app.layers], [dark]);
    assert.deepEqual(dark.gl.eventNames(), []);
    const [first, second] = app.buttons;
    second.dispatchEvent(new Event('click'));
    assert.ok(second.disabled);
    assert.equal(first['aria-pressed'], 'true');
    app.candidates[1].gl.emit('error', Error('style failed'));
    await flush();
    assert.deepEqual([...app.layers], [dark]);
    assert.equal(app.saved(), undefined);
    assert.equal(app.label.textContent, 'OpenFreeMap · Dark');
    assert.equal(second.disabled, false);
    second.dispatchEvent(new Event('click'));
    const next = app.candidates[2];
    assert.match(next.style, /styles\/positron$/);
    next.gl.emit('load');
    await flush();
    assert.deepEqual([...app.layers], [next]);
    assert.equal(app.saved(), 'positron');
    assert.equal(app.label.textContent, 'OpenFreeMap · Positron');
    assert.equal(second['aria-pressed'], 'true');
    assert.equal(first['aria-pressed'], 'false');
});
