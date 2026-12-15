# Travel atlas verification handoff

The original 500 px wide layout placed the map around 572 px down the page. The navigation was in normal flow after the expanded ranking. Country details ignored the year filter. Closing an edit could leave the old ID attached to the next add action.

Run the existing Travel checks workflow or set CHROME_BIN to a local Chrome executable and run node --test tests/travel-app.test.cjs. The offline smoke test checks fixed navigation, map placement, overflow, log scrolling, top ten, text data, focus return and edit reset at 375, 390, 768 and 1280 px. No real credentials, map tiles, chart libraries or API responses are loaded.

Before final acceptance, visually check both basemaps with synthetic trips, adjacent polygons, 1/5/6/14/15-day stops and overlapping heat points. Check a two-stop replay at 0%, 50%, 100%, cancellation, keyboard navigation, touch zoom, safe areas, long names, offline loading, empty filters and chart resizing. Compare a year-filtered country to the same records in the log. Check reduced motion and contrast on real devices. Automated geometry does not establish visual quality, performance or accessibility conformance.
