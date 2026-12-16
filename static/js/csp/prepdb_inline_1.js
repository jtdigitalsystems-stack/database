// Extracted from templates/prepdb.html; execution order preserved.

        let prepCsrfToken = null;
        let prepInitialized = false;

        async function loadPrepCsrfToken() {
            const response = await fetch('/api/prep/csrf-token', {
                credentials: 'same-origin',
                cache: 'no-store'
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success || !data.csrf_token) {
                throw new Error(data.error || 'Unable to initialize security token.');
            }
            prepCsrfToken = data.csrf_token;
            return prepCsrfToken;
        }

        async function securePrepFetch(url, options = {}) {
            const method = String(options.method || 'GET').toUpperCase();
            const headers = new Headers(options.headers || {});
            headers.set('Accept', 'application/json');

            if (method !== 'GET' && method !== 'HEAD') {
                if (!prepCsrfToken) await loadPrepCsrfToken();
                headers.set('X-CSRF-Token', prepCsrfToken);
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
                throw new Error(data.error || 'Secure PrEP operation failed.');
            }
            return data;
        }

        async function initializeSecurePrepNode() {
            try {
                const response = await fetch('/api/firebase-config', {
                    credentials: 'same-origin',
                    cache: 'no-store'
                });
                const data = await response.json().catch(() => ({}));

                if (response.ok && data.facility_name) {
                    const titleLabel = document.getElementById('facility-db-title');
                    if (titleLabel) {
                        titleLabel.innerText = `${data.facility_name} • PrEP Client Registry Logs`;
                    }
                }

                const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
                const roleBadge = document.getElementById('user-role-badge');
                if (roleBadge) {
                    roleBadge.innerText = `Clearance: ${clearance}`;
                }

                await loadPrepCsrfToken();
                prepInitialized = true;

                if (window.initializeLocalRegistryControllers) {
                    window.initializeLocalRegistryControllers();
                }
            } catch (error) {
                const tbody = document.getElementById('master-table-body');
                if (tbody) {
                    tbody.innerHTML = `<tr><td colspan="8" class="p-4 text-center text-rose-600 font-semibold">Unable to initialize secure PrEP registry access.</td></tr>`;
                }
            }
        }

        document.addEventListener('DOMContentLoaded', () => {
            initializeSecurePrepNode();
        });
    