// Page navigation formerly implemented with inline onclick attributes.
document.addEventListener('click', (event) => {
    const navigationControl = event.target.closest('[data-navigate]');
    if (!navigationControl) return;

    const destination = navigationControl.dataset.navigate;
    if (destination) window.location.assign(destination);
});

async function loadHubContextData() {
            const navLabel = document.getElementById('nav-facility-name');
            const heroLabel = document.getElementById('hero-facility-name');
            const userTag = document.getElementById('user-display-name');

            try {
                const [staffResponse, facilityResponse] = await Promise.all([
                    fetch('/api/staff/me', {
                        method: 'GET',
                        credentials: 'same-origin',
                        cache: 'no-store',
                        headers: { 'Accept': 'application/json' }
                    }),
                    fetch('/api/firebase-config', {
                        method: 'GET',
                        credentials: 'same-origin',
                        cache: 'no-store',
                        headers: { 'Accept': 'application/json' }
                    })
                ]);

                if (staffResponse.status === 401 || facilityResponse.status === 401) {
                    window.location.replace('document.body.dataset.loginUrl');
                    return;
                }

                if (!staffResponse.ok) {
                    throw new Error(`Staff context request failed (${staffResponse.status}).`);
                }
                if (!facilityResponse.ok) {
                    throw new Error(`Facility context request failed (${facilityResponse.status}).`);
                }

                const staffData = await staffResponse.json();
                const facilityData = await facilityResponse.json();

                if (staffData.success !== true || facilityData.success !== true) {
                    throw new Error('The server did not return a valid staff/facility context.');
                }

                const staff = staffData.staff || {};
                const staffName = String(
                    staff.name || staff.displayName || staff.email || 'Clinical Staff'
                ).trim();

                // Support both the current facility_name field and older facility records
                // that may store the display name as name.
                const facilityName = String(
                    facilityData.facility_name ||
                    facilityData.name ||
                    facilityData.facility?.facility_name ||
                    facilityData.facility?.name ||
                    facilityData.facility_id ||
                    staff.facility_id ||
                    'Facility'
                ).trim();

                if (userTag) userTag.textContent = `Welcome back ${staffName}`;
                if (navLabel) navLabel.textContent = `${facilityName} Client Database`;
                if (heroLabel) heroLabel.textContent = `${facilityName} Client Database`;

                // Surface useful diagnostics if the server has no facility display name.
                if (facilityName === 'Facility') {
                    console.warn('Facility context returned without a display name.', {
                        staffFacilityId: staff.facility_id,
                        response: facilityData
                    });
                }
            } catch (error) {
                console.error('Failed to load authenticated hub context:', error);
                if (userTag) userTag.textContent = 'Welcome back';
                if (navLabel) navLabel.textContent = 'Facility unavailable';
                if (heroLabel) heroLabel.textContent = 'Client Database';
            }
        }

        // Retention mini-dashboard uses the same authoritative outcome and Section V
        // refill classification as dbv3.html. Keep these rules synchronized.
        function normalizeArtOutcome(value) {
            return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        }

        function resolveArtOutcome(registryData, demoData) {
            const candidates = [
                demoData?.outcome,
                demoData?.['ART OUTCOME'],
                demoData?.currentArtOutcome,
                registryData?.['ART OUTCOME'],
                registryData?.currentArtOutcome,
                registryData?.outcome,
                registryData?.retentionStatus,
                demoData?.retentionStatus
            ];
            for (const candidate of candidates) {
                const value = String(candidate ?? '').trim();
                if (value && !['---', 'n/a', 'na', 'unknown'].includes(value.toLowerCase())) return value;
            }
            return '';
        }

        function resolveSectionVStatus(registryData, demoData) {
            const source = { ...(demoData || {}), ...(registryData || {}) };
            if (!Array.isArray(source.refillLogs) && Array.isArray(demoData?.refillLogs)) source.refillLogs = demoData.refillLogs;
            if (!source.dispenseDate) source.dispenseDate = demoData?.dispenseDate || '';
            if (source.pillsDispensed === undefined || source.pillsDispensed === null || source.pillsDispensed === '') source.pillsDispensed = demoData?.pillsDispensed ?? '';

            const logs = Array.isArray(source.refillLogs) ? source.refillLogs.map(log => ({
                date: String(log?.date || '').slice(0, 10),
                pills: Number(log?.pills) || 0
            })).filter(log => /^\d{4}-\d{2}-\d{2}$/.test(log.date) && log.pills > 0) : [];

            const currentDate = String(source.dispenseDate || '').slice(0, 10);
            const currentPills = Number.parseInt(source.pillsDispensed, 10) || 0;
            if (/^\d{4}-\d{2}-\d{2}$/.test(currentDate) && currentPills > 0 &&
                !logs.some(log => log.date === currentDate && log.pills === currentPills)) {
                logs.push({ date: currentDate, pills: currentPills });
            }
            logs.sort((a, b) => a.date.localeCompare(b.date));
            if (!logs.length) return 'DUE';

            const parseLocalDate = value => {
                const [y, m, d] = value.split('-').map(Number);
                return new Date(y, m - 1, d);
            };
            let balance = 0;
            let pointer = null;
            for (const log of logs) {
                const date = parseLocalDate(log.date);
                if (!pointer) { balance = log.pills; pointer = date; }
                else {
                    const days = Math.max(0, Math.floor((date - pointer) / 86400000));
                    balance = Math.max(0, balance - days) + log.pills;
                    pointer = date;
                }
            }
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            balance = Math.max(-999, balance - Math.max(0, Math.floor((today - pointer) / 86400000)));
            return balance >= 1 ? 'ACTIVE' : (Math.abs(balance) > 30 ? 'LTFU' : 'DUE');
        }

        function resolveDashboardRetentionStatus(registryData, demoData) {
            const rawOutcome = resolveArtOutcome(registryData, demoData);
            const normalized = normalizeArtOutcome(rawOutcome);
            if (['deceased', 'dead', 'died', 'deceasedclient'].includes(normalized)) return 'Deceased';
            if (['transout', 'transferredout', 'transferout', 'transferredoutofcare', 'transferredtoanotherfacility'].includes(normalized)) return 'Trans-out';

            // Match dbv3's resolveRegistryTableArtStatus exactly.
            const sectionVStatus = resolveSectionVStatus(registryData, demoData);
            if (sectionVStatus === 'LTFU') return 'LTFU';
            if (sectionVStatus === 'DUE') return 'DUE';
            if (sectionVStatus === 'ACTIVE') return 'Alive on ART';
            return rawOutcome || '---';
        }

        async function loadRetentionMiniDashboard() {
            const statusNode = document.getElementById('retention-mini-status');
            try {
                const response = await fetch('/api/art/registry', {
                    method: 'GET', credentials: 'same-origin', cache: 'no-store',
                    headers: { 'Accept': 'application/json' }
                });
                if (response.status === 401) { window.location.replace('document.body.dataset.loginUrl'); return; }
                const payload = await response.json().catch(() => ({}));
                if (!response.ok || payload.success !== true || !Array.isArray(payload.records)) {
                    throw new Error(payload.error || `Registry request failed (${response.status}).`);
                }

                const counts = { alive: 0, due: 0, ltfu: 0, deceased: 0, transOut: 0 };
                payload.records.forEach(record => {
                    const registry = record.registry || {};
                    const demographics = record.demographics || {};
                    const status = resolveDashboardRetentionStatus(registry, demographics);
                    if (status === 'Alive on ART') counts.alive++;
                    else if (status === 'DUE') counts.due++;
                    else if (status === 'LTFU') counts.ltfu++;
                    else if (status === 'Deceased') counts.deceased++;
                    else if (status === 'Trans-out') counts.transOut++;
                });

                document.getElementById('retention-count-alive').textContent = String(counts.alive);
                document.getElementById('retention-count-due').textContent = String(counts.due);
                document.getElementById('retention-count-ltfu').textContent = String(counts.ltfu);
                document.getElementById('retention-count-deceased').textContent = String(counts.deceased);
                const transOutNode = document.getElementById('retention-count-transout');
                if (transOutNode) transOutNode.textContent = String(counts.transOut);
                if (statusNode) statusNode.textContent = `Updated ${new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})} · Statuses follow dbv3 ART Outcome and Section V rules.`;
            } catch (error) {
                console.error('Unable to load retention mini-dashboard:', error);
                if (statusNode) statusNode.textContent = 'Unable to load retention statistics. Refresh or check your access.';
            }
        }

        function bindRetentionMiniDashboard() {
            const toggle = document.getElementById('retention-mini-toggle');
            const content = document.getElementById('retention-mini-content');
            const chevron = document.getElementById('retention-mini-chevron');
            toggle?.addEventListener('click', () => {
                const expanded = toggle.getAttribute('aria-expanded') === 'true';
                toggle.setAttribute('aria-expanded', String(!expanded));
                content?.classList.toggle('hidden', expanded);
                chevron?.classList.toggle('rotate-180', !expanded);
            });
            document.querySelectorAll('[data-retention-filter]').forEach(button => {
                button.addEventListener('click', () => {
                    const filter = button.getAttribute('data-retention-filter') || '';
                    window.location.href = `/dbv3.html?filter-retention=${encodeURIComponent(filter)}`;
                });
            });
            loadRetentionMiniDashboard();
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                loadHubContextData();
                bindRetentionMiniDashboard();
            }, { once: true });
        } else {
            loadHubContextData();
            bindRetentionMiniDashboard();
        }
