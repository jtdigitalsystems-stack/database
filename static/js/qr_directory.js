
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
    const isQrDirectoryPage = /^\/qr-directory\/?$/i.test(window.location.pathname);

    const state = {
        records: [],
        loaded: false,
        loading: false,
        query: '',
        selectedUics: new Set(),
        qrGenerating: false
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


    #ucd-selection-tools {
        display:flex;align-items:center;justify-content:space-between;gap:10px;
        flex-wrap:wrap;margin-top:10px;font-size:12px;color:#475569;
    }
    #ucd-selection-tools label {display:flex;align-items:center;gap:7px;font-weight:700;}
    #ucd-bulk-qr {border:0;border-radius:8px;padding:8px 11px;background:#0f766e;color:#fff;font-size:11px;font-weight:800;cursor:pointer;}
    #ucd-bulk-qr:disabled {opacity:.45;cursor:not-allowed;}
    .ucd-row-select {width:16px;height:16px;accent-color:#0f766e;cursor:pointer;}
    .ucd-action.qr {background:#7c3aed;}
    #ucd-qr-modal {position:fixed;inset:0;z-index:10020;background:#0f172a99;display:none;align-items:center;justify-content:center;padding:18px;font-family:system-ui,sans-serif;}
    #ucd-qr-dialog {width:min(900px,100%);max-height:92vh;overflow:auto;background:#fff;border-radius:14px;padding:18px;box-shadow:0 24px 80px #0005;}
    #ucd-qr-dialog header {display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;}
    #ucd-qr-dialog h3 {margin:0;font-size:17px;color:#0f172a;}
    #ucd-qr-dialog p {font-size:12px;color:#64748b;line-height:1.5;}
    #ucd-qr-modal-actions {display:flex;gap:8px;justify-content:flex-end;margin:12px 0;}
    #ucd-qr-modal-actions button {border:0;border-radius:8px;padding:9px 12px;font-weight:800;cursor:pointer;}
    #ucd-qr-print {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;}
    .ucd-qr-label {border:1px solid #cbd5e1;border-radius:9px;padding:12px;display:flex;flex-direction:column;align-items:center;text-align:center;break-inside:avoid;min-height:190px;}
    .ucd-qr-label img {width:128px;height:128px;object-fit:contain;}
    .ucd-qr-label strong {font-size:12px;color:#0f172a;margin-bottom:4px;overflow-wrap:anywhere;}
    .ucd-qr-label span {font-size:10px;color:#475569;}
    @media(max-width:650px) { #ucd-qr-print {grid-template-columns:repeat(2,minmax(0,1fr));} }
    @media print {
        @page {margin:10mm;}
        body * {visibility:hidden!important;}
        #ucd-qr-print,#ucd-qr-print * {visibility:visible!important;}
        #ucd-qr-modal {display:block!important;position:absolute!important;inset:0!important;padding:0!important;background:#fff!important;}
        #ucd-qr-dialog {width:100%!important;max-height:none!important;overflow:visible!important;padding:0!important;box-shadow:none!important;}
        #ucd-qr-dialog header,#ucd-qr-dialog > p,#ucd-qr-modal-actions {display:none!important;}
        #ucd-qr-print {position:absolute!important;left:0!important;top:0!important;width:100%!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:6mm!important;}
        .ucd-qr-label {border:1px solid #999!important;border-radius:0!important;min-height:0!important;padding:5mm!important;}
        .ucd-qr-label img {width:32mm!important;height:32mm!important;}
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

    /* Dedicated QR + directory workspace */
    body.qr-directory-page #ucd-launcher { display:none !important; }
    body.qr-directory-page #ucd-backdrop {
        position:static !important; inset:auto !important; z-index:auto !important;
        display:flex !important; padding:0 !important; background:transparent !important;
        min-height:0; width:100%; align-items:stretch; justify-content:stretch;
    }
    body.qr-directory-page #ucd-panel {
        width:100% !important; max-height:none !important; height:100%;
        border:1px solid #e2e8f0; border-radius:14px; box-shadow:0 1px 3px #0f172a0a;
        min-height:0;
    }
    body.qr-directory-page #ucd-table-wrap { flex:1; min-height:240px; }
    body.qr-directory-page #ucd-selection-tools { padding:0 20px 10px; }
    body.qr-directory-page #ucd-status { padding-top:8px; padding-bottom:8px; }
    @media(max-width:767px) {
        body.qr-directory-page #ucd-panel { border-radius:10px; }
        body.qr-directory-page #ucd-table-wrap { min-height:320px; }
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

        const selectionTools = el('div', { id: 'ucd-selection-tools' });
        const selectVisibleLabel = el('label');
        const selectVisible = el('input', { type: 'checkbox', id: 'ucd-select-visible' });
        selectVisible.className = 'ucd-row-select';
        selectVisible.addEventListener('change', () => {
            const visible = getFilteredRecords();
            visible.forEach(record => {
                const uic = String(record.uic || '').trim().toUpperCase();
                if (selectVisible.checked) state.selectedUics.add(uic);
                else state.selectedUics.delete(uic);
            });
            renderRows();
        });
        selectVisibleLabel.append(selectVisible, document.createTextNode('Select visible clients'));
        const selectionActions = el('div');
        const selectedCount = el('span', { id: 'ucd-selected-count' }, '0 selected');
        selectedCount.style.marginRight = '9px';
        const bulkQr = el('button', { id: 'ucd-bulk-qr', type: 'button' }, 'Generate selected QR labels');
        bulkQr.disabled = true;
        bulkQr.addEventListener('click', () => generateQrLabels(Array.from(state.selectedUics)));
        selectionActions.append(selectedCount, bulkQr);
        selectionTools.append(selectVisibleLabel, selectionActions);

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
            'Select',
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
            selectionTools,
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

        const mount = document.getElementById('qr-directory-main') || document.body;
        mount.append(launcher, backdrop);
        if (isQrDirectoryPage) {
            launcher.hidden = true;
            backdrop.style.display = 'flex';
        }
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

            td.colSpan = 8;

            tr.appendChild(td);
            tbody.appendChild(tr);
            updateQrSelectionUI();

            return;
        }

        rows.forEach(record => {
            const tr = el('tr');
            tr.dataset.uic = String(record.uic || '');

            const selectCell = el('td');
            const rowSelect = el('input', { type: 'checkbox', 'aria-label': 'Select client for QR generation' });
            rowSelect.className = 'ucd-row-select';
            const rowUic = String(record.uic || '').trim().toUpperCase();
            rowSelect.checked = state.selectedUics.has(rowUic);
            rowSelect.addEventListener('change', () => {
                if (rowSelect.checked) state.selectedUics.add(rowUic);
                else state.selectedUics.delete(rowUic);
                updateQrSelectionUI();
            });
            selectCell.appendChild(rowSelect);
            tr.appendChild(selectCell);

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

            const qrButton = el(
                'button',
                { type: 'button', className: 'ucd-action qr', title: 'Generate a client QR label' },
                'QR'
            );
            qrButton.addEventListener('click', () => generateQrLabels([record.uic]));
            actions.appendChild(qrButton);

            tr.appendChild(actions);
            tbody.appendChild(tr);
        });
        updateQrSelectionUI();
    }

    function getFilteredRecords() {
        const query = state.query;
        return state.records.filter(record => {
            const searchable = [record.name, record.uic, ...(record.programs || [])]
                .join(' ').toLowerCase();
            return !query || searchable.includes(query);
        });
    }

    function updateQrSelectionUI() {
        const count = document.getElementById('ucd-selected-count');
        const button = document.getElementById('ucd-bulk-qr');
        const selectVisible = document.getElementById('ucd-select-visible');
        const visible = getFilteredRecords();
        const visibleSelected = visible.filter(record =>
            state.selectedUics.has(String(record.uic || '').trim().toUpperCase())
        ).length;
        if (count) count.textContent = `${state.selectedUics.size} selected`;
        if (button) {
            button.disabled = state.qrGenerating || state.selectedUics.size === 0 || state.selectedUics.size > 25;
            button.textContent = state.selectedUics.size > 25
                ? 'Select 25 or fewer clients'
                : `Generate selected QR labels (${state.selectedUics.size})`;
        }
        if (selectVisible) {
            selectVisible.checked = visible.length > 0 && visibleSelected === visible.length;
            selectVisible.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
        }
    }

    async function getQrCsrfHeaders() {
        const [artResponse, prepResponse] = await Promise.all([
            fetch('/api/art/csrf-token', { credentials: 'same-origin', cache: 'no-store' }),
            fetch('/api/prep/csrf-token', { credentials: 'same-origin', cache: 'no-store' })
        ]);
        const [art, prep] = await Promise.all([
            artResponse.json().catch(() => ({})),
            prepResponse.json().catch(() => ({}))
        ]);
        if (!artResponse.ok || !prepResponse.ok || !art.success || !prep.success || !art.csrf_token || !prep.csrf_token) {
            throw new Error('Your ART and PrEP staff authorization could not be verified.');
        }
        return {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-CSRF-Token': art.csrf_token,
            'X-CSRF-Token-Prep': prep.csrf_token
        };
    }

    async function generateQrLabels(rawUics) {
        if (state.qrGenerating) return;
        const uics = Array.from(new Set((rawUics || []).map(value =>
            String(value || '').trim().toUpperCase()
        ).filter(value => UIC_PATTERN.test(value))));
        if (!uics.length) return;
        if (uics.length > 25) {
            window.alert('Generate QR labels in batches of 25 clients or fewer.');
            return;
        }

        state.qrGenerating = true;
        const bulkButton = document.getElementById('ucd-bulk-qr');
        if (bulkButton) bulkButton.disabled = true;
        const status = document.getElementById('ucd-status');
        if (status) status.textContent = `Generating ${uics.length} secure QR label(s)…`;

        try {
            const headers = await getQrCsrfHeaders();
            const response = await fetch('/api/qr/generate', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers,
                body: JSON.stringify({ uics })
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok || payload.success !== true) {
                throw new Error(payload.error || `QR generation failed (HTTP ${response.status}).`);
            }

            showQrPrintPreview(Array.isArray(payload.labels) ? payload.labels : []);
            if (Array.isArray(payload.skipped) && payload.skipped.length) {
                const reasons = payload.skipped.map(item => `${item.uic}: ${item.reason}`).join('\n');
                window.alert(`${payload.generated_count || 0} QR label(s) generated. ${payload.skipped_count} client(s) skipped:\n\n${reasons}`);
            }
            if (status) {
                status.textContent = `${payload.generated_count || 0} QR label(s) generated; ${payload.skipped_count || 0} skipped.`;
            }
            state.selectedUics.clear();
            renderRows();
        } catch (error) {
            window.alert(error.message || 'Unable to generate QR labels.');
            if (status) status.textContent = 'QR generation did not complete.';
        } finally {
            state.qrGenerating = false;
            updateQrSelectionUI();
        }
    }

    function showQrPrintPreview(labels) {
        let modal = document.getElementById('ucd-qr-modal');
        if (!modal) {
            modal = el('div', { id: 'ucd-qr-modal' });
            const dialog = el('section', { id: 'ucd-qr-dialog', role: 'dialog', 'aria-label': 'Printable client QR labels' });
            const header = el('header');
            header.appendChild(el('h3', {}, 'Client QR labels'));
            const close = el('button', { type: 'button' }, 'Close');
            close.addEventListener('click', () => { modal.style.display = 'none'; });
            header.appendChild(close);
            const note = el('p', {}, 'Each QR contains only an opaque identity token. Keep printed labels in a secure location and do not photograph or share them.');
            const actions = el('div', { id: 'ucd-qr-modal-actions' });
            const printButton = el('button', { type: 'button' }, 'Print labels');
            printButton.style.background = '#0f766e';
            printButton.style.color = '#fff';
            printButton.addEventListener('click', () => window.print());
            actions.appendChild(printButton);
            const printArea = el('div', { id: 'ucd-qr-print' });
            dialog.append(header, note, actions, printArea);
            modal.appendChild(dialog);
            modal.addEventListener('click', event => {
                if (event.target === modal) modal.style.display = 'none';
            });
            document.body.appendChild(modal);
        }

        const printArea = document.getElementById('ucd-qr-print');
        if (!printArea) return;
        printArea.replaceChildren();
        labels.forEach(label => {
            const record = state.records.find(item =>
                String(item.uic || '').trim().toUpperCase() === String(label.uic || '').trim().toUpperCase()
            );
            const card = el('article', { className: 'ucd-qr-label' });
            card.appendChild(el('strong', {}, record && record.name ? record.name : 'Authorized client'));
            const normalizedUic = String(label.uic || '').trim().toUpperCase();
            card.appendChild(el('span', {}, `UIC ending ${normalizedUic.slice(-4) || '—'}`));
            const image = el('img');
            image.alt = 'Client identity QR code';
            image.src = label.qr_data_uri;
            card.appendChild(image);
            printArea.appendChild(card);
        });
        modal.style.display = labels.length ? 'flex' : 'none';
        if (!labels.length) window.alert('No QR labels were generated. Check the client code and record linkage.');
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

    // Called by the Generate Client QR action inside the existing ART/PrEP profile viewer.
    window.generateClientQrLabelFromProfile = function () {
        const uicElement = document.getElementById('view-header-uic');
        const uic = String(uicElement ? uicElement.textContent : '').trim().toUpperCase();
        if (!UIC_PATTERN.test(uic) || uic === 'NEW REGISTRY ENTRY') {
            window.alert('Open an existing client profile before generating its QR label.');
            return;
        }
        generateQrLabels([uic]);
    };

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
        if (!isQrDirectoryPage) installCrossPageReceiver();
        if (isQrDirectoryPage) openDirectory();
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
    