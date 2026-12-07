
/*
 * UNIFIED CLIENT DIRECTORY
 * Additive JavaScript only.
 * Append to dbv3.html (ART) and prepdb.html (PrEP).
 *
 * Uses the existing /api/client-directory endpoint.
 * Reuses existing openClientModal() for record viewing.
 * Does not modify existing application functions.
 */
(() => {
    'use strict';

    if (window.__unifiedClientDirectoryLoaded) return;
    window.__unifiedClientDirectoryLoaded = true;

    const DIRECTORY_ENDPOINT = '/api/client-directory';
    const ART_PAGE = '/dashboard';
    const PREP_PAGE = '/prep';

    const MESSAGE_READY = 'UCD_DIRECTORY_READY_V1';
    const MESSAGE_OPEN = 'UCD_OPEN_CLIENT_V1';

    const UIC_PATTERN = /^[A-Z0-9._:-]{1,64}$/;

    const isPrepPage = /(?:\/prep(?:db\.html)?\/?$)/i.test(
        window.location.pathname
    );

    const isArtPage = /(?:\/dashboard|\/dbv3\.html)\/?$/i.test(window.location.pathname);
    const currentProgram = isPrepPage ? 'PREP' : (isArtPage ? 'ART' : null);

    const state = {
        records: [],
        loaded: false,
        loading: false,
        query: ''
    };

    // --------------------------------------------------
    // STYLES
    // --------------------------------------------------

    const css = `
    #ucd-launcher {
        position:fixed;
        right:22px;
        bottom:22px;
        z-index:9990;
        border:0;
        border-radius:999px;
        padding:12px 17px;
        background:#0f766e;
        color:#fff;
        font:700 13px system-ui,sans-serif;
        box-shadow:0 8px 24px #0f172a33;
        cursor:pointer;
    }

    #ucd-launcher:hover {
        background:#115e59;
    }

    #ucd-backdrop {
        position:fixed;
        inset:0;
        z-index:9991;
        background:#0f172a99;
        display:none;
        align-items:center;
        justify-content:center;
        padding:18px;
        font-family:system-ui,sans-serif;
    }

    #ucd-panel {
        width:min(1100px,100%);
        max-height:min(850px,94vh);
        background:#fff;
        border-radius:16px;
        display:flex;
        flex-direction:column;
        overflow:hidden;
        box-shadow:0 24px 80px #0005;
    }

    #ucd-header {
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:12px;
        padding:18px 20px;
        border-bottom:1px solid #e2e8f0;
    }

    #ucd-header h2 {
        margin:0;
        color:#0f172a;
        font-size:17px;
        font-weight:800;
    }

    #ucd-header p {
        margin:4px 0 0;
        color:#64748b;
        font-size:12px;
    }

    #ucd-close {
        border:0;
        background:#f1f5f9;
        color:#334155;
        border-radius:8px;
        padding:8px 11px;
        font-weight:700;
        cursor:pointer;
    }

    #ucd-tools {
        padding:14px 20px;
        border-bottom:1px solid #e2e8f0;
    }

    #ucd-search {
        box-sizing:border-box;
        width:100%;
        padding:10px 12px;
        border:1px solid #cbd5e1;
        border-radius:9px;
        font-size:13px;
        outline:none;
    }

    #ucd-search:focus {
        border-color:#0d9488;
        box-shadow:0 0 0 3px #0d948822;
    }

    #ucd-status {
        padding:10px 20px;
        color:#64748b;
        font-size:12px;
    }

    #ucd-error {
        display:none;
        margin:0 20px 12px;
        padding:10px 12px;
        border-radius:8px;
        background:#fff1f2;
        color:#9f1239;
        font-size:12px;
    }

    #ucd-table-wrap {
        overflow:auto;
        min-height:120px;
    }

    #ucd-table {
        width:100%;
        border-collapse:collapse;
        font-size:12px;
        text-align:left;
    }

    #ucd-table th {
        position:sticky;
        top:0;
        background:#f8fafc;
        color:#475569;
        font-size:10px;
        text-transform:uppercase;
        letter-spacing:.05em;
    }

    #ucd-table th,
    #ucd-table td {
        padding:11px 13px;
        border-bottom:1px solid #e2e8f0;
        white-space:nowrap;
    }

    #ucd-table td {
        color:#334155;
    }

    .ucd-program {
        display:inline-block;
        margin-right:5px;
        padding:4px 7px;
        border-radius:6px;
        background:#ccfbf1;
        color:#115e59;
        font-size:10px;
        font-weight:800;
    }

    .ucd-action {
        margin:2px 4px 2px 0;
        padding:6px 9px;
        border:0;
        border-radius:7px;
        background:#0f766e;
        color:#fff;
        font-size:11px;
        font-weight:700;
        cursor:pointer;
    }

    .ucd-action.prep {
        background:#1d4ed8;
    }

    .ucd-empty {
        padding:26px!important;
        text-align:center;
        color:#64748b!important;
    }

    @media(max-width:650px) {
        #ucd-backdrop {
            padding:0;
        }

        #ucd-panel {
            height:100%;
            max-height:100%;
            border-radius:0;
        }

        #ucd-table th,
        #ucd-table td {
            padding:9px 10px;
        }
    }
    `;

    // --------------------------------------------------
    // HELPERS
    // --------------------------------------------------

    function addStyles() {
        if (document.getElementById('ucd-styles')) return;

        const style = document.createElement('style');
        style.id = 'ucd-styles';
        style.textContent = css;

        document.head.appendChild(style);
    }

    function el(tag, attrs = {}, text = '') {
        const node = document.createElement(tag);

        Object.entries(attrs).forEach(([key, value]) => {
            if (key === 'className') {
                node.className = value;
            } else if (
                ['id', 'type', 'role', 'placeholder', 'title', 'aria-label'].includes(key)
            ) {
                node.setAttribute(key, value);
            }
        });

        if (text !== '') {
            node.textContent = text;
        }

        return node;
    }

    // --------------------------------------------------
    // DIRECTORY INTERFACE
    // --------------------------------------------------

    function buildInterface() {
        if (document.getElementById('ucd-launcher')) return;

        addStyles();

        const launcher = el(
            'button',
            {
                id: 'ucd-launcher',
                type: 'button',
                'aria-label': 'Open unified client directory'
            },
            'Unified Client Directory'
        );

        launcher.addEventListener('click', openDirectory);

        const backdrop = el('div', { id: 'ucd-backdrop' });

        const panel = el('section', {
            id: 'ucd-panel',
            'aria-label': 'Unified Client Directory'
        });

        const header = el('div', { id: 'ucd-header' });

        const headingWrap = el('div');

        headingWrap.appendChild(
            el('h2', {}, 'Unified Client Directory')
        );

        headingWrap.appendChild(
            el('p', {}, 'Combined ART and PrEP client index')
        );

        const close = el(
            'button',
            { id: 'ucd-close', type: 'button' },
            'Close'
        );

        close.addEventListener('click', closeDirectory);

        header.append(headingWrap, close);

        const tools = el('div', { id: 'ucd-tools' });

        const search = el('input', {
            id: 'ucd-search',
            type: 'search',
            placeholder: 'Search name, UIC, or program…',
            'aria-label': 'Search directory'
        });

        search.addEventListener('input', () => {
            state.query = search.value.trim().toLowerCase();
            renderRows();
        });

        tools.appendChild(search);

        const status = el(
            'div',
            { id: 'ucd-status' },
            'Open the directory to load records.'
        );

        const error = el('div', {
            id: 'ucd-error',
            role: 'alert'
        });

        const tableWrap = el('div', {
            id: 'ucd-table-wrap'
        });

        const table = el('table', {
            id: 'ucd-table'
        });

        const thead = el('thead');
        const headRow = el('tr');

        [
            'Name',
            'UIC',
            'Birthday',
            'Age',
            'Sex',
            'Programs',
            'Open'
        ].forEach(label => {
            headRow.appendChild(el('th', {}, label));
        });

        thead.appendChild(headRow);

        const tbody = el('tbody', {
            id: 'ucd-table-body'
        });

        table.append(thead, tbody);
        tableWrap.appendChild(table);

        panel.append(
            header,
            tools,
            status,
            error,
            tableWrap
        );

        backdrop.appendChild(panel);

        backdrop.addEventListener('click', event => {
            if (event.target === backdrop) {
                closeDirectory();
            }
        });

        document.body.append(launcher, backdrop);
    }

    // --------------------------------------------------
    // OPEN / CLOSE
    // --------------------------------------------------

    function openDirectory() {
        const backdrop = document.getElementById('ucd-backdrop');

        if (!backdrop) return;

        backdrop.style.display = 'flex';

        const search = document.getElementById('ucd-search');

        if (search) search.focus();

        if (!state.loaded && !state.loading) {
            loadDirectory();
        }
    }

    function closeDirectory() {
        const backdrop = document.getElementById('ucd-backdrop');

        if (backdrop) {
            backdrop.style.display = 'none';
        }
    }

    function setError(message) {
        const box = document.getElementById('ucd-error');

        if (!box) return;

        box.textContent = message || '';
        box.style.display = message ? 'block' : 'none';
    }

    // --------------------------------------------------
    // FETCH DIRECTORY
    // --------------------------------------------------

    async function loadDirectory() {
        state.loading = true;

        setError('');

        const status = document.getElementById('ucd-status');

        if (status) {
            status.textContent = 'Loading authorized client records…';
        }

        try {
            const response = await fetch(DIRECTORY_ENDPOINT, {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: {
                    'Accept': 'application/json'
                }
            });

            const payload = await response.json().catch(() => ({}));

            if (
                !response.ok ||
                payload.success !== true ||
                !Array.isArray(payload.records)
            ) {
                throw new Error(
                    payload.error ||
                    `Directory request failed (${response.status}).`
                );
            }

            state.records = payload.records;
            state.loaded = true;

            if (status) {
                status.textContent =
                    `${state.records.length} unique client record(s)`;
            }

            renderRows();

        } catch (error) {
            const message =
                error && error.message
                    ? error.message
                    : 'Unable to load the directory.';

            setError(message);

            if (status) {
                status.textContent = 'Directory could not be loaded.';
            }

        } finally {
            state.loading = false;
        }
    }

    // --------------------------------------------------
    // RENDER RECORDS
    // --------------------------------------------------

    function renderRows() {
        const tbody = document.getElementById('ucd-table-body');
        const status = document.getElementById('ucd-status');

        if (!tbody) return;

        tbody.replaceChildren();

        const query = state.query;

        const rows = state.records.filter(record => {
            const searchable = [
                record.name,
                record.uic,
                ...(record.programs || [])
            ].join(' ').toLowerCase();

            return !query || searchable.includes(query);
        });

        if (status && state.loaded) {
            status.textContent =
                `${rows.length} of ${state.records.length} unique client record(s)`;
        }

        if (!rows.length) {
            const tr = el('tr');

            const td = el(
                'td',
                { className: 'ucd-empty' },
                state.loaded
                    ? 'No matching clients found.'
                    : 'No records to display.'
            );

            td.colSpan = 7;

            tr.appendChild(td);
            tbody.appendChild(tr);

            return;
        }

        rows.forEach(record => {
            const tr = el('tr');
            tr.dataset.uic = String(record.uic || '');

            [
                record.name || '—',
                record.uic || '—',
                record.birthday || '—',
                record.age ?? '—',
                record.sex || '—'
            ].forEach(value => {
                tr.appendChild(
                    el('td', {}, String(value))
                );
            });

            const programCell = el('td');

            (record.programs || []).forEach(program => {
                programCell.appendChild(
                    el(
                        'span',
                        { className: 'ucd-program' },
                        program
                    )
                );
            });

            tr.appendChild(programCell);

            const actions = el('td');

            if (record.has_art) {
                const artButton = el(
                    'button',
                    {
                        type: 'button',
                        className: 'ucd-action',
                        title: 'Open ART record'
                    },
                    'ART'
                );

                artButton.addEventListener('click', () => {
                    openProgramRecord('ART', record.uic);
                });

                actions.appendChild(artButton);
            }

            if (record.has_prep) {
                const prepButton = el(
                    'button',
                    {
                        type: 'button',
                        className: 'ucd-action prep',
                        title: 'Open PrEP record'
                    },
                    'PrEP'
                );

                prepButton.addEventListener('click', () => {
                    openProgramRecord('PREP', record.uic);
                });

                actions.appendChild(prepButton);
            }

            tr.appendChild(actions);
            tbody.appendChild(tr);
        });
    }

    // --------------------------------------------------
    // OPEN EXISTING CLIENT VIEWER
    // --------------------------------------------------

    function openProgramRecord(program, rawUic) {
        const uic = String(rawUic || '')
            .trim()
            .toUpperCase();

        if (!UIC_PATTERN.test(uic)) {
            window.alert('The selected client identifier is invalid.');
            return;
        }

        const targetProgram =
            program === 'PREP' ? 'PREP' : 'ART';

        if (targetProgram === currentProgram) {
            if (typeof window.openClientModal !== 'function') {
                window.alert(
                    'The existing client viewer is not available on this page.'
                );
                return;
            }

            closeDirectory();

            // Reuse existing program viewer.
            window.openClientModal(uic, 'view');

            return;
        }

        openOtherProgramPage(targetProgram, uic);
    }

    // --------------------------------------------------
    // CROSS-PROGRAM NAVIGATION
    // --------------------------------------------------

    function openOtherProgramPage(program, uic) {
        const destination =
            program === 'PREP' ? PREP_PAGE : ART_PAGE;

        const targetWindow = window.open(destination, '_blank');

        if (!targetWindow) {
            window.alert(
                'Your browser blocked the new tab. Please allow pop-ups for this site and try again.'
            );
            return;
        }

        let sent = false;

        const cleanup = () => {
            window.removeEventListener('message', onReady);
        };

        const onReady = event => {
            if (event.origin !== window.location.origin) return;
            if (event.source !== targetWindow) return;

            if (
                !event.data ||
                event.data.type !== MESSAGE_READY ||
                event.data.program !== program
            ) {
                return;
            }

            if (sent) return;

            sent = true;

            targetWindow.postMessage(
                {
                    type: MESSAGE_OPEN,
                    program,
                    uic
                },
                window.location.origin
            );

            cleanup();
        };

        window.addEventListener('message', onReady);

        window.setTimeout(() => {
            if (!sent) cleanup();
        }, 15000);
    }

    // --------------------------------------------------
    // RECEIVE CLIENT SELECTION FROM OTHER PROGRAM PAGE
    // --------------------------------------------------

    function installCrossPageReceiver() {
        window.addEventListener('message', event => {
            if (event.origin !== window.location.origin) return;
            if (event.source !== window.opener) return;

            const data = event.data;

            if (!data || data.type !== MESSAGE_OPEN) return;
            if (data.program !== currentProgram) return;

            const uic = String(data.uic || '')
                .trim()
                .toUpperCase();

            if (!UIC_PATTERN.test(uic)) return;

            if (typeof window.openClientModal !== 'function') {
                return;
            }

            // Reuse existing viewer and server-side lookup.
            window.openClientModal(uic, 'view');
        });

        if (window.opener && window.opener !== window) {
            window.opener.postMessage(
                {
                    type: MESSAGE_READY,
                    program: currentProgram
                },
                window.location.origin
            );
        }
    }

    // --------------------------------------------------
    // QR SCANNER INTEGRATION API
    // A resolved UIC is used only to select the matching directory row.
    // The serial code and QR cipher are never exposed to this browser code.
    // --------------------------------------------------

    async function selectClientByUic(rawUic) {
        const uic = String(rawUic || '').trim().toUpperCase();
        if (!UIC_PATTERN.test(uic)) {
            window.alert('The scanned client match is invalid.');
            return false;
        }

        if (!state.loaded && !state.loading) {
            await loadDirectory();
        } else if (state.loading) {
            // Wait for the active directory request without adding another fetch.
            for (let attempt = 0; attempt < 40 && state.loading; attempt++) {
                await new Promise(resolve => window.setTimeout(resolve, 150));
            }
        }

        const record = state.records.find(item =>
            String(item.uic || '').trim().toUpperCase() === uic
        );
        if (!record) {
            window.alert('The QR code was resolved, but no matching client appears in your authorized directory.');
            return false;
        }

        state.query = uic.toLowerCase();
        openDirectory();
        renderRows();

        const row = Array.from(document.querySelectorAll('#ucd-table-body tr'))
            .find(item => item.dataset.uic === record.uic);
        if (row) {
            row.style.outline = '3px solid #0f766e';
            row.style.background = '#f0fdfa';
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const status = document.getElementById('ucd-status');
        if (status) status.textContent = 'QR match found — choose the authorized ART or PrEP record.';
        return true;
    }

    window.UnifiedClientDirectory = {
        selectByUic: selectClientByUic,
        refresh: async () => {
            state.loaded = false;
            state.records = [];
            await loadDirectory();
        }
    };

    window.addEventListener('unified-client-directory:select', event => {
        selectClientByUic(event.detail && event.detail.uic);
    });

    // --------------------------------------------------
    // INITIALIZATION
    // --------------------------------------------------

    function initialize() {
        buildInterface();
        installCrossPageReceiver();
    }

    if (document.readyState === 'loading') {
        document.addEventListener(
            'DOMContentLoaded',
            initialize,
            { once: true }
        );
    } else {
        initialize();
    }

})();
    