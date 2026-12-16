// Extracted from templates/dbv3.html; execution order preserved.

        console.log('🔥 ART DELETE V1 LOADED - dbv3.html');
        let currentClient = {};
        let isNewRecordMode = false;
        
        let rawCachedRegistrySnapshot = [];
        let rawCachedDemographicsSnapshot = [];
        let clientCodeSortDirection = "asc";

        function addCD4Field() {
            const zone = document.getElementById('cd4-entry-zone');
            if(!zone) return;
            const entryId = 'cd4-' + Date.now();
            const div = document.createElement('div');
            div.id = entryId;
            div.className = "flex gap-2 items-end bg-teal-50/30 border border-teal-100 p-2 rounded mt-2";
            div.innerHTML = `
                <div class="flex-1">
                    <label class="text-[9px] uppercase font-bold text-teal-800">CD4 Count (cells/µL)</label>
                    <input type="number" class="w-full border border-slate-200 bg-white rounded p-1 text-[11px] focus:outline-none">
                </div>
                <div class="w-28">
                    <label class="text-[9px] uppercase font-bold text-teal-800">Test Date</label>
                    <input type="date" class="w-full border border-slate-200 bg-white rounded p-1 text-[11px] font-mono focus:outline-none">
                </div>
                <button type="button" onclick="document.getElementById('${entryId}').remove()" class="text-rose-400 hover:text-rose-600 p-1 mb-0.5"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
            `;
            zone.appendChild(div);
            lucide.createIcons();
        }

        function addVLField() {
            const zone = document.getElementById('vl-entry-zone');
            if(!zone) return;
            const entryId = 'vl-' + Date.now();
            const div = document.createElement('div');
            div.id = entryId;
            div.className = "flex gap-2 items-end bg-rose-50/30 border border-rose-100 p-2 rounded mt-2";
            div.innerHTML = `
                <div class="flex-1">
                    <label class="text-[9px] uppercase font-bold text-rose-800">VL Count (copies/mL)</label>
                    <input type="number" class="w-full border border-slate-200 bg-white rounded p-1 text-[11px] focus:outline-none">
                </div>
                <div class="w-28">
                    <label class="text-[9px] uppercase font-bold text-rose-800">Test Date</label>
                    <input type="date" class="w-full border border-slate-200 bg-white rounded p-1 text-[11px] font-mono focus:outline-none">
                </div>
                <button type="button" onclick="document.getElementById('${entryId}').remove()" class="text-rose-400 hover:text-rose-600 p-1 mb-0.5"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
            `;
            zone.appendChild(div);
            lucide.createIcons();
        }

        function runAutomatedUicBirthdayExtractor(uicStringValue) {
            const sanitizedValue = uicStringValue.trim();
            if (sanitizedValue.length !== 14) return;
            
            const dateExtractionSubstring = sanitizedValue.slice(-8);
            if (!/^\d{8}$/.test(dateExtractionSubstring)) return; 
            
            const extractedMonthStr = dateExtractionSubstring.substring(0, 2);
            const extractedDayStr = dateExtractionSubstring.substring(2, 4);
            const extractedYearStr = dateExtractionSubstring.substring(4, 8);
            
            const constructedIsoDateString = `${extractedYearStr}-${extractedMonthStr}-${extractedDayStr}`;
            
            const testDateInstance = new Date(constructedIsoDateString);
            if (isNaN(testDateInstance.getTime())) return; 
            
            const birthdayInputNode = document.getElementById('input-bday');
            if (birthdayInputNode) {
                birthdayInputNode.value = constructedIsoDateString;
                handleBdayInput(constructedIsoDateString); 
            }
        }

        function windowInitKPMultiSelectPayload(kpJoinedString) {
            const zone = document.getElementById('input-kp-multiselect-zone');
            if (!zone) return;
            const checkboxes = zone.querySelectorAll('input[type="checkbox"]');
            const tokenArrays = kpJoinedString ? kpJoinedString.split(',').map(s => s.trim()) : [];
            
            checkboxes.forEach(box => {
                box.checked = tokenArrays.includes(box.value);
            });
        }

        function extractKPMultiselectJoinedString() {
            const zone = document.getElementById('input-kp-multiselect-zone');
            if (!zone) return 'Specify';
            const checkedValues = Array.from(zone.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
            return checkedValues.length > 0 ? checkedValues.join(', ') : 'Specify';
        }

        window.initializeLocalRegistryControllers = async function() {
            lucide.createIcons();

            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            if (clearance === 'Viewer') {
                const addRecordBtn = document.getElementById('btn-add-record');
                if (addRecordBtn) addRecordBtn.style.display = 'none';
                const importRecordBtn = document.getElementById('btn-import-record');
                if (importRecordBtn) importRecordBtn.style.display = 'none';
            }

            initRealtimeRegistryListener();
            bindFormActionHandlers();
        };

        function calculateAge(birthdate) {
            if (!birthdate) return null;
            const birth = new Date(birthdate);
            if (isNaN(birth.getTime())) return null;
            const today = new Date();
            let age = today.getFullYear() - birth.getFullYear();
            const monthDiff = today.getMonth() - birth.getMonth();
            if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
                age--;
            }
            return age >= 0 ? age : 0;
        }

        function handleBdayInput(val) {
            const calculated = calculateAge(val);
            document.getElementById('input-age-dynamic').innerText = calculated !== null ? `Age: ${calculated}` : 'Age: --';
        }

        function openClientModal(uic, mode = 'view') {
            const modal = document.getElementById('client-modal');
            if (!modal) return;
            
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            
            if (uic) {
                fetchClientDocument(uic, mode);
            } else {
                showDetails('', {}, true);
                toggleEditMode(true);
            }
        }

        function closeClientModal() {
            const modal = document.getElementById('client-modal');
            if (modal) {
                modal.classList.remove('flex');
                modal.classList.add('hidden');
            }
        }

        function toggleEditMode(isEditing) {
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            if (clearance === 'Viewer' && isEditing) {
                alert("Insufficient permissions!");
                return;
            }
            document.getElementById('wrapper-view').classList.toggle('hidden', isEditing);
            document.getElementById('wrapper-edit').classList.toggle('hidden', !isEditing);
            document.getElementById('btn-edit').classList.toggle('hidden', isEditing);
        }

        function toggleConfirmatoryFields() {
            const status = document.getElementById('input-confirmatory-status').value;
            const targetDiv = document.getElementById('cond-confirmatory');
            if (targetDiv) {
                targetDiv.classList.toggle('hidden', status !== 'Done');
            }
        }

        function handleOutcomeTick(outcome, checked) {
            const deceasedTick = document.getElementById('input-mark-deceased');
            const transoutTick = document.getElementById('input-mark-transout');
            const outcomeDropdown = document.getElementById('input-outcome');
            if (!deceasedTick || !transoutTick || !outcomeDropdown) return;

            // The tick controls are mutually exclusive. Deceased has highest precedence.
            if (outcome === 'Deceased' && checked) transoutTick.checked = false;
            if (outcome === 'Trans-out' && checked) deceasedTick.checked = false;

            if (deceasedTick.checked) outcomeDropdown.value = 'Deceased';
            else if (transoutTick.checked) outcomeDropdown.value = 'Trans-out';
            else if (outcomeDropdown.value === 'Deceased' || outcomeDropdown.value === 'Trans-out') {
                outcomeDropdown.value = 'Alive on ART';
            }
            toggleConditionalFields();
        }

        function syncOutcomeTicks(outcome) {
            const deceasedTick = document.getElementById('input-mark-deceased');
            const transoutTick = document.getElementById('input-mark-transout');
            if (deceasedTick) deceasedTick.checked = outcome === 'Deceased';
            if (transoutTick) transoutTick.checked = outcome === 'Trans-out';
        }

        function updateOutcomeFieldLabels(outcome) {
            const dateLabel = outcome === 'Deceased' ? 'Death Date' :
                outcome === 'Trans-out' ? 'Trans Out Date' : 'Outcome Date';
            const detailsLabel = outcome === 'Deceased' ? 'Death Details' :
                outcome === 'Trans-out' ? 'Trans Out To' : 'Outcome Details';

            const formDateLabel = document.getElementById('lbl-out-date');
            const formDetailsLabel = document.getElementById('lbl-out-to');
            const viewDateLabel = document.getElementById('view-out-date-label');
            const viewDetailsLabel = document.getElementById('view-out-to-label');

            if (formDateLabel) formDateLabel.innerText = dateLabel;
            if (formDetailsLabel) formDetailsLabel.innerText = detailsLabel;
            if (viewDateLabel) viewDateLabel.innerText = dateLabel;
            if (viewDetailsLabel) viewDetailsLabel.innerText = detailsLabel;
        }

        function toggleConditionalFields() {
            const inception = document.getElementById('input-inception').value;
            const outcome = document.getElementById('input-outcome').value;
            updateOutcomeFieldLabels(outcome);
            
            const incDiv = document.getElementById('cond-inception');
            if (incDiv) {
                incDiv.classList.toggle('hidden', inception === 'OPD');
                if (inception === 'Trans-in') {
                    document.getElementById('lbl-inc-date').innerText = 'Trans-in Date';
                    document.getElementById('lbl-inc-from').innerText = 'Trans-in From';
                } else if (inception === 'Referred') {
                    document.getElementById('lbl-inc-date').innerText = 'Referred Date';
                    document.getElementById('lbl-inc-from').innerText = 'Referred From';
                }
            }

            const outDiv = document.getElementById('cond-outcome');
            if (outDiv) {
                outDiv.classList.toggle('hidden', outcome === 'Alive on ART' || outcome === 'Active' || outcome === 'LTFU');
            }
        }

        function toggleProphylaxisFields(target) {
            const element = document.getElementById(`input-${target}`);
            if (element) {
                const isChecked = element.checked;
                document.getElementById(`cond-${target}-dates`).classList.toggle('hidden', !isChecked);
            }
        }

        function toggleTbFields() {
            const element = document.getElementById('input-tb-status');
            if (element) {
                const tbVal = element.value;
                document.getElementById('cond-tb-dates').classList.toggle('hidden', tbVal === 'No active TB');
            }
        }

        function toggleOIContainer() {
            const element = document.getElementById('input-oi-history');
            if (element) {
                const hasOI = element.checked;
                const container = document.getElementById('oi-container');
                if (container) {
                    container.classList.toggle('hidden', !hasOI);
                    if (hasOI && document.getElementById('oi-list').children.length === 0) {
                        addOIField();
                    }
                }
            }
        }

        function addOIField(type = '', date = '') {
            const list = document.getElementById('oi-list');
            if (!list) return;
            const rowId = 'oi-' + Date.now() + Math.random().toString(36).substr(2, 5);
            const div = document.createElement('div');
            div.id = rowId;
            div.className = "flex gap-2 items-end bg-white p-2 rounded border border-slate-200";
            
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            const isViewer = clearance === 'Viewer';

            div.innerHTML = `
                <div class="flex-1">
                    <label class="text-[9px] uppercase font-bold text-slate-400">STI/OI Type</label>
                    <input type="text" value="${escapeHtml(type)}" ${isViewer ? 'disabled' : ''} class="w-full border border-slate-200 rounded p-1 text-[11px] focus:outline-none focus:border-teal-500">
                </div>
                <div class="w-28">
                    <label class="text-[9px] uppercase font-bold text-slate-400">Diagnosis Date</label>
                    <input type="date" value="${escapeHtml(date)}" ${isViewer ? 'disabled' : ''} class="w-full border border-slate-200 rounded p-1 text-[11px] font-mono focus:outline-none focus:border-teal-500">
                </div>
                <button type="button" onclick="document.getElementById('${rowId}').remove()" class="text-rose-400 hover:text-rose-600 p-1 mb-0.5 ${isViewer ? 'hidden' : ''}">
                    <i data-lucide="trash-2" class="w-4 h-4"></i>
                </button>
            `;
            list.appendChild(div);
            lucide.createIcons();
        }

        function calculateTOT(t0DateVal, artDateVal) {
            const totView = document.getElementById('view-art-tot');
            const totInput = document.getElementById('input-art-tot'); 

            if (!totView || !totInput || !t0DateVal || !artDateVal) return;

            const t0 = new Date(t0DateVal);
            const art = new Date(artDateVal);

            if (!isNaN(t0.getTime()) && !isNaN(art.getTime())) {
                const diffTime = art.getTime() - t0.getTime();
                const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

                let totResult = "SDART";
                if (diffDays === 0) totResult = "SDART";
                else if (diffDays > 0 && diffDays <= 7) totResult = "≤7 Days";
                else if (diffDays > 7) totResult = ">7 Days";

                totView.innerText = totResult;
                totInput.value = totResult;
            }
        }

        async function initRealtimeRegistryListener() {
            if (!artInitialized) return;

            try {
                const data = await secureArtFetch('/api/art/registry');
                const records = Array.isArray(data.records) ? data.records : [];

                rawCachedRegistrySnapshot = records.map(record => ({
                    ...(record.registry || {}),
                    id: record.id
                }));

                rawCachedDemographicsSnapshot = records.map(record => ({
                    ...(record.demographics || {}),
                    id: record.id
                }));

                applyActiveRegistryFilters();
            } catch (err) {
                const tbody = document.getElementById('master-table-body');
                if (tbody) {
                    tbody.innerHTML = `<tr><td colspan="11" class="p-4 text-center text-rose-500 font-semibold">Unable to load the secure ART registry.</td></tr>`;
                }
                const count = document.getElementById('record-count');
                if (count) count.innerText = '0';
            }
        }

        function escapeHtml(value) {
            return String(value ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        function safeHttpUrl(value) {
            try {
                const url = new URL(String(value || '').trim());
                return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : '';
            } catch (_) {
                return '';
            }
        }

        function normalizeFilterText(value) {
            return String(value ?? '').trim().toLowerCase();
        }

        // VL eligibility follows vl.html: EDATE(ART Initiation Date, 6) <= reporting month-end
        // AND Current ART Outcome is Alive on ARV. "Up to date" additionally requires
        // a latest VL assessment within the rolling 12-month reporting window.
        function parseRegistryDate(value) {
            if (value === null || value === undefined || String(value).trim() === '' || String(value).trim() === '---') return null;
            // Firestore Timestamp support, in case a date is returned as a timestamp object.
            if (value && typeof value.toDate === 'function') value = value.toDate();
            if (value instanceof Date && !Number.isNaN(value.getTime())) {
                return new Date(value.getFullYear(), value.getMonth(), value.getDate());
            }
            if (typeof value === 'number' && Number.isFinite(value)) {
                // Support Excel serial dates as well as ordinary date strings.
                const excelDate = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
                if (!Number.isNaN(excelDate.getTime())) return new Date(excelDate.getUTCFullYear(), excelDate.getUTCMonth(), excelDate.getUTCDate());
            }
            const text = String(value).trim();
            let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
            if (match) {
                const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
                return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
            }
            match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
            if (match) {
                const first = Number(match[1]), second = Number(match[2]), year = Number(match[3]);
                // Match the linelist parser's day/month handling for unambiguous dates.
                const month = first > 12 ? second : first;
                const day = first > 12 ? first : second;
                const date = new Date(year, month - 1, day);
                return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
            }
            const parsed = new Date(text);
            return Number.isNaN(parsed.getTime()) ? null : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
        }

        function addRegistryMonthsExcel(date, months) {
            if (!date) return null;
            const targetFirst = new Date(date.getFullYear(), date.getMonth() + months, 1);
            const lastDay = new Date(targetFirst.getFullYear(), targetFirst.getMonth() + 1, 0).getDate();
            return new Date(targetFirst.getFullYear(), targetFirst.getMonth(), Math.min(date.getDate(), lastDay));
        }

        // The demographics document's `outcome` is the authoritative ART OUTCOME
        // saved by the client form. Registry retentionStatus is a mirrored/legacy field
        // and can be stale, so it must only be used as a fallback.
        function resolveRegistryArtOutcome(registryData, demoData) {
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

        function resolveRegistryVlEligibility(registryData, demoData) {
            // Section V (ART Refill & Follow-up) is the operational source of truth
            // for ACTIVE / DUE / LTFU. A stale ART OUTCOME value must not turn a
            // Section V LTFU client into an eligible client.
            const rawOutcome = resolveRegistryArtOutcome(registryData, demoData);
            const normalizedOutcome = String(rawOutcome).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            const isExceptionalOutcome = ['deceased', 'dead', 'died', 'transout', 'transferredout'].includes(normalizedOutcome);
            const sectionVStatus = resolveSectionVRefillStatus(registryData, demoData);
            // ACTIVE and DUE remain in care for this workflow; LTFU, deceased,
            // and trans-out clients are not counted as VL eligible.
            const aliveOnArt = !isExceptionalOutcome && sectionVStatus !== 'LTFU';

            const artDateValue = registryData?.artEnrollmentDate || registryData?.artDate ||
                demoData?.artDate || registryData?.['DATE ENROLLED TO ART'] ||
                demoData?.['DATE ENROLLED TO ART'] || registryData?.['ART Initiation: Date'] ||
                demoData?.['ART Initiation: Date'] || '';
            const artDate = parseRegistryDate(artDateValue);

            // Latest VL assessment date: use the newest date across saved VL history and
            // any direct/mapped date field. dbv3 normally stores this in vlLogs[].date.
            const vlDateCandidates = [
                registryData?.vlAssessmentDate, registryData?.latestVlDate, registryData?.vlDate,
                demoData?.vlAssessmentDate, demoData?.latestVlDate, demoData?.vlDate,
                registryData?.['VIRAL LOADD ASSESMENT TEST DATE'], demoData?.['VIRAL LOADD ASSESMENT TEST DATE'],
                registryData?.['Latest VL: Date'], demoData?.['Latest VL: Date']
            ];
            const vlLogs = [
                ...(Array.isArray(registryData?.vlLogs) ? registryData.vlLogs : []),
                ...(Array.isArray(demoData?.vlLogs) ? demoData.vlLogs : [])
            ];
            vlLogs.forEach(log => vlDateCandidates.push(log?.date));
            const vlDates = vlDateCandidates.map(parseRegistryDate).filter(Boolean);
            const latestVlDate = vlDates.length
                ? vlDates.reduce((latest, date) => date > latest ? date : latest)
                : null;

            // dbv3 has no reporting-month selector, so use the current calendar month-end,
            // exactly as vl.html does after a reporting month is selected.
            const now = new Date();
            const referencePeriod = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            const windowStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
            const sixMonthDate = addRegistryMonthsExcel(artDate, 6);

            // Mirrors vl.html: EDATE(ART Initiation: Date, 6) <= Reference Period
            // AND Current ART Outcome = "alive on arv".
            const eligible = aliveOnArt && !!sixMonthDate && sixMonthDate <= referencePeriod;

            // Mirrors vl.html's 12-month VL testing window, inclusive of both endpoints.
            const upToDate = eligible && !!latestVlDate &&
                latestVlDate >= windowStart && latestVlDate <= referencePeriod;

            return { eligible, upToDate, artDate, latestVlDate, referencePeriod, windowStart, sixMonthDate };
        }

        function resolveRegistryVlStatus(data) {
            const existing = String(data?.vlStatus ?? '').trim();
            if (existing && !['unknown', '---', 'n/a', 'na'].includes(existing.toLowerCase())) {
                const normalized = existing.toLowerCase();
                if (normalized.includes('not suppressed') || normalized.includes('unsuppressed')) return 'Not Suppressed';
                if (normalized.includes('suppress')) return 'Suppressed';
                return existing;
            }

            const raw = String(data?.vlValue ?? '').trim().toLowerCase();
            if (!raw || raw === '---') return 'Unknown';
            if (raw.includes('undetectable') || /\b(?:ud|nd|tnd|blq|undetected|not detected|none detected)\b/.test(raw)) {
                return 'Suppressed';
            }
            const match = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
            if (match) return Number(match[0]) < 1000 ? 'Suppressed' : 'Not Suppressed';
            return 'Unknown';
        }

        // Calculate Section V refill status from the same saved inputs used by dbv3's refill tracker.
        // DUE is a refill-follow-up subset of Alive on ART; it does not replace the ART outcome.
        function resolveSectionVRefillStatus(registryData, demoData) {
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

        // Table status follows Section V's refill/follow-up badge rather than a potentially
        // stale mirrored ART OUTCOME. Preserve terminal outcomes (Deceased / Trans-out).
        function resolveRegistryTableArtStatus(registryData, demoData) {
            const rawOutcome = resolveRegistryArtOutcome(registryData, demoData);
            const normalizedOutcome = String(rawOutcome || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            if (['deceased', 'dead', 'died', 'deceasedclient'].includes(normalizedOutcome)) return 'Deceased';
            if (['transout', 'transferredout', 'transferout', 'transferredoutofcare', 'transferredtoanotherfacility'].includes(normalizedOutcome)) return 'Trans-out';

            const sectionVStatus = resolveSectionVRefillStatus(registryData, demoData);
            if (sectionVStatus === 'LTFU') return 'LTFU';
            if (sectionVStatus === 'DUE') return 'DUE';
            if (sectionVStatus === 'ACTIVE') return 'Alive on ART';
            return rawOutcome || '---';
        }

        function normalizeRetentionOutcome(value) {
            const normalized = normalizeFilterText(value);
            if (normalized === 'active' || normalized === 'alive on art') return 'alive on art';
            if (normalized === 'deceased' || normalized === 'trans-out' || normalized === 'trans out') return normalized.replace('trans out', 'trans-out');
            return normalized;
        }

        function applyActiveRegistryFilters() {
            const tbody = document.getElementById('master-table-body');
            if (!tbody) return;
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';

            const searchVal = normalizeFilterText(document.getElementById('table-search')?.value);
            const filterVlEligibility = normalizeFilterText(document.getElementById('filter-vl-eligibility')?.value);
            const filterVl = normalizeFilterText(document.getElementById('filter-vl')?.value);
            const filterRetention = normalizeFilterText(document.getElementById('filter-retention')?.value);
            const filterStart = document.getElementById('filter-date-start')?.value || '';
            const filterDateEnd = document.getElementById('filter-date-end')?.value || '';

            tbody.innerHTML = '';

            const filteredRecords = rawCachedRegistrySnapshot.filter(data => {
                const uic = String(data.id || '');
                const demoData = rawCachedDemographicsSnapshot.find(d => String(d.id) === uic) || {};
                const clientCode = String(data.generated_serial_code || demoData.generated_serial_code || '');
                const firstName = String(demoData.firstName || '');
                const lastName = String(demoData.lastName || '');
                const middleName = String(demoData.middleName || '');
                const fullName = `${firstName} ${middleName} ${lastName}`.trim();

                if (searchVal) {
                    const haystack = [uic, clientCode, firstName, middleName, lastName, fullName]
                        .map(normalizeFilterText);
                    if (!haystack.some(value => value.includes(searchVal))) return false;
                }

                // VL eligibility is evaluated independently from viral-load suppression status.
                // "Up to date" means eligible AND latest VL assessment is within the last 12-month window.
                if (filterVlEligibility) {
                    const vlEligibility = resolveRegistryVlEligibility(data, demoData);
                    if (filterVlEligibility === 'eligible' && !vlEligibility.eligible) return false;
                    if (filterVlEligibility === 'up-to-date' && !vlEligibility.upToDate) return false;
                }

                // Compare case-insensitively and derive a status when older records lack vlStatus.
                const vlStatus = normalizeFilterText(resolveRegistryVlStatus(data));
                if (filterVl && vlStatus !== filterVl) return false;

                // Retention filtering follows the same Section V-derived status shown in the table.
                const tableArtStatus = normalizeRetentionOutcome(resolveRegistryTableArtStatus(data, demoData));
                if (filterRetention && tableArtStatus !== filterRetention) return false;

                // Enrollment date can exist in either the registry or demographics payload.
                const enrollmentDate = String(
                    data.artEnrollmentDate || data.artDate || demoData.artDate || ''
                ).trim().slice(0, 10);

                if (filterStart || filterDateEnd) {
                    if (!enrollmentDate || enrollmentDate === '---') return false;
                    if (filterStart && enrollmentDate < filterStart) return false;
                    if (filterDateEnd && enrollmentDate > filterDateEnd) return false;
                }
                return true;
            });

            // Natural sorting keeps codes such as LAKAN-2 before LAKAN-10.
            filteredRecords.sort((a, b) => {
                const demoA = rawCachedDemographicsSnapshot.find(d => String(d.id) === String(a.id)) || {};
                const demoB = rawCachedDemographicsSnapshot.find(d => String(d.id) === String(b.id)) || {};
                const codeA = String(a.generated_serial_code || demoA.generated_serial_code || '').trim();
                const codeB = String(b.generated_serial_code || demoB.generated_serial_code || '').trim();
                if (!codeA && codeB) return 1;
                if (codeA && !codeB) return -1;
                return clientCodeSortDirection === 'asc'
                    ? codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' })
                    : codeB.localeCompare(codeA, undefined, { numeric: true, sensitivity: 'base' });
            });

            const count = document.getElementById('record-count');
            if (count) count.innerText = filteredRecords.length;

            const sortButton = document.getElementById('sort-client-code');
            const sortIcon = document.getElementById('sort-client-code-icon');
            if (sortButton) sortButton.setAttribute('aria-sort', clientCodeSortDirection === 'asc' ? 'ascending' : 'descending');
            if (sortIcon) sortIcon.textContent = clientCodeSortDirection === 'asc' ? '↑' : '↓';

            if (filteredRecords.length === 0) {
                tbody.innerHTML = `<tr><td colspan="11" class="p-4 text-center text-slate-400 italic">No operational files matching active filters.</td></tr>`;
                return;
            }

            filteredRecords.forEach((registryData) => {
                const uic = registryData.id;
                const demoData = rawCachedDemographicsSnapshot.find(d => String(d.id) === String(uic)) || {};

                const tr = document.createElement('tr');
                tr.className = "hover:bg-slate-50/80 transition-colors group";

                const isSuppressed = normalizeFilterText(resolveRegistryVlStatus(registryData)) === 'suppressed';
                const rawVlValue = registryData.vlValue ?? '---';
                const rawCd4Value = registryData.latestCd4Count ?? '---';

                let ohasisHtmlValueToken = '<span class="text-slate-300 italic">---</span>';
                const resolvedUrlString = safeHttpUrl(demoData.ohasisUrl || registryData.ohasisUrl || '');

                if (resolvedUrlString) {
                    ohasisHtmlValueToken = `<a href="${escapeHtml(resolvedUrlString)}" target="_blank" rel="noopener noreferrer" class="text-indigo-600 font-extrabold hover:underline flex items-center gap-1"><i data-lucide="link" class="w-3 h-3"></i> OHASIS</a>`;
                }

                const resolvedLastName = demoData.lastName || '';
                const resolvedFirstName = demoData.firstName || '';
                const fullNameDisplayToken = (resolvedLastName || resolvedFirstName) ? `${resolvedFirstName} ${resolvedLastName}`.trim() : '---';
                const resolvedClientCode = registryData.generated_serial_code || demoData.generated_serial_code || '---';
                const resolvedEnrollmentDate = registryData.artEnrollmentDate || registryData.artDate || demoData.artDate || '---';
                const resolvedVlStatus = resolveRegistryVlStatus(registryData);
                // Display the Section V ART Refill & Follow-up status so the client
                // table cannot remain falsely marked Alive on ART when refill logic says LTFU.
                const resolvedRetention = resolveRegistryTableArtStatus(registryData, demoData);
                const normalizedRetention = normalizeRetentionOutcome(resolvedRetention);
                const retentionBadgeClass = ['deceased', 'trans-out'].includes(normalizeFilterText(resolvedRetention))
                    ? 'bg-slate-100 text-slate-600 border border-slate-300'
                    : normalizedRetention === 'ltfu'
                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                        : ['alive on art', 'active'].includes(normalizedRetention)
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border border-amber-200';

                tr.innerHTML = `
                    <td class="py-2.5 px-4 font-mono">${ohasisHtmlValueToken}</td>
                    <td class="py-2.5 px-4 font-mono text-slate-600">${escapeHtml(resolvedEnrollmentDate)}</td>
                    <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHtml(fullNameDisplayToken)}</td>
                    <td class="py-2.5 px-4 font-mono font-bold text-teal-600">${escapeHtml(uic)}</td>
                    <td class="py-2.5 px-4 font-mono font-bold text-slate-700">${escapeHtml(resolvedClientCode)}</td>
                    <td class="py-2.5 px-4 font-mono text-slate-700 font-medium">${escapeHtml(rawVlValue)}</td>
                    <td class="py-2.5 px-4">
                        <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium ${isSuppressed ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}">
                            <span class="w-1 h-1 rounded-full ${isSuppressed ? 'bg-emerald-500' : 'bg-amber-500'}"></span>${escapeHtml(resolvedVlStatus)}
                        </span>
                    </td>
                    <td class="py-2.5 px-4 font-mono text-teal-700 font-bold">${escapeHtml(rawCd4Value)}</td>
                    <td class="py-2.5 px-4">
                        <span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium ${retentionBadgeClass}">${escapeHtml(resolvedRetention)}</span>
                    </td>
                    <td class="py-2.5 px-4 font-mono text-slate-600">${escapeHtml(registryData.nextRefillDate || '---')}</td>
                    <td class="py-2.5 px-4 text-center space-x-1">
                        <button type="button" data-action="view" data-uic="${escapeHtml(uic)}" class="text-xs bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 px-2 py-1 rounded transition">View</button>
                        <button type="button" data-action="edit" data-uic="${escapeHtml(uic)}" class="text-xs bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 px-2 py-1 rounded transition ${clearance === 'Viewer' ? 'hidden' : ''}">Edit</button>
                        <button type="button" data-action="delete" data-uic="${escapeHtml(uic)}" class="text-xs bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 px-2 py-1 rounded transition ${clearance === 'Viewer' ? 'hidden' : ''}">Delete</button>
                    </td>
                `;
                tbody.appendChild(tr);
            });

            tbody.querySelectorAll('[data-action]').forEach(button => {
                button.addEventListener('click', () => {
                    const action = button.dataset.action;
                    const uic = button.dataset.uic;
                    if (!uic) return;
                    if (action === 'view') window.openClientModal(uic, 'view');
                    if (action === 'edit') window.openClientModal(uic, 'edit');
                    if (action === 'delete') window.deleteClientRecord(uic);
                });
            });

            lucide.createIcons();
        }

        async function fetchClientDocument(uic, mode) {
            try {
                const response = await secureArtFetch('/api/art/client/lookup', {
                    method: 'POST',
                    body: JSON.stringify({ uic })
                });
                const demographics = response.demographics || {};
                const registry = response.registry || {};
                const mergedData = { ...demographics, ...registry, uic: response.uic || uic };

                showDetails(uic, mergedData, false);
                toggleEditMode(mode === 'edit');
            } catch (err) {
                alert(err.message || 'Unable to load ART client record.');
            }
        }

        function showDetails(uic, data, isNewRecord = false) {
            isNewRecordMode = isNewRecord;

            currentClient = data;
            currentClient.uic = uic;

            const badgeEl = document.getElementById('profile-card-badge');
            const viewSerialEl = document.getElementById('view-patient-code');

            if(isNewRecord) {
                if (badgeEl) {
                    badgeEl.innerText = "New Record Creation";
                    badgeEl.className = "text-[10px] bg-teal-100 text-teal-700 font-bold px-1.5 py-0.5 rounded border border-teal-200 uppercase";
                }
                document.getElementById('view-header-uic').innerText = "NEW REGISTRY ENTRY";
                document.getElementById('input-patient-code').value = '';
                if (viewSerialEl) viewSerialEl.innerText = "Awaiting manual text assignment...";
            } else {
                if (badgeEl) {
                    badgeEl.innerText = "Case Profile";
                    badgeEl.className = "text-[10px] bg-slate-100 text-slate-500 font-bold px-1.5 py-0.5 rounded border border-slate-200 uppercase";
                }
                document.getElementById('view-header-uic').innerText = uic;
                document.getElementById('input-patient-code').value = data.generated_serial_code || '';

                if (viewSerialEl) {
                    viewSerialEl.innerText = data.generated_serial_code || '---';
                }
            }

            if(document.getElementById('view-uic')) document.getElementById('view-uic').innerText = uic || '---';
            const mInitial = data.middleName ? ` ${data.middleName.charAt(0)}.` : '';
            const sfx = data.suffix ? `, ${data.suffix}` : '';
            if(document.getElementById('view-name')) document.getElementById('view-name').innerText = data.lastName ? `${data.lastName}, ${data.firstName}${mInitial}${sfx}` : '---';
            if(document.getElementById('view-sex')) document.getElementById('view-sex').innerText = data.sex || '---';
            if(document.getElementById('view-kp')) document.getElementById('view-kp').innerText = data.kp || '---';
            if(document.getElementById('view-bday')) document.getElementById('view-bday').innerText = data.bday || '---';
            if(document.getElementById('view-age')) document.getElementById('view-age').innerText = data.bday ? `${calculateAge(data.bday)} yrs old` : '---';
            if(document.getElementById('view-address')) document.getElementById('view-address').innerText = data.address || 'No address logged';
            if(document.getElementById('view-contact')) document.getElementById('view-contact').innerText = data.contactNumber || '---';
            if(document.getElementById('view-email')) document.getElementById('view-email').innerText = data.emailAddress || '---';
            if(document.getElementById('view-philhealth')) document.getElementById('view-philhealth').innerText = data.philhealthNumber || '---';
            
            if(document.getElementById('view-inception')) document.getElementById('view-inception').innerText = (data.inception || '---').toUpperCase();
            if(document.getElementById('view-outcome')) document.getElementById('view-outcome').innerText = (data.outcome || '---').toUpperCase();
            updateOutcomeFieldLabels(data.outcome || 'Alive on ART');
            if(document.getElementById('view-inc-date')) document.getElementById('view-inc-date').innerText = data.incDate || '---';
            if(document.getElementById('view-inc-from')) document.getElementById('view-inc-from').innerText = data.incFrom || '---';
            if(document.getElementById('view-out-date')) document.getElementById('view-out-date').innerText = data.outDate || '---';
            if(document.getElementById('view-out-to')) document.getElementById('view-out-to').innerText = data.outTo || '---';
            if(document.getElementById('view-mode-of-transmission')) document.getElementById('view-mode-of-transmission').innerText = data.modeOfTransmission || '---';
            if(document.getElementById('view-oi-history')) document.getElementById('view-oi-history').innerText = data.hasOi ? 'YES' : 'NO';
            if(document.getElementById('view-t0-date-summary')) document.getElementById('view-t0-date-summary').innerText = data.t0Date || '---';
            if(document.getElementById('view-t0-date')) document.getElementById('view-t0-date').innerText = data.t0Date || '---';
            if(document.getElementById('view-t0-result')) document.getElementById('view-t0-result').innerText = (data.t0Result || '---').toUpperCase();

            if(document.getElementById('view-art-date')) document.getElementById('view-art-date').innerText = data.artDate || '---';
            if(document.getElementById('view-art-tot')) document.getElementById('view-art-tot').innerText = data.artTot || '---';
            if(document.getElementById('view-art-regimen')) document.getElementById('view-art-regimen').innerText = data.artRegimen || '---';
            if(document.getElementById('view-art-by')) document.getElementById('view-art-by').innerText = data.artBy || '---';
            
            if(document.getElementById('view-ipt-status')) document.getElementById('view-ipt-status').innerText = data.iptChecked ? 'YES' : 'NO';
            if(document.getElementById('view-cpt-status')) document.getElementById('view-cpt-status').innerText = data.cptChecked ? 'YES' : 'NO';
            if(document.getElementById('view-tb-status')) document.getElementById('view-tb-status').innerText = data.tbStatus || 'No active TB';
            if(document.getElementById('view-ipt-start')) document.getElementById('view-ipt-start').innerText = data.iptStartDate || data.iptStart || '---';
            if(document.getElementById('view-ipt-end')) document.getElementById('view-ipt-end').innerText = data.iptEndDate || data.iptEnd || '---';
            if(document.getElementById('view-cpt-start')) document.getElementById('view-cpt-start').innerText = data.cptStartDate || data.cptStart || '---';
            if(document.getElementById('view-cpt-end')) document.getElementById('view-cpt-end').innerText = data.cptEndDate || data.cptEnd || '---';
            if(document.getElementById('view-tb-start')) document.getElementById('view-tb-start').innerText = data.tbTreatmentStart || data.tbStart || '---';
            if(document.getElementById('view-tb-end')) document.getElementById('view-tb-end').innerText = data.tbTreatmentCompleted || data.tbEnd || '---';

            if(document.getElementById('view-confirmatory-status')) document.getElementById('view-confirmatory-status').innerText = (data.confirmatoryStatus || 'Pending').toUpperCase();
            if(document.getElementById('view-confirmatory-details')) {
                document.getElementById('view-confirmatory-details').innerText = data.confirmatoryStatus === 'Done' 
                    ? `[${data.confirmatoryResult} - Code: ${data.confirmatoryCode} (${data.confirmatoryDate})]` : '';
            }
            
            const sortedCd4 = Array.isArray(data.cd4Logs) ? [...data.cd4Logs].sort((a,b) => new Date(b.date) - new Date(a.date)) : [];
            const sortedVl = Array.isArray(data.vlLogs) ? [...data.vlLogs].sort((a,b) => new Date(b.date) - new Date(a.date)) : [];
            
            if(document.getElementById('view-latest-cd4')) document.getElementById('view-latest-cd4').innerText = sortedCd4.length > 0 ? sortedCd4[0].count : '---';
            if(document.getElementById('view-latest-vl')) document.getElementById('view-latest-vl').innerText = sortedVl.length > 0 ? sortedVl[0].count : '---';

            const currentFormVlBadge = document.getElementById('form-vl-status-badge');
            if (currentFormVlBadge) {
                const latestVlCount = sortedVl.length > 0 ? sortedVl[0].count : '---';
                if (latestVlCount === '---') {
                    currentFormVlBadge.innerText = "STATUS: UNKNOWN";
                    currentFormVlBadge.className = "text-[9px] font-bold px-1.5 py-0.5 rounded uppercase bg-slate-100 text-slate-500 border border-slate-200";
                } else {
                    const latestVlText = String(latestVlCount).trim().toLowerCase();
                    const vlNumeric = Number.parseFloat(latestVlText.replace(/,/g, '').replace(/[<> =]/g, ''));
                    if (latestVlText.includes('undetectable') || latestVlText === 'ud' || latestVlText === 'nd' || latestVlText === 'tnd' || latestVlText === 'blq' || (!Number.isNaN(vlNumeric) && vlNumeric < 1000)) {
                        currentFormVlBadge.innerText = "STATUS: SUPPRESSED";
                        currentFormVlBadge.className = "text-[9px] font-bold px-1.5 py-0.5 rounded uppercase bg-emerald-50 text-emerald-700 border border-emerald-200";
                    } else {
                        currentFormVlBadge.innerText = "STATUS: NOT SUPPRESSED";
                        currentFormVlBadge.className = "text-[9px] font-bold px-1.5 py-0.5 rounded uppercase bg-amber-50 text-amber-700 border border-amber-200";
                    }
                }
            }

            document.getElementById('input-uic').value = isNewRecord ? '' : uic;
            document.getElementById('input-lastname').value = data.lastName || '';
            document.getElementById('input-firstname').value = data.firstName || '';
            document.getElementById('input-middlename').value = data.middleName || '';
            document.getElementById('input-suffix').value = data.suffix || '';
            document.getElementById('input-sex').value = data.sex || 'Male';
            
            windowInitKPMultiSelectPayload(data.kp);

            document.getElementById('input-bday').value = data.bday || '';
            document.getElementById('input-contact').value = data.contactNumber || '';
            document.getElementById('input-email').value = data.emailAddress || '';
            document.getElementById('input-address').value = data.address || '';
            document.getElementById('input-philhealth').value = data.philhealthNumber || '';
            
            document.getElementById('input-inception').value = data.inception || 'OPD';
            document.getElementById('input-outcome').value = (data.outcome === 'Active' || !data.outcome) ? 'Alive on ART' : data.outcome;
            syncOutcomeTicks(document.getElementById('input-outcome').value);
            updateOutcomeFieldLabels(document.getElementById('input-outcome').value);
            document.getElementById('input-inc-date').value = data.incDate || '';
            document.getElementById('input-inc-from').value = data.incFrom || '';
            document.getElementById('input-out-date').value = data.outDate || '';
            document.getElementById('input-out-to').value = data.outTo || '';
            document.getElementById('input-t0-date').value = data.t0Date || '';
            document.getElementById('input-t0-result').value = data.t0Result || 'Reactive';
            document.getElementById('input-mode-of-transmission').value = data.modeOfTransmission || '';
            document.getElementById('input-oi-history').checked = !!data.hasOi;
            document.getElementById('input-art-date').value = data.artDate || '';
            document.getElementById('input-art-regimen').value = data.artRegimen || '3TC/TDF/DTG';
            
            document.getElementById('input-art-by').value = data.artBy || '';
            document.getElementById('input-ipt').checked = !!data.iptChecked;
            document.getElementById('input-ipt-start').value = data.iptStartDate || data.iptStart || '';
            document.getElementById('input-ipt-end').value = data.iptEndDate || data.iptEnd || '';
            document.getElementById('input-cpt').checked = !!data.cptChecked;
            document.getElementById('input-cpt-start').value = data.cptStartDate || data.cptStart || '';
            document.getElementById('input-cpt-end').value = data.cptEndDate || data.cptEnd || '';
            document.getElementById('input-tb-status').value = data.tbStatus || 'No active TB';
            document.getElementById('input-tb-start').value = data.tbTreatmentStart || data.tbStart || '';
            document.getElementById('input-tb-end').value = data.tbTreatmentCompleted || data.tbEnd || '';

            const viewOhasisLink = document.getElementById('view-ohasis-url');
            if (viewOhasisLink) {
                const safeOhasisUrl = safeHttpUrl(data.ohasisUrl);
                if (safeOhasisUrl) {
                    viewOhasisLink.innerText = safeOhasisUrl;
                    viewOhasisLink.href = safeOhasisUrl;
                    viewOhasisLink.target = '_blank';
                    viewOhasisLink.rel = 'noopener noreferrer';
                    viewOhasisLink.classList.remove('text-slate-400', 'pointer-events-none');
                } else {
                    viewOhasisLink.innerText = "No OHASIS link mapped to node";
                    viewOhasisLink.href = "#";
                    viewOhasisLink.classList.add('text-slate-400', 'pointer-events-none');
                }
            }

            document.getElementById('input-ohasis-url').value = data.ohasisUrl || '';

            const displayBox = document.getElementById('canvas-barcode-display');
            const qrContainer = document.getElementById('view-barcode-zone');
            if (displayBox && qrContainer) {
                displayBox.innerHTML = '';
                if (!isNewRecord && data.ohasisUrl && data.ohasisUrl.trim() !== '' && data.ohasisUrl !== '---') {
                    new QRCode(displayBox, { text: data.ohasisUrl.trim(), width: 100, height: 100 });
                    qrContainer.classList.remove('hidden');
                } else {
                    qrContainer.classList.add('hidden');
                }
            }
            
            document.getElementById('input-confirmatory-status').value = data.confirmatoryStatus || 'Pending';
            toggleConfirmatoryFields();
            document.getElementById('input-confirmatory-result').value = data.confirmatoryResult || 'Positive';
            document.getElementById('input-confirmatory-date').value = data.confirmatoryDate || '';
            document.getElementById('input-confirmatory-code').value = data.confirmatoryCode || '';

            const cd4HistoryContainer = document.getElementById('cd4-history-log');
            if (cd4HistoryContainer) {
                cd4HistoryContainer.innerHTML = sortedCd4.length > 0 
                    ? sortedCd4.map(c => `<div class="flex justify-between p-1"><span>${c.date}</span><span class="font-bold text-teal-600">${c.count} cells/µL</span></div>`).join('')
                    : '<div class="p-1 text-slate-400 italic">No entries tracked</div>';
            }

            const vlHistoryContainer = document.getElementById('vl-history-log');
            if (vlHistoryContainer) {
                vlHistoryContainer.innerHTML = sortedVl.length > 0 
                    ? sortedVl.map(v => `<div class="flex justify-between p-1"><span>${v.date}</span><span class="font-bold text-rose-600">${v.count} copies/mL</span></div>`).join('')
                    : '<div class="p-1 text-slate-400 italic">No entries tracked</div>';
            }

            const sortedRefills = Array.isArray(data.refillLogs) ? [...data.refillLogs].sort((a,b) => new Date(b.date) - new Date(a.date)) : [];
            renderRefillHistoryList(sortedRefills);

            document.getElementById('cd4-entry-zone').innerHTML = '';
            document.getElementById('vl-entry-zone').innerHTML = '';
            
            const oiListContainer = document.getElementById('oi-list');
            if (oiListContainer) oiListContainer.innerHTML = '';
            if (data.oiLogs && Array.isArray(data.oiLogs)) {
                data.oiLogs.forEach(oi => addOIField(oi.type, oi.date));
            }

            runAutomatedUicBirthdayExtractor(uic);
            calculateTOT(data.t0Date, data.artDate);
            toggleConditionalFields();
            toggleProphylaxisFields('ipt');
            toggleProphylaxisFields('cpt');
            toggleTbFields();
            toggleOIContainer();
            
            document.getElementById('input-dispense-date').value = data.dispenseDate || '';
            document.getElementById('input-pills-dispensed').value = data.pillsDispensed || '';
            document.getElementById('input-dispensed-by').value = data.dispensedBy || '';
            calculateRefillDates();
        }

        function openAddRecordWorkspace() {
            openClientModal('', 'edit');
        }

        function bindFormActionHandlers() {
            const saveBtn = document.getElementById('btn-save');
            if (saveBtn) saveBtn.addEventListener('click', saveClientData);

            const addBtn = document.getElementById('btn-add-record');
            if (addBtn) addBtn.addEventListener('click', openAddRecordWorkspace);

            const editBtn = document.getElementById('btn-edit');
            if (editBtn) editBtn.onclick = function() { toggleEditMode(true); };

            document.getElementById('table-search').addEventListener('input', applyActiveRegistryFilters);
            document.getElementById('filter-vl-eligibility').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-vl').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-retention').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-date-start').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-date-end').addEventListener('change', applyActiveRegistryFilters);
            const clientCodeSortButton = document.getElementById('sort-client-code');
            if (clientCodeSortButton) {
                clientCodeSortButton.addEventListener('click', () => {
                    clientCodeSortDirection = clientCodeSortDirection === 'asc' ? 'desc' : 'asc';
                    applyActiveRegistryFilters();
                });
            }
        }

        function showDuplicateRecordWarning(duplicate, fallbackMessage) {
            if (!duplicate || !duplicate.existing_uic) {
                alert(fallbackMessage || 'Duplicate record detected.');
                return;
            }
            const existingUic = String(duplicate.existing_uic);
            const fieldName = duplicate.field || 'Identifier';
            const value = duplicate.value || existingUic;
            const overlay = document.createElement('div');
            overlay.className = 'fixed inset-0 z-[99999] flex items-center justify-center bg-black/60 p-4';
            const panel = document.createElement('div');
            panel.className = 'w-full max-w-md rounded-xl bg-white p-5 shadow-2xl';
            const heading = document.createElement('h3');
            heading.className = 'mb-2 text-lg font-bold text-rose-700';
            heading.textContent = `${fieldName} already exists`;
            const message = document.createElement('p');
            message.className = 'mb-3 text-sm text-slate-700';
            message.textContent = `${fieldName} already exists. Check the existing record:`;
            const link = document.createElement('button');
            link.type = 'button';
            link.className = 'mb-4 block font-semibold text-blue-700 underline';
            link.textContent = `[${value}] — open existing record`;
            link.addEventListener('click', () => {
                overlay.remove();
                closeClientModal();
                window.openClientModal(existingUic, 'edit');
            });
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white';
            close.textContent = 'Close';
            close.addEventListener('click', () => overlay.remove());
            panel.append(heading, message, link, close);
            overlay.appendChild(panel);
            document.body.appendChild(overlay);
        }

        async function saveClientData() {
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            if (clearance === 'Viewer') {
                alert("SECURITY ACCESS DENIED: Missing required modification permissions.");
                return;
            }

            let uic = document.getElementById('input-uic').value.trim().toUpperCase();

            if (!uic) {
                alert("VALIDATION ERROR: Unique Identifier Code (UIC) field is required.");
                return;
            }

            const overlay = document.getElementById('saving-overlay');
            if (overlay) overlay.classList.remove('hidden');

            const cd4LogsBase = Array.isArray(currentClient.cd4Logs) ? [...currentClient.cd4Logs] : [];
            document.querySelectorAll('#cd4-entry-zone > div').forEach(node => {
                const count = node.querySelector('input[type="number"]').value;
                const date = node.querySelector('input[type="date"]').value;
                if(count && date) cd4LogsBase.push({ count, date });
            });

            const vlLogsBase = Array.isArray(currentClient.vlLogs) ? [...currentClient.vlLogs] : [];
            document.querySelectorAll('#vl-entry-zone > div').forEach(node => {
                const count = node.querySelector('input[type="number"]').value;
                const date = node.querySelector('input[type="date"]').value;
                if(count && date) vlLogsBase.push({ count, date });
            });

            const oiLogsBase = [];
            document.querySelectorAll('#oi-list > div').forEach(node => {
                const inputs = node.querySelectorAll('input');
                const type = inputs[0].value.trim();
                const date = inputs[1].value;
                if (type && date) oiLogsBase.push({ type, date });
            });

            const refillLogsBase = Array.isArray(currentClient.refillLogs) ? [...currentClient.refillLogs] : [];
            const currentDispenseDate = document.getElementById('input-dispense-date').value;
            const currentPills = parseInt(document.getElementById('input-pills-dispensed').value) || 0;
            const currentDispenser = document.getElementById('input-dispensed-by').value.trim();
            
            if (currentDispenseDate && currentPills > 0) {
                const duplicateCheck = refillLogsBase.some(log => log.date === currentDispenseDate && log.pills === currentPills);
                if (!duplicateCheck) {
                    refillLogsBase.push({
                        date: currentDispenseDate,
                        pills: currentPills,
                        by: currentDispenser || 'Unspecified staff'
                    });
                }
            }

            const calculatedLatestVl = vlLogsBase.sort((a,b) => new Date(b.date) - new Date(a.date))[0]?.count ?? '---';
            const calculatedLatestVlText = String(calculatedLatestVl).trim();
            
            let resolvedVlStatus = 'Unknown';
            if (calculatedLatestVlText && calculatedLatestVlText !== '---') {
                const normalizedVlText = calculatedLatestVlText.toLowerCase();
                // Accept numeric values as well as qualitative/threshold-style results.
                const vlNumericMatch = calculatedLatestVlText.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
                const vlNumericValue = vlNumericMatch ? Number(vlNumericMatch[0]) : NaN;
                if (normalizedVlText.includes('undetectable') || /\b(?:ud|undetected|not detected|none detected|below quantification|blq)\b/.test(normalizedVlText)) {
                    resolvedVlStatus = 'Suppressed';
                } else if (!Number.isNaN(vlNumericValue)) {
                    // Match the VL detector: <1,000 is suppressed; 1,000 or above is not suppressed.
                    resolvedVlStatus = vlNumericValue < 1000 ? 'Suppressed' : 'Not Suppressed';
                }
            }

            const sortedCd4ForPayload = [...cd4LogsBase].sort((a,b) => new Date(b.date) - new Date(a.date));
            const sortedVlForPayload = [...vlLogsBase].sort((a,b) => new Date(b.date) - new Date(a.date));
            
            const computedCode = document.getElementById('input-patient-code').value.trim() || '---';

            const demographicPayload = {
                lastName: document.getElementById('input-lastname').value,
                firstName: document.getElementById('input-firstname').value,
                middleName: document.getElementById('input-middlename').value,
                suffix: document.getElementById('input-suffix').value,
                sex: document.getElementById('input-sex').value,
                kp: extractKPMultiselectJoinedString(),
                bday: document.getElementById('input-bday').value,
                contactNumber: document.getElementById('input-contact').value,
                emailAddress: document.getElementById('input-email').value,
                address: document.getElementById('input-address').value,
                philhealthNumber: document.getElementById('input-philhealth').value,

                inception: document.getElementById('input-inception').value,
                outcome: document.getElementById('input-outcome').value,
                incDate: document.getElementById('input-inc-date').value,
                incFrom: document.getElementById('input-inc-from').value,
                outDate: document.getElementById('input-out-date').value,
                outTo: document.getElementById('input-out-to').value,
                t0Date: document.getElementById('input-t0-date').value,
                t0Result: document.getElementById('input-t0-result').value,
                modeOfTransmission: document.getElementById('input-mode-of-transmission').value,
                hasOi: document.getElementById('input-oi-history').checked,
                artDate: document.getElementById('input-art-date').value,
                artTot: document.getElementById('input-art-tot').value,
                artRegimen: document.getElementById('input-art-regimen').value,
                artBy: document.getElementById('input-art-by').value,
                iptChecked: document.getElementById('input-ipt').checked,
                iptStartDate: document.getElementById('input-ipt-start').value,
                iptEndDate: document.getElementById('input-ipt-end').value,
                cptChecked: document.getElementById('input-cpt').checked,
                cptStartDate: document.getElementById('input-cpt-start').value,
                cptEndDate: document.getElementById('input-cpt-end').value,
                tbStatus: document.getElementById('input-tb-status').value,
                tbTreatmentStart: document.getElementById('input-tb-start').value,
                tbTreatmentCompleted: document.getElementById('input-tb-end').value,
                confirmatoryStatus: document.getElementById('input-confirmatory-status').value,
                confirmatoryResult: document.getElementById('input-confirmatory-result').value,
                confirmatoryDate: document.getElementById('input-confirmatory-date').value,
                confirmatoryCode: document.getElementById('input-confirmatory-code').value,
                dispenseDate: currentDispenseDate,
                pillsDispensed: currentPills,
                dispensedBy: currentDispenser,
                cd4Logs: cd4LogsBase,
                vlLogs: vlLogsBase,
                oiLogs: oiLogsBase,
                refillLogs: refillLogsBase,
                generated_serial_code: computedCode,
                ohasisUrl: document.getElementById('input-ohasis-url').value.trim()
            };

            const registryPayload = {
                artEnrollmentDate: demographicPayload.artDate || '---',
                vlStatus: resolvedVlStatus,
                vlValue: sortedVlForPayload.length > 0 ? sortedVlForPayload[0].count : '---',               
                latestCd4Count: sortedCd4ForPayload.length > 0 ? sortedCd4ForPayload[0].count : '---',       
                pillsRemaining: parseInt(document.getElementById('input-pills-remaining').value) || 0,
                retentionStatus: demographicPayload.outcome,
                nextRefillDate: document.getElementById('input-next-refill').value || '---',
                generated_serial_code: computedCode,
                meta_counters_state: window.activeGeneratedMetaState || {}
            };

            // Determine creation from the actual loaded record, not only the UI mode.
            // Existing records keep their original UIC in currentClient even while the
            // user switches between view/edit mode, so editing must never be flagged as
            // a new-record creation for the duplicate-UIC guard.
            const existingRecordUic = String(currentClient && currentClient.uic || '').trim().toUpperCase();
            const isEditingExistingRecord = Boolean(existingRecordUic);
            const shouldTreatAsNewRecord = Boolean(isNewRecordMode && !isEditingExistingRecord);

            try {
                const response = await secureArtFetch('/api/art/client', {
                    method: 'POST',
                    body: JSON.stringify({
                        uic,
                        demographics: demographicPayload,
                        registry: registryPayload,
                        meta_counters_state: window.activeGeneratedMetaState || {},
                        is_new_record: shouldTreatAsNewRecord
                    })
                });

                if (overlay) overlay.classList.add('hidden');
                let backupMessage = 'Google Sheets backup failed. The client record was saved in the database; use the backup retry after checking the facility webhook configuration.';
                try {
                    const backupResult = await secureArtFetch('/api/art/sheets-backup', {
                        method: 'POST',
                        body: JSON.stringify({ uic })
                    });
                    if (backupResult.success) backupMessage = 'Google Sheets backup completed.';
                } catch (backupError) {
                    console.error('[ART SHEETS BACKUP]', backupError);
                    backupMessage += `\nReason: ${backupError.message || 'Unknown backup error'}`;
                }
                alert(`SUCCESS: Secure clinical records written successfully for [${response.uic || uic}].\n\n${backupMessage}`);
                closeClientModal();
                await initRealtimeRegistryListener();
            } catch (err) {
                if (overlay) overlay.classList.add('hidden');
                if (err.duplicate) showDuplicateRecordWarning(err.duplicate, err.message);
                else alert(err.message || 'Unable to save ART client record.');
            }
        }

        // =========================================================
        // SECURE ART DELETE / ARCHIVE CONFIRMATION
        // Same typed-confirmation mechanism used by PrEP.
        // =========================================================

        let artDeleteTargetUic = '';
        let artDeleteInProgress = false;

        function closeArtDeleteModal() {
            const modal = document.getElementById('art-delete-modal');
            const input = document.getElementById('art-delete-confirmation');
            const confirmButton = document.getElementById('art-delete-confirm');

            if (artDeleteInProgress) return;

            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }

            if (input) {
                input.value = '';
                input.classList.remove(
                    'border-rose-400',
                    'ring-2',
                    'ring-rose-100'
                );
            }

            if (confirmButton) {
                confirmButton.disabled = true;
            }

            artDeleteTargetUic = '';
        }

        function openArtDeleteModal(uic) {
            const normalizedUic = String(uic || '')
                .trim()
                .toUpperCase();

            console.log('🔥 ART DELETE V1 CLICK');

            if (!normalizedUic) {
                alert('DELETE ERROR: Missing client UIC.');
                return;
            }

            const modal = document.getElementById('art-delete-modal');
            const uicElement = document.getElementById('art-delete-uic');
            const input = document.getElementById('art-delete-confirmation');
            const confirmButton = document.getElementById('art-delete-confirm');

            if (!modal || !uicElement || !input || !confirmButton) {
                console.error('[ART DELETE] Secure confirmation modal is missing.');
                alert('DELETE ERROR: Secure confirmation interface failed to initialize.');
                return;
            }

            artDeleteTargetUic = normalizedUic;
            uicElement.textContent = normalizedUic;
            input.value = '';
            input.classList.remove(
                'border-rose-400',
                'ring-2',
                'ring-rose-100'
            );
            confirmButton.disabled = true;

            modal.classList.remove('hidden');
            modal.classList.add('flex');

            lucide.createIcons();

            window.setTimeout(() => input.focus(), 50);
        }

        async function deleteClientRecord(uic) {
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';

            if (clearance === 'Viewer') {
                alert("SECURITY ACCESS DENIED: Missing required deletion permissions.");
                return;
            }

            if (artDeleteInProgress) return;

            openArtDeleteModal(uic);
        }

        async function executeArtDelete() {
            if (artDeleteInProgress) return;

            const normalizedUic = artDeleteTargetUic;
            const input = document.getElementById('art-delete-confirmation');
            const modal = document.getElementById('art-delete-modal');
            const confirmButton = document.getElementById('art-delete-confirm');
            const cancelButton = document.getElementById('art-delete-cancel');
            const closeButton = document.getElementById('art-delete-modal-close');

            if (!normalizedUic || !input || !confirmButton) {
                return;
            }

            if (input.value !== 'DELETE') {
                input.classList.add(
                    'border-rose-400',
                    'ring-2',
                    'ring-rose-100'
                );
                input.focus();
                return;
            }

            artDeleteInProgress = true;

            confirmButton.disabled = true;
            confirmButton.innerHTML = `
                <span class="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                Processing...
            `;

            if (cancelButton) cancelButton.disabled = true;
            if (closeButton) closeButton.disabled = true;

            try {
                console.log(
                    '[ART DELETE V1] Sending archive/delete request to encrypted archive endpoint.'
                );

                const response = await secureArtFetch(
                    '/api/art/client/archive',
                    {
                        method: 'POST',
                        body: JSON.stringify({ uic: normalizedUic })
                    }
                );

                console.log('[ART DELETE V1] Server response:', response);

                if (response.archived === true || response.deleted === true) {
                    if (modal) {
                        modal.classList.add('hidden');
                        modal.classList.remove('flex');
                    }

                    alert(
                        `SUCCESS\n\n` +
                        `ART client [${normalizedUic}] was archived ` +
                        `and processed from the active registry.`
                    );

                    closeClientModal();
                    await initRealtimeRegistryListener();

                } else if (
                    response.deleted === false &&
                    response.archived === false
                ) {
                    if (modal) {
                        modal.classList.add('hidden');
                        modal.classList.remove('flex');
                    }

                    alert(
                        `NOTICE\n\n` +
                        `No active ART record was found for [${normalizedUic}].`
                    );

                    await initRealtimeRegistryListener();

                } else {
                    throw new Error(
                        'Unexpected response from the ART deletion endpoint.'
                    );
                }

            } catch (err) {
                console.error('[ART DELETE V1 FAILED]', err);

                alert(
                    `DELETE FAILED\n\n` +
                    (err.message || 'Unable to archive and delete ART client record.')
                );

            } finally {
                artDeleteInProgress = false;

                if (cancelButton) cancelButton.disabled = false;
                if (closeButton) closeButton.disabled = false;

                confirmButton.disabled = true;
                confirmButton.innerHTML = `
                    <i data-lucide="archive-x" class="w-3.5 h-3.5"></i>
                    Archive &amp; Delete
                `;

                const currentInput = document.getElementById(
                    'art-delete-confirmation'
                );

                if (currentInput) {
                    currentInput.value = '';
                    currentInput.classList.remove(
                        'border-rose-400',
                        'ring-2',
                        'ring-rose-100'
                    );
                }

                lucide.createIcons();
            }
        }

        window.closeArtDeleteModal = closeArtDeleteModal;
        window.openArtDeleteModal = openArtDeleteModal;
        window.executeArtDelete = executeArtDelete;


        // Enable the ART delete button only when DELETE is typed exactly.
        document.addEventListener('DOMContentLoaded', () => {
            const input = document.getElementById('art-delete-confirmation');
            const confirmButton = document.getElementById('art-delete-confirm');

            if (!input || !confirmButton) return;

            input.addEventListener('input', () => {
                const valid = input.value === 'DELETE';
                confirmButton.disabled = !valid;

                input.classList.remove(
                    'border-rose-400',
                    'ring-2',
                    'ring-rose-100'
                );
            });

            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();

                    if (input.value === 'DELETE') {
                        window.executeArtDelete();
                    }
                }

                if (event.key === 'Escape') {
                    event.preventDefault();

                    if (!artDeleteInProgress) {
                        window.closeArtDeleteModal();
                    }
                }
            });
        });

        function calculateRefillDates() {
            const dispenseDateVal = document.getElementById('input-dispense-date').value;
            const incomingPills = parseInt(document.getElementById('input-pills-dispensed').value) || 0;
            const currentDispenser = document.getElementById('input-dispensed-by').value.trim();
            
            const runoutField = document.getElementById('input-runout-date');
            const nextRefillField = document.getElementById('input-next-refill');
            const remainingField = document.getElementById('input-pills-remaining');

            const viewDispense = document.getElementById('view-dispense-date');
            const viewRemaining = document.getElementById('view-pills-remaining');
            const viewRunout = document.getElementById('view-runout-date');
            const viewNextRefill = document.getElementById('view-next-refill');

            let fullTimeline = Array.isArray(currentClient.refillLogs) ? [...currentClient.refillLogs] : [];

            if (dispenseDateVal && incomingPills > 0) {
                const isDuplicate = fullTimeline.some(log => log.date === dispenseDateVal && log.pills === incomingPills);
                if (!isDuplicate) {
                    fullTimeline.push({
                        date: dispenseDateVal,
                        pills: incomingPills,
                        by: currentDispenser || 'Unspecified staff'
                    });
                }
            }

            if (fullTimeline.length === 0) {
                if(remainingField) remainingField.value = "0";
                if (viewRemaining) viewRemaining.innerText = "0";
                if(runoutField) runoutField.value = "---"; 
                if(nextRefillField) nextRefillField.value = "---";
                updateRetentionStatusBox(0); return;
            }

            fullTimeline.sort((a, b) => new Date(a.date) - new Date(b.date));

            let rollingBalance = 0;
            let timelinePointerDate = null;

            fullTimeline.forEach((log) => {
                const entryDate = new Date(log.date);
                entryDate.setHours(0,0,0,0);

                if (timelinePointerDate === null) {
                    rollingBalance = log.pills;
                    timelinePointerDate = entryDate;
                } else {
                    const msPassedBetween = entryDate.getTime() - timelinePointerDate.getTime();
                    const daysPassedBetween = Math.max(0, Math.floor(msPassedBetween / (1000 * 60 * 60 * 24)));
                    rollingBalance = Math.max(0, rollingBalance - daysPassedBetween) + log.pills;
                    timelinePointerDate = entryDate;
                }
            });

            const today = new Date();
            today.setHours(0,0,0,0);
            
            if (timelinePointerDate) {
                const msSinceLastRefill = today.getTime() - timelinePointerDate.getTime();
                const daysSinceLastRefill = Math.max(0, Math.floor(msSinceLastRefill / (1000 * 60 * 60 * 24)));
                rollingBalance = Math.max(-999, rollingBalance - daysSinceLastRefill);
            }

            if(remainingField) remainingField.value = rollingBalance;

            const runoutDate = new Date(today);
            runoutDate.setDate(runoutDate.getDate() + rollingBalance);
            
            const runoutStr = runoutDate.toISOString().split('T')[0];
            if(runoutField) runoutField.value = runoutStr;

            const nextRefillDate = new Date(runoutDate);
            nextRefillDate.setDate(nextRefillDate.getDate() - 7);
            const nextRefillStr = nextRefillDate.toISOString().split('T')[0];
            if(nextRefillField) nextRefillField.value = nextRefillStr;

            if (viewDispense) viewDispense.innerText = dispenseDateVal || (fullTimeline[fullTimeline.length - 1]?.date || '---');
            if (viewRemaining) viewRemaining.innerText = rollingBalance;
            if (viewRunout) viewRunout.innerText = runoutStr;
            if (viewNextRefill) viewNextRefill.innerText = nextRefillStr;

            updateRetentionStatusBox(rollingBalance);
        }

        function updateRetentionStatusBox(remainingPills) {
            const badge = document.getElementById('refill-status-badge');
            const box = document.getElementById('refill-status-box');
            const txt = document.getElementById('refill-status-text');
            if (!badge || !box || !txt) return;
            box.classList.remove('hidden');

            const outcomeDropdown = document.getElementById('input-outcome');
            const isExceptionalOutcome = outcomeDropdown && ['Deceased', 'Trans-out'].includes(outcomeDropdown.value);
            if (outcomeDropdown && document.getElementById('input-mark-deceased')?.checked) outcomeDropdown.value = 'Deceased';
            else if (outcomeDropdown && document.getElementById('input-mark-transout')?.checked) outcomeDropdown.value = 'Trans-out';

            if (remainingPills >= 1) {
                badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-emerald-50 text-emerald-700 border border-emerald-200";
                badge.innerText = "STATUS: ACTIVE";
                box.className = "p-3 rounded-md text-xs font-medium border bg-emerald-50/40 border-emerald-200 text-emerald-800";
                txt.innerText = `🟢 ACTIVE: Client currently maintains a valid remaining medication cache (${remainingPills} pills left).`;

                // Keep the ART Outcome dropdown synchronized with the refill status.
                // Only reverse an automatically assigned LTFU; preserve Deceased/Trans-out.
                if (outcomeDropdown && outcomeDropdown.value === 'LTFU') {
                    outcomeDropdown.value = 'Alive on ART';
                    if (window.toggleConditionalFields) window.toggleConditionalFields();
                }
            } else {
                const daysOverdue = Math.abs(remainingPills);

                if (daysOverdue > 30) {
                    badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-rose-50 text-rose-700 border border-rose-200";
                    badge.innerText = "STATUS: LTFU";
                    box.className = "p-3 rounded-md text-xs font-medium border bg-rose-50/40 border-rose-200 text-rose-800";
                    txt.innerText = `🚨 LOST TO FOLLOW UP (LTFU): Critical alert node. Client medication depletion exceeds the 30-day post run-out window threshold (${daysOverdue} days unmedicated).`;

                    if (outcomeDropdown && !isExceptionalOutcome) {
                        outcomeDropdown.value = 'LTFU';
                        if (window.toggleConditionalFields) window.toggleConditionalFields();
                    }
                } else {
                    badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-amber-50 text-amber-700 border border-amber-200";
                    badge.innerText = "STATUS: DUE";
                    box.className = "p-3 rounded-md text-xs font-medium border bg-amber-50/40 border-amber-200 text-amber-800";
                    txt.innerText = `⚠️ DUE FOR REFILL: Medication levels are fully depleted, but client remains bounded within the 30-day grace period threshold (${daysOverdue} days overdue).`;

                    // A client within the 30-day grace period is not yet LTFU.
                    if (outcomeDropdown && outcomeDropdown.value === 'LTFU') {
                        outcomeDropdown.value = 'Alive on ART';
                        if (window.toggleConditionalFields) window.toggleConditionalFields();
                    }
                }
            }
        }

        function renderRefillHistoryList(historyArray) {
            const listElement = document.getElementById('refill-history-list');
            if (!listElement) return;
            listElement.innerHTML = '';
            if (!historyArray || historyArray.length === 0) {
                listElement.innerHTML = `<div class="p-3 text-slate-400 italic text-center">No structural logs found inside this node.</div>`; 
                return;
            }
            historyArray.forEach(item => {
                const row = document.createElement('div'); 
                row.className = "flex justify-between items-center p-2.5 hover:bg-slate-50 transition border-b border-slate-100 last:border-0";
                row.innerHTML = `
                    <span class="font-mono font-semibold text-slate-700">${item.date}</span>
                    <span class="bg-teal-50 text-teal-700 font-bold px-2 py-0.5 rounded border border-teal-100">+ ${item.pills} Pills</span>
                    <span class="text-slate-500 text-[10px]"><i class="inline w-3 h-3 text-slate-400"></i> ${item.by}</span>
                `;
                listElement.appendChild(row);
            });
            lucide.createIcons();
        }

        window.addCD4Field = addCD4Field;
        window.addVLField = addVLField;
        window.handleBdayInput = handleBdayInput;
        window.toggleEditMode = toggleEditMode;
        window.toggleConfirmatoryFields = toggleConfirmatoryFields;
        window.toggleConditionalFields = toggleConditionalFields;
        window.handleOutcomeTick = handleOutcomeTick;
        window.toggleProphylaxisFields = toggleProphylaxisFields;
        window.toggleTbFields = toggleTbFields;
        window.toggleOIContainer = toggleOIContainer;
        window.addOIField = addOIField;
        window.calculateRefillDates = calculateRefillDates;
        window.initializeLocalRegistryControllers = initializeLocalRegistryControllers;
        window.openClientModal = openClientModal;
        window.closeClientModal = closeClientModal;
        window.runAutomatedUicBirthdayExtractor = runAutomatedUicBirthdayExtractor;
        window.deleteClientRecord = deleteClientRecord;
    