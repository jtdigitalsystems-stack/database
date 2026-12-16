// Extracted from templates/dbv3.html; execution order preserved.

    let artCsrfToken = null;
    let artInitialized = false;

    async function loadArtCsrfToken() {
        const response = await fetch('/api/art/csrf-token', {
            method: 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Accept': 'application/json' }
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !data.csrf_token) {
            throw new Error(data.error || 'Unable to initialize ART security token.');
        }
        artCsrfToken = data.csrf_token;
        return artCsrfToken;
    }

    async function secureArtFetch(url, options = {}) {
        const method = String(options.method || 'GET').toUpperCase();
        const headers = new Headers(options.headers || {});
        headers.set('Accept', 'application/json');

        if (method !== 'GET' && method !== 'HEAD') {
            if (!artCsrfToken) await loadArtCsrfToken();
            headers.set('X-CSRF-Token', artCsrfToken);
            headers.set('Content-Type', 'application/json');
        }

        const response = await fetch(url, {
            ...options,
            method,
            headers,
            credentials: 'same-origin',
            cache: 'no-store'
        });

        if (response.status === 401) {
            window.location.href = '/login';
            throw new Error('Authentication required.');
        }

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(data.error || 'Secure ART operation failed.');
            error.duplicate = data.duplicate || null;
            throw error;
        }
        return data;
    }

    async function initializeSecureArtNode() {
        try {
            const response = await fetch('/api/firebase-config', {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { 'Accept': 'application/json' }
            });
            const configData = await response.json().catch(() => ({}));

            if (configData.facility_name) {
                const titleLabel = document.getElementById('facility-db-title');
                if (titleLabel) {
                    titleLabel.innerText = `${configData.facility_name} • PLHIV Client Registry Logs`;
                }
            }
const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            const roleBadge = document.getElementById('user-role-badge');
            if (roleBadge) {
                roleBadge.innerText = `Clearance: ${clearance}`;
            }

            await loadArtCsrfToken();
            artInitialized = true;

            if (window.initializeLocalRegistryControllers) {
                await window.initializeLocalRegistryControllers();
            }

            // Accept dashboard deep links for a retention filter or a specific client UIC.
            // The filter travels in the URL fragment (not the query string) so it is never sent to the server.
            const deepLinkParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
            const requestedRetention = deepLinkParams.get('filter-retention');
            if (requestedRetention) {
                const retentionSelect = document.getElementById('filter-retention');
                const wanted = requestedRetention.trim();
                if (retentionSelect && Array.from(retentionSelect.options).some(option => option.value.toLowerCase() === wanted.toLowerCase())) {
                    retentionSelect.value = Array.from(retentionSelect.options).find(option => option.value.toLowerCase() === wanted.toLowerCase()).value;
                    applyActiveRegistryFilters();
                }
            }
            if (requestedRetention) window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
        } catch (err) {
            const tbody = document.getElementById('master-table-body');
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="11" class="p-4 text-center text-rose-500 font-semibold">Unable to initialize the secure ART registry.</td></tr>`;
            }
            const count = document.getElementById('record-count');
            if (count) count.innerText = '0';
        }
    }

    window.secureArtFetch = secureArtFetch;
    window.loadArtCsrfToken = loadArtCsrfToken;
    window.addEventListener('DOMContentLoaded', initializeSecureArtNode, { once: true });
