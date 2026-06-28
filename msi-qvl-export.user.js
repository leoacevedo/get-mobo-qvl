// ==UserScript==
// @name         MSI Memory QVL Exporter
// @namespace    https://msi.com/
// @version      1.0.0
// @description  Export MSI motherboard memory compatibility (QVL) data as a TSV file download
// @author       leoacevedo
// @match        https://www.msi.com/Motherboard/*/support*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const BTN_ID = 'msi-qvl-export-btn';
    const LOG = (...args) => console.log('[MSI QVL Exporter]', ...args);

    // ---------------------------------------------------------------------------
    // Table detection
    // ---------------------------------------------------------------------------

    // Keywords that identify a memory QVL table by its column headers.
    const MEMORY_HEADER_KEYWORDS = [
        'vendor', 'brand', 'manufacturer',
        'part', 'module',
        'capacity', 'size',
        'speed', 'frequency', 'mhz',
        'memory', 'ddr', 'dimm',
        'ss', 'ds',   // single-sided / double-sided abbreviations common in QVL tables
    ];

    // Return the first <table> whose <th> text suggests it is a memory QVL table,
    // and that has at least one data row.
    function findMemoryTable() {
        for (const table of document.querySelectorAll('table')) {
            const ths = [...table.querySelectorAll('th')].map(h =>
                h.textContent.toLowerCase().trim()
            );
            const rows = table.querySelectorAll('tbody tr');

            if (rows.length === 0) continue;

            const looksLikeMemory = ths.some(h =>
                MEMORY_HEADER_KEYWORDS.some(k => h.includes(k))
            );

            if (looksLikeMemory) {
                LOG('Memory table found:', table);
                return table;
            }
        }

        // No header-matched table found. Log all tables to aid selector discovery.
        const all = [...document.querySelectorAll('table')];
        if (all.length > 0) {
            LOG('No memory table found yet. Tables on page:', all.map(t => ({
                el: t,
                classes: t.className,
                headers: [...t.querySelectorAll('th')].map(h => h.textContent.trim()),
                rows: t.querySelectorAll('tbody tr').length,
            })));
        }

        return null;
    }

    // ---------------------------------------------------------------------------
    // CPU family label detection
    // ---------------------------------------------------------------------------

    // Returns the text of the currently selected CPU family, or 'unknown-cpu'.
    // Logs all <select> elements to the console to assist discovery.
    function getCpuFamilyName() {
        const selects = [...document.querySelectorAll('select')];
        LOG('Selects on page:', selects.map(s => ({
            el: s,
            classes: s.className,
            selected: s.options[s.selectedIndex]?.text,
        })));

        for (const sel of selects) {
            const opt = sel.options[sel.selectedIndex];
            if (opt && opt.text && opt.text.trim() && opt.value && opt.value !== '0') {
                return opt.text.trim();
            }
        }

        // Fallback: look for an active tab/chip whose text suggests a CPU platform
        const activeCandidates = document.querySelectorAll(
            '[class*="active"], [class*="selected"], [aria-selected="true"]'
        );
        for (const el of activeCandidates) {
            const txt = el.textContent.trim();
            if (txt && txt.length < 60 && /ryzen|intel|phoenix|raphael|granite|hawk|strix/i.test(txt)) {
                return txt;
            }
        }

        return 'unknown-cpu';
    }

    // ---------------------------------------------------------------------------
    // Scraping
    // ---------------------------------------------------------------------------

    function scrapeTable(table) {
        const headers = [...table.querySelectorAll('thead th, thead td')].map(c =>
            c.textContent.trim().replace(/\s+/g, ' ')
        );
        const rows = [...table.querySelectorAll('tbody tr')]
            .map(row =>
                [...row.querySelectorAll('td, th')].map(c =>
                    c.textContent.trim().replace(/\s+/g, ' ')
                )
            )
            .filter(r => r.some(c => c !== ''));
        return { headers, rows };
    }

    // ---------------------------------------------------------------------------
    // Pagination
    // ---------------------------------------------------------------------------

    const LOAD_MORE_SELECTORS = [
        'button[class*="more"]:not([disabled])',
        'a[class*="more"]',
        '[class*="load-more"]',
        '[class*="loadmore"]',
        '[class*="load_more"]',
        'button[class*="next"]:not([disabled])',
        'a[class*="next"]',
        '[class*="pagination"] [class*="next"]:not([disabled])',
    ];

    function findLoadMoreButton() {
        for (const sel of LOAD_MORE_SELECTORS) {
            for (const el of document.querySelectorAll(sel)) {
                // Must be visible
                if (el.offsetParent !== null) return el;
            }
        }
        return null;
    }

    function waitForRowChange(table, prevCount, timeout = 6000) {
        return new Promise(resolve => {
            const deadline = Date.now() + timeout;
            const poll = () => {
                const count = table.querySelectorAll('tbody tr').length;
                if (count !== prevCount || Date.now() > deadline) resolve(count);
                else setTimeout(poll, 250);
            };
            setTimeout(poll, 300);
        });
    }

    async function collectAllRows(table) {
        let { headers, rows } = scrapeTable(table);

        while (true) {
            const btn = findLoadMoreButton();
            if (!btn) break;

            const before = table.querySelectorAll('tbody tr').length;
            btn.click();
            const after = await waitForRowChange(table, before);
            if (after <= before) break; // no new rows loaded, stop

            rows = scrapeTable(table).rows; // re-scrape after rows accumulate
        }

        return { headers, rows };
    }

    // ---------------------------------------------------------------------------
    // TSV download
    // ---------------------------------------------------------------------------

    function toTSV(headers, rows) {
        const escape = s => s.replace(/\t/g, '    ').replace(/\r?\n/g, ' ');
        const lines = [headers, ...rows].map(cols => cols.map(escape).join('\t'));
        return lines.join('\n');
    }

    function triggerDownload(content, filename) {
        const blob = new Blob([content], { type: 'text/tab-separated-values' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
    }

    function buildFilename(cpuFamily) {
        const board = (location.pathname.match(/\/Motherboard\/([^/]+)/) || [])[1] || 'board';
        const date = new Date().toISOString().slice(0, 10);
        return `${board}_${cpuFamily}_${date}.tsv`.replace(/\s+/g, '_');
    }

    // ---------------------------------------------------------------------------
    // Button injection
    // ---------------------------------------------------------------------------

    function injectButton(table) {
        if (document.getElementById(BTN_ID)) return;

        const btn = document.createElement('button');
        btn.id = BTN_ID;
        btn.textContent = 'Download TSV';
        Object.assign(btn.style, {
            display:      'block',
            margin:       '12px 0',
            padding:      '8px 20px',
            background:   '#c8102e',
            color:        '#fff',
            border:       'none',
            borderRadius: '4px',
            fontSize:     '14px',
            fontWeight:   'bold',
            cursor:       'pointer',
            fontFamily:   'inherit',
            transition:   'background 0.15s',
        });

        btn.addEventListener('mouseover', () => { btn.style.background = '#a00c24'; });
        btn.addEventListener('mouseout',  () => { btn.style.background = '#c8102e'; });

        btn.addEventListener('click', async () => {
            btn.textContent = 'Collecting data…';
            btn.disabled = true;
            try {
                const { headers, rows } = await collectAllRows(table);
                const cpuFamily = getCpuFamilyName();
                const filename = buildFilename(cpuFamily);
                triggerDownload(toTSV(headers, rows), filename);
                LOG(`Downloaded ${rows.length} rows as "${filename}"`);
                btn.textContent = `✓ Downloaded ${rows.length} rows`;
            } catch (err) {
                btn.textContent = 'Error — see console';
                LOG('Export failed:', err);
            }
            setTimeout(() => {
                btn.textContent = 'Download TSV';
                btn.disabled = false;
            }, 4000);
        });

        // Insert the button directly before the table
        table.parentNode.insertBefore(btn, table);
        LOG('Download button injected.');
    }

    // ---------------------------------------------------------------------------
    // Main: observe DOM until the memory table appears
    // ---------------------------------------------------------------------------

    let lastTable = null;

    function check() {
        const table = findMemoryTable();

        // New table appeared
        if (table && table !== lastTable) {
            lastTable = table;
            injectButton(table);
        }

        // Table still present but button was removed (e.g. by framework re-render)
        if (lastTable && document.contains(lastTable) && !document.getElementById(BTN_ID)) {
            injectButton(lastTable);
        }

        // Table we knew about is gone (CPU family changed, content replaced)
        if (lastTable && !document.contains(lastTable)) {
            lastTable = null;
        }
    }

    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    check(); // run immediately in case the table is already in the DOM
})();
