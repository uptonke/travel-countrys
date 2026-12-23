// Timeline playback v3: fade completed route, highlight active leg, support pause and scrubbing.
(function () {
    let activeTimelineRun = null;

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const toRad = deg => deg * Math.PI / 180;
    const toDeg = rad => rad * 180 / Math.PI;
    const SLIDER_MAX = 1000;

    function dateValue(value) {
        if (!value) return NaN;
        const time = new Date(value + 'T12:00:00').getTime();
        return Number.isFinite(time) ? time : NaN;
    }

    function samePlace(a, b) {
        const norm = value => String(value || '').trim().toLowerCase();
        return norm(a?.country) === norm(b?.country) && norm(a?.region) === norm(b?.region);
    }

    function buildTimelineStops(source) {
        const valid = [...source]
            .filter(loc => Number.isFinite(parseFloat(loc.lat)) && Number.isFinite(parseFloat(loc.lng)) && dateValue(loc.dateStart))
            .sort((a, b) => dateValue(a.dateStart) - dateValue(b.dateStart) || dateValue(a.dateEnd) - dateValue(b.dateEnd));

        const stops = [];
        valid.forEach(loc => {
            stops.push(loc);

            // A one-day excursion inside a longer base stay returns to that base automatically.
            if (loc.dateStart && loc.dateStart === loc.dateEnd) {
                const day = dateValue(loc.dateStart);
                const base = valid
                    .filter(candidate => candidate !== loc && !samePlace(candidate, loc))
                    .filter(candidate => {
                        const start = dateValue(candidate.dateStart);
                        const end = dateValue(candidate.dateEnd || candidate.dateStart);
                        return Number.isFinite(start) && Number.isFinite(end) && start < day && end >= day;
                    })
                    .sort((a, b) => dateValue(b.dateStart) - dateValue(a.dateStart))[0];

                if (base) {
                    stops.push({
                        ...base,
                        id: 'return-' + String(loc.id) + '-' + String(base.id),
                        dateStart: loc.dateEnd,
                        dateEnd: loc.dateEnd,
                        syntheticReturn: true,
                        returnFrom: loc.region
                    });
                }
            }
        });

        return stops.filter((stop, index, all) => index === 0 || !samePlace(stop, all[index - 1]) || stop.syntheticReturn);
    }

    function haversineKm(a, b) {
        if (typeof turf !== 'undefined' && turf.distance && turf.point) {
            try {
                return turf.distance(turf.point([a[1], a[0]]), turf.point([b[1], b[0]]));
            } catch (_) {}
        }
        const R = 6371;
        const lat1 = toRad(a[0]), lat2 = toRad(b[0]);
        const dLat = lat2 - lat1;
        const dLng = toRad(b[1] - a[1]);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    function greatCirclePoint(start, end, fraction) {
        const lat1 = toRad(start[0]);
        const lon1 = toRad(start[1]);
        const lat2 = toRad(end[0]);
        const lon2 = toRad(end[1]);
        const cosD = clamp(
            Math.sin(lat1) * Math.sin(lat2) + Math.cos(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1),
            -1,
            1
        );
        const d = Math.acos(cosD);
        if (d < 1e-8) return [start[0], start[1]];
        const sinD = Math.sin(d);
        const a = Math.sin((1 - fraction) * d) / sinD;
        const b = Math.sin(fraction * d) / sinD;
        const x = a * Math.cos(lat1) * Math.cos(lon1) + b * Math.cos(lat2) * Math.cos(lon2);
        const y = a * Math.cos(lat1) * Math.sin(lon1) + b * Math.cos(lat2) * Math.sin(lon2);
        const z = a * Math.sin(lat1) + b * Math.sin(lat2);
        return [toDeg(Math.atan2(z, Math.sqrt(x * x + y * y))), toDeg(Math.atan2(y, x))];
    }

    function unwrapLng(lng, reference) {
        let result = lng;
        while (result - reference > 180) result -= 360;
        while (result - reference < -180) result += 360;
        return result;
    }

    function cameraZoomForDistance(distanceKm) {
        if (distanceKm < 35) return 9;
        if (distanceKm < 120) return 8;
        if (distanceKm < 350) return 7;
        if (distanceKm < 900) return 6;
        if (distanceKm < 2200) return 5;
        if (distanceKm < 5000) return 4;
        return 3;
    }

    function segmentDuration(distanceKm, reducedMotion) {
        if (reducedMotion) return 180;
        return clamp(900 + Math.log1p(Math.max(0, distanceKm)) * 235, 1050, 3000);
    }

    function timelineDateLabel(loc) {
        const start = String(loc.dateStart || '').replaceAll('-', '/');
        const end = String(loc.dateEnd || loc.dateStart || '').replaceAll('-', '/');
        const range = start && end && start !== end ? start + ' – ' + end : start;
        return loc.syntheticReturn ? range + ' · 返回據點' : range;
    }

    function buildTimelineSegments(stops, reducedMotion) {
        const segments = [];
        let prevLng = parseFloat(stops[0].lng);

        for (let i = 1; i < stops.length; i += 1) {
            const from = stops[i - 1];
            const to = stops[i];
            const start = [parseFloat(from.lat), parseFloat(from.lng)];
            const end = [parseFloat(to.lat), parseFloat(to.lng)];
            const distanceKm = haversineKm(start, end);
            const sampleCount = Math.max(12, Math.min(48, Math.ceil(distanceKm / 120)));
            const points = [];
            let continuousLng = prevLng;

            for (let s = 0; s <= sampleCount; s += 1) {
                const t = s / sampleCount;
                const pt = greatCirclePoint(start, end, t);
                continuousLng = unwrapLng(pt[1], continuousLng);
                points.push([pt[0], continuousLng]);
            }

            prevLng = continuousLng;
            segments.push({
                fromIndex: i - 1,
                toIndex: i,
                from,
                to,
                start,
                end,
                points,
                distanceKm,
                duration: segmentDuration(distanceKm, reducedMotion)
            });
        }
        return segments;
    }

    function pointAlongSegment(seg, fraction) {
        const clamped = clamp(fraction, 0, 1);
        const scaled = clamped * (seg.points.length - 1);
        const idx = Math.min(seg.points.length - 2, Math.floor(scaled));
        const localT = scaled - idx;
        const a = seg.points[idx];
        const b = seg.points[idx + 1];
        return {
            point: [a[0] + (b[0] - a[0]) * localT, a[1] + (b[1] - a[1]) * localT],
            partial: [...seg.points.slice(0, idx + 1), [a[0] + (b[0] - a[0]) * localT, a[1] + (b[1] - a[1]) * localT]]
        };
    }

    function ensureTimelineUI() {
        if (!document.getElementById('timeline-v3-style')) {
            const style = document.createElement('style');
            style.id = 'timeline-v3-style';
            style.textContent = [
                '.map-container{position:relative}',
                '#timeline-playback-hud{display:none;padding:12px 14px 10px;border-top:1px solid rgba(255,255,255,.10);background:#121822;color:var(--text-main,#f5f7fb)}',
                '#timeline-playback-hud.is-visible{display:block}',
                ".timeline-hud-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.timeline-hud-kicker{font-family:'JetBrains Mono',monospace;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--text-dim,#929eb2);margin-bottom:2px}.timeline-hud-place{font-size:16px;font-weight:700;line-height:1.3}.timeline-hud-date{font-size:12px;color:var(--text-sub,#a3adbf);margin-top:2px}.timeline-hud-count{font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--blue-v4,#77c8ff);white-space:nowrap;padding-top:2px;font-variant-numeric:tabular-nums}",
                '.timeline-hud-controls{display:flex;align-items:center;gap:10px;margin-top:6px}',
                '.timeline-hud-btn{min-height:44px;min-width:64px;padding:0 12px;border-radius:10px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#f5f7fb;font:600 13px/1 Inter,"Noto Sans TC",sans-serif;cursor:pointer;white-space:nowrap}',
                '.timeline-hud-btn:hover{background:rgba(119,200,255,.14);border-color:rgba(119,200,255,.35)}',
                '.timeline-hud-btn--primary{background:rgba(119,200,255,.16);border-color:rgba(119,200,255,.4);color:#77c8ff}',
                '.timeline-hud-scrubber{--slider-track-size:6px;--slider-thumb-size:18px;--slider-track-color:rgba(255,255,255,.20);--slider-fill-color:#77c8ff;--slider-thumb-color:#ffd37a;--slider-progress:0%;appearance:none;-webkit-appearance:none;flex:1;min-width:0;height:44px;margin:0;padding:0;border:0;background:transparent;cursor:pointer}',
                '.timeline-hud-scrubber:focus-visible{outline:3px solid #77c8ff;outline-offset:2px;border-radius:8px}',
                '.timeline-hud-scrubber::-webkit-slider-runnable-track{height:var(--slider-track-size);border:0;border-radius:999px;background:linear-gradient(to right,var(--slider-fill-color) var(--slider-progress),var(--slider-track-color) var(--slider-progress))}',
                '.timeline-hud-scrubber::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:var(--slider-thumb-size);height:var(--slider-thumb-size);margin-top:calc((var(--slider-track-size) - var(--slider-thumb-size))/2);border:2px solid #0b1018;border-radius:50%;background:var(--slider-thumb-color)}',
                '.timeline-hud-scrubber::-moz-range-track{height:var(--slider-track-size);border:0;border-radius:999px;background:var(--slider-track-color)}',
                '.timeline-hud-scrubber::-moz-range-progress{height:var(--slider-track-size);border-radius:999px;background:var(--slider-fill-color)}',
                '.timeline-hud-scrubber::-moz-range-thumb{width:var(--slider-thumb-size);height:var(--slider-thumb-size);border:2px solid #0b1018;border-radius:50%;background:var(--slider-thumb-color)}',
                '.timeline-hud-pct{min-width:42px;text-align:right;font-family:"JetBrains Mono",monospace;font-size:12px;color:var(--text-sub,#a3adbf);font-variant-numeric:tabular-nums}',
                ".timeline-moving-marker{width:22px;height:22px;border-radius:50%;background:#ffd37a;border:3px solid rgba(255,255,255,.95);box-shadow:0 0 0 7px rgba(255,211,122,.20),0 5px 18px rgba(0,0,0,.45);position:relative}.timeline-moving-marker:after{content:'';position:absolute;inset:-10px;border:1px solid rgba(255,211,122,.40);border-radius:50%;animation:timelinePulse 1.15s ease-out infinite}@keyframes timelinePulse{0%{transform:scale(.72);opacity:.8}100%{transform:scale(1.45);opacity:0}}",
                '.timeline-arrival-label{color:#f5f7fb;background:rgba(14,18,27,.92);border:1px solid rgba(119,200,255,.35);border-radius:10px;padding:4px 7px;font-size:12px;font-weight:700;white-space:nowrap}',
                '#btn-timeline.timeline-is-running{background:rgba(255,211,122,.22);color:#ffd37a;border-color:rgba(255,211,122,.45)}',
                '@media (max-width:560px){#timeline-playback-hud{padding:10px 12px}.timeline-hud-place{font-size:15px}.timeline-hud-btn{min-width:56px;padding:0 10px}}',
                '@media (prefers-reduced-motion:reduce){.timeline-moving-marker:after{animation:none}}'
            ].join('');
            document.head.appendChild(style);
        }

        let hud = document.getElementById('timeline-playback-hud');
        if (!hud) {
            hud = document.createElement('div');
            hud.id = 'timeline-playback-hud';
            hud.setAttribute('role', 'region');
            hud.setAttribute('aria-label', '軌跡回放控制');
            hud.innerHTML = [
                '<div class="timeline-hud-top">',
                '<div><div class="timeline-hud-kicker"></div><div class="timeline-hud-place"></div><div class="timeline-hud-date"></div></div>',
                '<div class="timeline-hud-count"></div>',
                '</div>',
                '<div class="timeline-hud-controls">',
                '<button type="button" class="timeline-hud-btn timeline-hud-btn--primary" id="timeline-play-toggle">暫停</button>',
                '<input type="range" id="timeline-scrubber" class="timeline-hud-scrubber" min="0" max="' + SLIDER_MAX + '" step="1" value="0" aria-label="軌跡回放進度">',
                '<span class="timeline-hud-pct" id="timeline-hud-pct">0%</span>',
                '<button type="button" class="timeline-hud-btn" id="timeline-close-btn">結束</button>',
                '</div>'
            ].join('');

            const legend = document.getElementById('map-legend');
            const container = document.querySelector('.map-container');
            if (container && legend && legend.parentElement === container) {
                container.insertBefore(hud, legend);
            } else {
                container?.appendChild(hud);
            }

            const scrubber = hud.querySelector('#timeline-scrubber');
            scrubber?.addEventListener('input', () => {
                if (!activeTimelineRun) return;
                const nextProgress = clamp(Number(scrubber.value) / SLIDER_MAX, 0, 1);
                pauseRun(activeTimelineRun);
                renderRunProgress(activeTimelineRun, nextProgress, { followCamera: 'instant' });
            });
            scrubber?.addEventListener('change', () => {
                if (!activeTimelineRun) return;
                const nextProgress = clamp(Number(scrubber.value) / SLIDER_MAX, 0, 1);
                renderRunProgress(activeTimelineRun, nextProgress, { followCamera: 'instant' });
            });
            hud.querySelector('#timeline-play-toggle')?.addEventListener('click', () => {
                if (!activeTimelineRun) return;
                if (activeTimelineRun.playing) {
                    pauseRun(activeTimelineRun);
                } else {
                    if (activeTimelineRun.progress >= 1) {
                        renderRunProgress(activeTimelineRun, 0, { followCamera: 'instant' });
                    }
                    resumeRun(activeTimelineRun);
                }
            });
            hud.querySelector('#timeline-close-btn')?.addEventListener('click', () => {
                stopTimelineV3({ restoreRegions: true });
            });
        }
        return hud;
    }

    function addArrivalMarker(loc, latLng, group) {
        const marker = L.circleMarker(latLng, {
            radius: loc.syntheticReturn ? 4 : 5,
            weight: 2,
            color: loc.syntheticReturn ? '#929eb2' : '#77c8ff',
            fillColor: loc.syntheticReturn ? '#929eb2' : '#77c8ff',
            fillOpacity: loc.syntheticReturn ? 0.55 : 0.78,
            opacity: loc.syntheticReturn ? 0.55 : 0.78
        }).addTo(group);

        if (!loc.syntheticReturn) {
            const tooltip = document.createElement('span');
            tooltip.textContent = formatPlaceName(loc.region);
            marker.bindTooltip(tooltip, {
                permanent: false,
                direction: 'top',
                offset: [0, -6],
                className: 'timeline-arrival-label'
            });
            if (typeof buildTimelinePopup === 'function') marker.bindPopup(buildTimelinePopup(loc));
        }
        return marker;
    }

    function syncPlayButton(run) {
        const btn = run.hud?.querySelector('#timeline-play-toggle');
        if (!btn) return;
        if (run.playing) {
            btn.textContent = '暫停';
            btn.setAttribute('aria-label', '暫停軌跡回放');
        } else if (run.progress >= 1) {
            btn.textContent = '重播';
            btn.setAttribute('aria-label', '重新播放軌跡回放');
        } else {
            btn.textContent = '繼續';
            btn.setAttribute('aria-label', '繼續軌跡回放');
        }
    }

    function updateHudText(run, loc, stopIndex, progress01) {
        const hud = run.hud;
        if (!hud || !loc) return;
        const flag = typeof getFlagText === 'function' ? getFlagText(loc.country) : '📍';
        const place = loc.syntheticReturn ? '返回 ' + formatPlaceName(loc.region) : formatPlaceName(loc.region);
        const pct = Math.round(clamp(progress01, 0, 1) * 100);
        const total = run.stops.length;

        hud.querySelector('.timeline-hud-kicker').textContent =
            progress01 >= 1 ? '回放完成' : (run.playing ? '軌跡回放中' : '已暫停');
        hud.querySelector('.timeline-hud-place').textContent = flag + ' ' + place;
        hud.querySelector('.timeline-hud-date').textContent = timelineDateLabel(loc) + ' · ' + formatPlaceName(loc.country);
        hud.querySelector('.timeline-hud-count').textContent = (stopIndex + 1) + ' / ' + total;
        hud.querySelector('#timeline-hud-pct').textContent = pct + '%';

        const scrubber = hud.querySelector('#timeline-scrubber');
        if (scrubber) {
            scrubber.value = String(Math.round(clamp(progress01, 0, 1) * SLIDER_MAX));
            scrubber.style.setProperty('--slider-progress', (clamp(progress01, 0, 1) * 100).toFixed(2) + '%');
            scrubber.setAttribute('aria-valuetext', pct + '% · ' + (stopIndex + 1) + ' / ' + total + ' · ' + place);
        }
        syncPlayButton(run);
    }

    function syncArrivalMarkers(run, upToIndex) {
        while (run.arrivalCount > upToIndex + 1) {
            const removed = run.arrivalMarkers.pop();
            if (removed) run.arrivalGroup.removeLayer(removed);
            run.arrivalCount -= 1;
        }
        while (run.arrivalCount < upToIndex + 1) {
            const idx = run.arrivalCount;
            const loc = run.stops[idx];
            const pt = idx === 0
                ? [parseFloat(loc.lat), parseFloat(loc.lng)]
                : run.segments[idx - 1].points[run.segments[idx - 1].points.length - 1];
            run.arrivalMarkers.push(addArrivalMarker(loc, pt, run.arrivalGroup));
            run.arrivalCount += 1;
        }
    }

    function renderRunProgress(run, progress01, { followCamera = 'none' } = {}) {
        const clamped = clamp(progress01, 0, 1);
        run.progress = clamped;
        const stops = run.stops;
        const segments = run.segments;

        if (!segments.length) {
            const first = stops[0];
            const pt = [parseFloat(first.lat), parseFloat(first.lng)];
            run.completedGlow.setLatLngs([pt]);
            run.completedLine.setLatLngs([pt]);
            run.activeGlow.setLatLngs([]);
            run.activeLine.setLatLngs([]);
            run.movingMarker.setLatLng(pt);
            syncArrivalMarkers(run, 0);
            updateHudText(run, first, 0, clamped);
            if (followCamera !== 'none') {
                mapMain.setView(pt, 7, { animate: false });
            }
            return;
        }

        const totalLegs = segments.length;
        const pos = clamped * totalLegs;
        const segIndex = clamped >= 1 ? totalLegs - 1 : Math.min(totalLegs - 1, Math.floor(pos));
        const legFraction = clamped >= 1 ? 1 : pos - segIndex;
        const seg = segments[segIndex];

        const completedPoints = [...segments[0].points.slice(0, 1)];
        for (let i = 0; i < segIndex; i += 1) {
            completedPoints.push(...segments[i].points.slice(1));
        }

        let markerPoint;
        let activePoints = [];
        let arrivalUpTo = segIndex;
        let labelIndex = segIndex;
        let labelLoc = stops[segIndex];

        if (legFraction >= 1) {
            completedPoints.push(...seg.points.slice(1));
            markerPoint = seg.points[seg.points.length - 1];
            arrivalUpTo = segIndex + 1;
            labelIndex = segIndex + 1;
            labelLoc = stops[segIndex + 1];
        } else {
            const interp = pointAlongSegment(seg, legFraction);
            markerPoint = interp.point;
            activePoints = interp.partial;
            if (legFraction > 0) {
                labelIndex = segIndex + 1;
                labelLoc = stops[segIndex + 1];
            }
        }

        run.completedGlow.setLatLngs(completedPoints);
        run.completedLine.setLatLngs(completedPoints);
        run.activeGlow.setLatLngs(activePoints);
        run.activeLine.setLatLngs(activePoints);
        run.movingMarker.setLatLng(markerPoint);
        syncArrivalMarkers(run, arrivalUpTo);
        updateHudText(run, labelLoc, labelIndex, clamped);

        if (followCamera === 'leg' && run.lastCameraSeg !== segIndex) {
            run.lastCameraSeg = segIndex;
            const legBounds = L.latLngBounds([seg.start, seg.end]);
            const maxZoom = cameraZoomForDistance(seg.distanceKm);
            if (!run.reducedMotion) {
                mapMain.flyToBounds(legBounds.pad(seg.distanceKm > 1600 ? 0.40 : 0.62), {
                    animate: true,
                    duration: Math.min(1.05, seg.duration / 1800),
                    maxZoom
                });
            } else {
                mapMain.fitBounds(legBounds.pad(0.55), { animate: false, maxZoom });
            }
        } else if (followCamera === 'instant') {
            run.lastCameraSeg = segIndex;
            if (clamped >= 1) {
                const allPts = [segments[0].points[0]];
                segments.forEach(s => allPts.push(s.points[s.points.length - 1]));
                mapMain.fitBounds(L.latLngBounds(allPts).pad(0.22), { animate: false, maxZoom: 6 });
            } else if (clamped <= 0) {
                mapMain.setView(seg.start, 7, { animate: false });
            } else {
                mapMain.panTo(markerPoint, { animate: false });
            }
        }
    }

    function pauseRun(run) {
        run.playing = false;
        if (run.rafId) {
            cancelAnimationFrame(run.rafId);
            run.rafId = null;
        }
        run.lastNow = null;
        updateHudText(run, currentStopForProgress(run), currentStopIndexForProgress(run), run.progress);
    }

    function currentStopIndexForProgress(run) {
        if (!run.segments.length) return 0;
        if (run.progress >= 1) return run.stops.length - 1;
        const pos = run.progress * run.segments.length;
        const segIndex = Math.floor(pos);
        const legFraction = pos - segIndex;
        return legFraction > 0 ? Math.min(run.stops.length - 1, segIndex + 1) : segIndex;
    }

    function currentStopForProgress(run) {
        return run.stops[currentStopIndexForProgress(run)] || run.stops[0];
    }

    function resumeRun(run) {
        if (run.cancelled || run.playing) return;
        run.playing = true;
        run.lastNow = null;
        run.lastCameraSeg = -1;

        function tick(now) {
            if (run.cancelled || !run.playing) return;
            if (run.lastNow == null) run.lastNow = now;
            const dt = Math.min(120, Math.max(0, now - run.lastNow));
            run.lastNow = now;

            if (!run.segments.length) {
                renderRunProgress(run, 1, { followCamera: 'instant' });
                finishRun(run);
                return;
            }

            const totalLegs = run.segments.length;
            const pos = run.progress * totalLegs;
            const segIndex = Math.min(totalLegs - 1, Math.floor(pos));
            const seg = run.segments[segIndex];
            const deltaProgress = (dt / seg.duration) / totalLegs;
            const nextProgress = Math.min(1, run.progress + deltaProgress);

            renderRunProgress(run, nextProgress, { followCamera: 'leg' });

            if (nextProgress >= 1) {
                finishRun(run);
            } else {
                run.rafId = requestAnimationFrame(tick);
            }
        }

        syncPlayButton(run);
        run.rafId = requestAnimationFrame(tick);
    }

    function finishRun(run) {
        run.playing = false;
        run.rafId = null;
        run.lastNow = null;
        if (run.segments.length) {
            const allPts = [run.segments[0].points[0]];
            run.segments.forEach(s => allPts.push(s.points[s.points.length - 1]));
            mapMain.fitBounds(L.latLngBounds(allPts).pad(0.22), {
                animate: !run.reducedMotion,
                duration: run.reducedMotion ? 0 : 1.0,
                maxZoom: 6
            });
        }
        const stopBtn = document.getElementById('stop-playback');
        if (stopBtn) stopBtn.hidden = true;
        updateHudText(run, run.stops[run.stops.length - 1], run.stops.length - 1, 1);
        showToast('軌跡推演已完成。', 'success', 2600);
    }

    function stopTimelineV3({ restoreRegions = true } = {}) {
        const button = document.getElementById('btn-timeline');
        const stopBtn = document.getElementById('stop-playback');
        const run = activeTimelineRun;
        if (run) {
            run.cancelled = true;
            run.playing = false;
            if (run.rafId) cancelAnimationFrame(run.rafId);
            run.rafId = null;
            run.hud?.classList.remove('is-visible');
            activeTimelineRun = null;
        }
        if (stopBtn) stopBtn.hidden = true;
        if (button) {
            button.classList.remove('timeline-is-running');
            button.innerHTML = '▶ 軌跡推演';
        }
        if (restoreRegions) {
            regionLayerGroup.clearLayers();
            renderMapRegions(getFilteredLocations());
            showToast('已結束軌跡推演。', 'info', 2000);
        }
    }

    function playTimelineV3() {
        const button = document.getElementById('btn-timeline');
        if (activeTimelineRun) {
            stopTimelineV3({ restoreRegions: true });
            return;
        }

        const stops = buildTimelineStops(locations);
        if (!stops.length) {
            showToast('沒有可播放的日期與座標資料。', 'warning', 3000);
            return;
        }

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
        const segments = buildTimelineSegments(stops, reducedMotion);

        button?.classList.add('timeline-is-running');
        if (button) button.innerHTML = '■ 停止推演';

        const stopBtn = document.getElementById('stop-playback');
        document.getElementById('map-main')?.scrollIntoView({ block: 'center' });
        switchMode('region');
        regionLayerGroup.clearLayers();

        const hud = ensureTimelineUI();
        hud?.classList.add('is-visible');
        if (stopBtn) stopBtn.hidden = Boolean(hud);

        const arrivalGroup = L.layerGroup().addTo(regionLayerGroup);
        const completedGlow = L.polyline([], {
            color: '#77c8ff', weight: 8, opacity: 0.04, lineCap: 'round', lineJoin: 'round'
        }).addTo(regionLayerGroup);
        const completedLine = L.polyline([], {
            color: '#93a0b3', weight: 2.5, opacity: 0.34, lineCap: 'round', lineJoin: 'round'
        }).addTo(regionLayerGroup);
        const activeGlow = L.polyline([], {
            color: '#ffd37a', weight: 12, opacity: 0.16, lineCap: 'round', lineJoin: 'round'
        }).addTo(regionLayerGroup);
        const activeLine = L.polyline([], {
            color: '#ffd37a', weight: 4.5, opacity: 0.98, lineCap: 'round', lineJoin: 'round'
        }).addTo(regionLayerGroup);

        const movingIcon = L.divIcon({
            html: '<div class="timeline-moving-marker"></div>',
            className: '', iconSize: [22, 22], iconAnchor: [11, 11]
        });
        const firstPoint = [parseFloat(stops[0].lat), parseFloat(stops[0].lng)];
        const movingMarker = L.marker(firstPoint, { icon: movingIcon, interactive: false, zIndexOffset: 900 }).addTo(regionLayerGroup);

        const run = {
            stops,
            segments,
            reducedMotion,
            hud,
            arrivalGroup,
            arrivalMarkers: [],
            arrivalCount: 0,
            completedGlow,
            completedLine,
            activeGlow,
            activeLine,
            movingMarker,
            progress: 0,
            playing: false,
            cancelled: false,
            rafId: null,
            lastNow: null,
            lastCameraSeg: -1
        };

        activeTimelineRun = run;
        renderRunProgress(run, 0, { followCamera: 'instant' });
        resumeRun(run);
    }

    document.getElementById('stop-playback')?.addEventListener('click', () => {
        stopTimelineV3({ restoreRegions: true });
    });
    document.getElementById('btn-timeline')?.addEventListener('click', playTimelineV3);
})();
