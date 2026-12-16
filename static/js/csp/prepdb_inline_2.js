// Extracted from templates/prepdb.html; execution order preserved.

        let currentClient = {};
        let isNewRecordMode = false;
        
        let rawCachedRegistrySnapshot = [];
        let rawCachedDemographicsSnapshot = [];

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
            } catch {
                return '';
            }
        }

        function addSTIField(name = '', date = '') {
            const list = document.getElementById('sti-list');
            if (!list) return;
            const rowId = 'sti-' + Date.now() + Math.random().toString(36).substr(2, 5);
            const div = document.createElement('div');
            div.id = rowId;
            div.className = "flex gap-2 items-end bg-white p-2 rounded border border-slate-200";
            
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            const isViewer = clearance === 'Viewer';

            div.innerHTML = `
                <div class="flex-1">
                    <label class="text-[9px] uppercase font-bold text-slate-400">Name of STI</label>
                    <input type="text" value="${escapeHtml(name)}" ${isViewer ? 'disabled' : ''} placeholder="e.g. Syphilis, Gonorrhea" class="w-full border border-slate-200 rounded p-1 text-[11px] focus:outline-none focus:border-teal-500">
                </div>
                <div class="w-32">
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

        function calculateCcr() {
            const bdayVal = document.getElementById('input-bday')?.value;
            const weightVal = parseFloat(document.getElementById('input-weight')?.value);
            const scrVal = parseFloat(document.getElementById('input-serum-creatinine')?.value);
            const sexVal = document.getElementById('input-sex')?.value;
            const ccrOutput = document.getElementById('input-creatinine-clearance');

            if (!ccrOutput) return;

            let age = calculateAge(bdayVal);

            if (age !== null && age >= 0 && !isNaN(weightVal) && weightVal > 0 && !isNaN(scrVal) && scrVal > 0) {
                let ccr = ((140 - age) * weightVal) / (scrVal * 72);
                if (sexVal === 'Female') {
                    ccr *= 0.85;
                }
                ccrOutput.value = ccr.toFixed(2);
            } else {
                ccrOutput.value = '';
            }
        }

        function handleDosageChange(dosageVal) {
            const editRefillCard = document.getElementById('edit-refill-card');
            const viewRefillCard = document.getElementById('view-refill-card');
            const prepStatusInput = document.getElementById('input-prep-status');

            if (dosageVal === 'Daily Dose') {
                if (editRefillCard) editRefillCard.classList.remove('hidden');
                if (viewRefillCard) viewRefillCard.classList.remove('hidden');
                calculateRefillDates();
            } else {
                if (editRefillCard) editRefillCard.classList.add('hidden');
                if (viewRefillCard) viewRefillCard.classList.add('hidden');
                if (prepStatusInput) prepStatusInput.value = 'Indeterminate';
            }
        }

        function calculateRefillDates() {
            const dosageVal = document.getElementById('input-prep-dosage')?.value;
            const prepStatusInput = document.getElementById('input-prep-status');

            if (dosageVal === 'Event Driven') {
                if (prepStatusInput) prepStatusInput.value = 'Indeterminate';
                return;
            }

            const dispenseDateVal = document.getElementById('input-dispense-date')?.value;
            const incomingPills = parseInt(document.getElementById('input-pills-dispensed')?.value) || 0;
            const currentDispenser = document.getElementById('input-dispensed-by')?.value.trim();
            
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
                if (remainingField) remainingField.value = "0";
                if (viewRemaining) viewRemaining.innerText = "0";
                if (runoutField) runoutField.value = "---"; 
                if (nextRefillField) nextRefillField.value = "---";
                updateRetentionStatusBox(0);
                return;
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

            if (remainingField) remainingField.value = rollingBalance;

            const runoutDate = new Date(today);
            runoutDate.setDate(runoutDate.getDate() + rollingBalance);
            
            const runoutStr = runoutDate.toISOString().split('T')[0];
            if (runoutField) runoutField.value = runoutStr;

            const nextRefillDate = new Date(runoutDate);
            nextRefillDate.setDate(nextRefillDate.getDate() - 7);
            const nextRefillStr = nextRefillDate.toISOString().split('T')[0];
            if (nextRefillField) nextRefillField.value = nextRefillStr;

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
            const prepStatusInput = document.getElementById('input-prep-status');
            const viewPrepStatus = document.getElementById('view-prep-status');

            if (!badge || !box || !txt) return;
            box.classList.remove('hidden');

            let computedStatus = 'Indeterminate';

            if (remainingPills >= 1) {
                computedStatus = 'Active';
                badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-emerald-50 text-emerald-700 border border-emerald-200";
                badge.innerText = "STATUS: ACTIVE";
                box.className = "p-3 rounded-md text-xs font-medium border bg-emerald-50/40 border-emerald-200 text-emerald-800";
                txt.innerText = `🟢 ACTIVE: Client currently maintains a valid remaining medication cache (${remainingPills} pills left).`;
            } else {
                const daysOverdue = Math.abs(remainingPills);

                if (daysOverdue > 30) {
                    computedStatus = 'LTFU';
                    badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-rose-50 text-rose-700 border border-rose-200";
                    badge.innerText = "STATUS: LTFU";
                    box.className = "p-3 rounded-md text-xs font-medium border bg-rose-50/40 border-rose-200 text-rose-800";
                    txt.innerText = `🚨 LOST TO FOLLOW UP (LTFU): Critical alert. Client medication depletion exceeds the 30-day post run-out window threshold (${daysOverdue} days unmedicated).`;
                } else {
                    computedStatus = 'Due';
                    badge.className = "text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-amber-50 text-amber-700 border border-amber-200";
                    badge.innerText = "STATUS: DUE";
                    box.className = "p-3 rounded-md text-xs font-medium border bg-amber-50/40 border-amber-200 text-amber-800";
                    txt.innerText = `⚠️ DUE FOR REFILL: Medication levels are fully depleted, but client remains bounded within the 30-day grace period threshold (${daysOverdue} days overdue).`;
                }
            }

            if (prepStatusInput) prepStatusInput.value = computedStatus;
            if (viewPrepStatus) viewPrepStatus.innerText = computedStatus;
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
                    <span class="font-mono font-semibold text-slate-700">${escapeHtml(item.date)}</span>
                    <span class="bg-teal-50 text-teal-700 font-bold px-2 py-0.5 rounded border border-teal-100">+ ${escapeHtml(item.pills)} Pills</span>
                    <span class="text-slate-500 text-[10px]"><i class="inline w-3 h-3 text-slate-400"></i> ${escapeHtml(item.by)}</span>
                `;
                listElement.appendChild(row);
            });
            lucide.createIcons();
        }

        function toggleRegimenOtherField(val) {
            const otherDiv = document.getElementById('cond-regimen-other');
            if (otherDiv) {
                otherDiv.classList.toggle('hidden', val !== 'Others');
            }
        }

        function toggleGahtFields() {
            const isChecked = document.getElementById('input-gaht-toggle').checked;
            const gahtDiv = document.getElementById('cond-gaht');
            if (gahtDiv) {
                gahtDiv.classList.toggle('hidden', !isChecked);
            }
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

        window.initializeLocalRegistryControllers = function() {
            lucide.createIcons();
            
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            if (clearance === 'Viewer') {
                const addRecordBtn = document.getElementById('btn-add-record');
                if (addRecordBtn) addRecordBtn.style.display = 'none';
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
            calculateCcr();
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

        async function initRealtimeRegistryListener() {
            if (!prepInitialized) return;

            try {
                const data = await securePrepFetch('/api/prep/registry');

                rawCachedRegistrySnapshot = (data.records || []).map(record => ({
                    ...(record.registry || {}),
                    id: record.uic || record.id || ''
                }));

                rawCachedDemographicsSnapshot = (data.records || []).map(record => ({
                    ...(record.demographics || {}),
                    id: record.uic || record.id || ''
                }));

                applyActiveRegistryFilters();
            } catch (error) {
                const tbody = document.getElementById('master-table-body');
                if (tbody) {
                    tbody.innerHTML = `<tr><td colspan="8" class="p-4 text-center text-rose-600 font-semibold">Unable to load secure PrEP registry.</td></tr>`;
                }
            }
        }

        function applyActiveRegistryFilters() {
            const tbody = document.getElementById('master-table-body');
            const clearance = sessionStorage.getItem('user_clearance') || 'Viewer';
            
            const searchVal = document.getElementById('table-search').value.trim().toUpperCase();
            const filterDosage = document.getElementById('filter-dosage').value;
            const filterStatus = document.getElementById('filter-status').value;
            const filterStart = document.getElementById('filter-date-start').value;
            const filterDateEnd = document.getElementById('filter-date-end').value;

            tbody.innerHTML = '';
            
            const filteredRecords = rawCachedRegistrySnapshot.filter(data => {
                const uic = data.id || '';
                const demoData = rawCachedDemographicsSnapshot.find(d => d.id === uic) || {};

                if (searchVal) {
                    const clientCode = (data.generated_serial_code || '').toUpperCase();
                    const firstName = (demoData.firstName || '').toUpperCase();
                    const lastName = (demoData.lastName || '').toUpperCase();
                    const middleName = (demoData.middleName || '').toUpperCase();
                    const fullName = `${firstName} ${middleName} ${lastName}`.trim();

                    const matchesUic = uic.includes(searchVal);
                    const matchesClientCode = clientCode.includes(searchVal);
                    const matchesName = fullName.includes(searchVal);

                    if (!matchesUic && !matchesClientCode && !matchesName) {
                        return false;
                    }
                }

                if (filterDosage && data.prepDosage !== filterDosage) return false;
                if (filterStatus && data.prepStatus !== filterStatus) return false;
                
                if (data.prepEnrollmentDate && data.prepEnrollmentDate !== '---') {
                    if (filterStart && data.prepEnrollmentDate < filterStart) return false;
                    if (filterDateEnd && data.prepEnrollmentDate > filterDateEnd) return false;
                } else if (filterStart || filterDateEnd) {
                    return false;
                }
                return true;
            });

            document.getElementById('record-count').innerText = filteredRecords.length;

            if (filteredRecords.length === 0) {
                tbody.innerHTML = `<tr><td colspan="8" class="p-4 text-center text-slate-400 italic">No operational PrEP records matching active filters.</td></tr>`;
                return;
            }

            filteredRecords.forEach((registryData) => {
                const uic = registryData.id;
                const demoData = rawCachedDemographicsSnapshot.find(d => d.id === uic) || {};

                const tr = document.createElement('tr');
                tr.className = "hover:bg-slate-50/80 transition-colors group";

                let ohasisHtmlValueToken = '<span class="text-slate-300 italic">---</span>';
                const resolvedUrlString = safeHttpUrl(demoData.ohasisUrl || registryData.ohasisUrl || '');

                if (resolvedUrlString) {
                    ohasisHtmlValueToken = `<a href="${escapeHtml(resolvedUrlString)}" target="_blank" rel="noopener noreferrer" class="text-indigo-600 font-extrabold hover:underline flex items-center gap-1"><i data-lucide="link" class="w-3 h-3"></i> OHASIS</a>`;
                }

                const resolvedLastName = demoData.lastName || '';
                const resolvedFirstName = demoData.firstName || '';
                const fullNameDisplayToken = (resolvedLastName || resolvedFirstName)
                    ? `${resolvedFirstName} ${resolvedLastName}`.trim()
                    : '---';

                tr.innerHTML = `
                    <td class="py-2.5 px-4 font-mono">${ohasisHtmlValueToken}</td>
                    <td class="py-2.5 px-4 font-mono text-slate-600">${escapeHtml(registryData.prepEnrollmentDate || '---')}</td>
                    <td class="py-2.5 px-4 font-mono font-bold text-slate-700">${escapeHtml(registryData.generated_serial_code || '---')}</td>
                    <td class="py-2.5 px-4 font-mono font-bold text-teal-600">${escapeHtml(uic)}</td>
                    <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHtml(fullNameDisplayToken)}</td>
                    <td class="py-2.5 px-4 font-medium text-slate-700">${escapeHtml(registryData.prepDosage || '---')}</td>
                    <td class="py-2.5 px-4 font-mono font-bold text-indigo-600">${escapeHtml(registryData.prepRegimen || '---')}</td>
                    <td class="py-2.5 px-4 text-center space-x-1">
                        <button type="button" data-uic="${escapeHtml(uic)}" data-action="view" class="prep-record-view text-xs bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 px-2 py-1 rounded transition">View</button>
                        <button type="button" data-uic="${escapeHtml(uic)}" data-action="edit" class="prep-record-edit text-xs bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 px-2 py-1 rounded transition ${clearance === 'Viewer' ? 'hidden' : ''}">Edit</button>
                        <button type="button" data-uic="${escapeHtml(uic)}" data-action="delete" class="prep-record-delete text-xs bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 px-2 py-1 rounded transition">Delete</button>
                    </td>
                `;
                tbody.appendChild(tr);
            });
            lucide.createIcons();
        }

        async function fetchClientDocument(uic, mode) {
            try {
                const data = await securePrepFetch('/api/prep/client/lookup', {
                    method: 'POST',
                    body: JSON.stringify({ uic })
                });
                const merged = {
                    ...(data.demographics || {}),
                    ...(data.registry || {}),
                    uic: data.uic || uic
                };

                showDetails(uic, merged, false);

                if (mode === 'edit') {
                    toggleEditMode(true);
                } else {
                    toggleEditMode(false);
                }
            } catch (error) {
                alert(error.message || 'Unable to load the PrEP client record.');
            }
        }

        function renderPrepClinicalHistory(containerId, entries, kind, fallbackEntry = null) {
            const container = document.getElementById(containerId);
            if (!container) return;
            container.replaceChildren();

            let history = Array.isArray(entries) ? entries.filter(item => item && typeof item === 'object') : [];
            if (!history.length && fallbackEntry && Object.values(fallbackEntry).some(value => value !== null && value !== undefined && String(value).trim() !== '')) {
                history = [{ ...fallbackEntry, legacy: true }];
            }

            if (!history.length) {
                const empty = document.createElement('p');
                empty.className = 'text-slate-400 italic';
                empty.textContent = kind === 't0' ? 'No HIV T0 history recorded' : 'No creatinine history recorded';
                container.appendChild(empty);
                return;
            }

            history.slice(-50).reverse().forEach(item => {
                const row = document.createElement('div');
                row.className = 'rounded-md border border-slate-100 bg-slate-50 px-2.5 py-2';

                const date = document.createElement('div');
                date.className = 'font-mono font-bold text-slate-700';
                date.textContent = String(item.date || item.testDate || 'Date not recorded');
                row.appendChild(date);

                const details = document.createElement('div');
                details.className = 'mt-1 text-slate-600';
                if (kind === 't0') {
                    details.textContent = `Result: ${String(item.t0Result || item.result || 'Not recorded')}`;
                } else {
                    const serum = item.serumCreatinine !== undefined && item.serumCreatinine !== '' ? `${item.serumCreatinine} mg/dL` : 'Not recorded';
                    const clearance = item.creatinineClearance !== undefined && item.creatinineClearance !== '' ? `${item.creatinineClearance} mL/min` : 'Not recorded';
                    details.textContent = `Serum creatinine: ${serum} | Ccr: ${clearance}`;
                }
                row.appendChild(details);

                if (item.legacy === true) {
                    const legacy = document.createElement('div');
                    legacy.className = 'mt-1 text-[9px] uppercase tracking-wide text-slate-400';
                    legacy.textContent = 'Historical value';
                    row.appendChild(legacy);
                }
                container.appendChild(row);
            });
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
                    badgeEl.innerText = "PrEP Client Profile";
                    badgeEl.className = "text-[10px] bg-slate-100 text-slate-500 font-bold px-1.5 py-0.5 rounded border border-slate-200 uppercase";
                }
                document.getElementById('view-header-uic').innerText = uic;
                document.getElementById('input-patient-code').value = data.generated_serial_code || '';

                if (viewSerialEl) {
                    viewSerialEl.innerText = data.generated_serial_code || '---';
                }
            }

            // I. Demographics View Binding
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

            // II. PrEP Information View Binding
            if(document.getElementById('view-prep-date')) document.getElementById('view-prep-date').innerText = data.prepDate || '---';
            if(document.getElementById('view-prep-status')) document.getElementById('view-prep-status').innerText = data.prepStatus || '---';
            if(document.getElementById('view-prep-dosage')) document.getElementById('view-prep-dosage').innerText = data.prepDosage || '---';
            const finalRegimenText = data.prepRegimen === 'Others' ? (data.prepRegimenOther || 'Others') : (data.prepRegimen || '---');
            if(document.getElementById('view-prep-regimen')) document.getElementById('view-prep-regimen').innerText = finalRegimenText;

            // III. Laboratory View Binding
            if(document.getElementById('view-t0-date')) document.getElementById('view-t0-date').innerText = data.t0Date || '---';
            if(document.getElementById('view-t0-result')) document.getElementById('view-t0-result').innerText = data.t0Result || '---';
            if(document.getElementById('view-serum-creatinine')) document.getElementById('view-serum-creatinine').innerText = data.serumCreatinine ? `${data.serumCreatinine} mg/dL` : '---';
            if(document.getElementById('view-creatinine-clearance')) document.getElementById('view-creatinine-clearance').innerText = data.creatinineClearance ? `${data.creatinineClearance} mL/min` : '---';
            renderPrepClinicalHistory('view-t0-history', data.t0Logs, 't0', { date: data.t0Date, t0Result: data.t0Result });
            renderPrepClinicalHistory('view-creatinine-history', data.creatinineLogs, 'creatinine', {
                date: data.lastUpdatedAt ? String(data.lastUpdatedAt).slice(0, 10) : '',
                serumCreatinine: data.serumCreatinine,
                creatinineClearance: data.creatinineClearance
            });

            // IV. Clinical Assessment View Binding
            if(document.getElementById('view-weight')) document.getElementById('view-weight').innerText = data.weight ? `${data.weight} kg` : '---';
            
            const stiViewContainer = document.getElementById('view-sti-list');
            if (stiViewContainer) {
                stiViewContainer.innerHTML = '';
                if (data.stiLogs && Array.isArray(data.stiLogs) && data.stiLogs.length > 0) {
                    data.stiLogs.forEach(s => {
                        const row = document.createElement('div');
                        row.className = "py-1 flex justify-between items-center text-xs";
                        row.innerHTML = `<span class="font-bold text-slate-700">${s.name || '---'}</span><span class="font-mono text-slate-500">${s.date || '---'}</span>`;
                        stiViewContainer.appendChild(row);
                    });
                } else {
                    stiViewContainer.innerHTML = `<p class="text-slate-500 italic py-1">None logged</p>`;
                }
            }

            const gahtViewText = data.gahtToggle ? `Yes - ${data.gahtSpecify || 'Unspecified'}` : 'No';
            if(document.getElementById('view-gaht')) document.getElementById('view-gaht').innerText = gahtViewText;

            // Edit Inputs Assignment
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

            document.getElementById('input-prep-date').value = data.prepDate || '';
            document.getElementById('input-prep-dosage').value = data.prepDosage || 'Daily Dose';
            document.getElementById('input-prep-status').value = data.prepStatus || 'Indeterminate';
            document.getElementById('input-prep-regimen').value = data.prepRegimen || 'FTC/TDF';
            document.getElementById('input-prep-regimen-other').value = data.prepRegimenOther || '';
            toggleRegimenOtherField(data.prepRegimen || 'FTC/TDF');

            document.getElementById('input-t0-date').value = data.t0Date || '';
            document.getElementById('input-t0-result').value = data.t0Result || 'Nonreactive';
            document.getElementById('input-serum-creatinine').value = data.serumCreatinine || '';
            document.getElementById('input-creatinine-clearance').value = data.creatinineClearance || '';

            document.getElementById('input-weight').value = data.weight || '';
            
            const stiListContainer = document.getElementById('sti-list');
            if (stiListContainer) stiListContainer.innerHTML = '';
            if (data.stiLogs && Array.isArray(data.stiLogs) && data.stiLogs.length > 0) {
                data.stiLogs.forEach(sti => addSTIField(sti.name, sti.date));
            } else {
                addSTIField();
            }

            document.getElementById('input-gaht-toggle').checked = !!data.gahtToggle;
            document.getElementById('input-gaht-specify').value = data.gahtSpecify || '';
            toggleGahtFields();

            const viewOhasisLink = document.getElementById('view-ohasis-url');
            if (viewOhasisLink) {
                if (data.ohasisUrl && data.ohasisUrl !== '---') {
                    viewOhasisLink.innerText = data.ohasisUrl;
                    viewOhasisLink.href = data.ohasisUrl;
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

            const sortedRefills = Array.isArray(data.refillLogs) ? [...data.refillLogs].sort((a,b) => new Date(b.date) - new Date(a.date)) : [];
            renderRefillHistoryList(sortedRefills);

            document.getElementById('input-dispense-date').value = data.dispenseDate || '';
            document.getElementById('input-pills-dispensed').value = data.pillsDispensed || '';
            document.getElementById('input-dispensed-by').value = data.dispensedBy || '';

            runAutomatedUicBirthdayExtractor(uic);
            calculateCcr();
            handleDosageChange(data.prepDosage || 'Daily Dose');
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
            document.getElementById('filter-dosage').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-status').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-date-start').addEventListener('change', applyActiveRegistryFilters);
            document.getElementById('filter-date-end').addEventListener('change', applyActiveRegistryFilters);

            const tableBody = document.getElementById('master-table-body');
            if (tableBody) {
                tableBody.addEventListener('click', (event) => {
                    const button = event.target.closest('button[data-uic][data-action]');
                    if (!button) return;
                    const uic = button.dataset.uic || '';
                    const action = button.dataset.action;
                    if (action === 'view') window.openClientModal(uic, 'view');
                    if (action === 'edit') window.openClientModal(uic, 'edit');
                    if (action === 'delete') window.deleteClientRecord(uic, button);

                });
            }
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

            const computedCode = document.getElementById('input-patient-code').value.trim() || '---';

            const stiLogsBase = [];
            document.querySelectorAll('#sti-list > div').forEach(node => {
                const inputs = node.querySelectorAll('input');
                if (inputs.length >= 2) {
                    const name = inputs[0].value.trim();
                    const date = inputs[1].value;
                    if (name || date) {
                        stiLogsBase.push({ name, date });
                    }
                }
            });

            const existingRefillLogs = Array.isArray(currentClient.refillLogs)
                ? [...currentClient.refillLogs]
                : [];

            const currentDispenseDate = document.getElementById('input-dispense-date').value;
            const currentPills = parseInt(document.getElementById('input-pills-dispensed').value) || 0;
            const currentDispenser = document.getElementById('input-dispensed-by').value.trim();

            const refillLogsBase = existingRefillLogs;
            if (currentDispenseDate && currentPills > 0) {
                const duplicateCheck = refillLogsBase.some(
                    log => log.date === currentDispenseDate && Number(log.pills) === currentPills
                );
                if (!duplicateCheck) {
                    refillLogsBase.push({
                        date: currentDispenseDate,
                        pills: currentPills,
                        by: currentDispenser || 'Unspecified staff'
                    });
                }
            }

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
                prepDate: document.getElementById('input-prep-date').value,
                prepStatus: document.getElementById('input-prep-status').value,
                prepDosage: document.getElementById('input-prep-dosage').value,
                prepRegimen: document.getElementById('input-prep-regimen').value,
                prepRegimenOther: document.getElementById('input-prep-regimen-other').value,
                t0Date: document.getElementById('input-t0-date').value,
                t0Result: document.getElementById('input-t0-result').value,
                serumCreatinine: document.getElementById('input-serum-creatinine').value,
                creatinineClearance: document.getElementById('input-creatinine-clearance').value,
                weight: document.getElementById('input-weight').value,
                stiLogs: stiLogsBase,
                gahtToggle: document.getElementById('input-gaht-toggle').checked,
                gahtSpecify: document.getElementById('input-gaht-specify').value,
                dispenseDate: currentDispenseDate,
                pillsDispensed: currentPills,
                dispensedBy: currentDispenser,
                refillLogs: refillLogsBase,
                generated_serial_code: computedCode,
                ohasisUrl: document.getElementById('input-ohasis-url').value.trim()
            };

            const registryPayload = {
                prepEnrollmentDate: demographicPayload.prepDate || '---',
                prepStatus: demographicPayload.prepStatus,
                prepDosage: demographicPayload.prepDosage,
                prepRegimen: demographicPayload.prepRegimen === 'Others'
                    ? demographicPayload.prepRegimenOther
                    : demographicPayload.prepRegimen,
                pillsRemaining: parseInt(document.getElementById('input-pills-remaining').value) || 0,
                nextRefillDate: document.getElementById('input-next-refill').value || '---',
                generated_serial_code: computedCode
            };

            try {
                await securePrepFetch('/api/prep/client', {
                    method: 'POST',
                    body: JSON.stringify({
                        uic,
                        demographics: demographicPayload,
                        registry: registryPayload
                    })
                });

                if (overlay) overlay.classList.add('hidden');
                let backupMessage = 'Google Sheets backup failed. The client record was saved in the database; check the facility webhook configuration and retry.';
                try {
                    const backupResult = await securePrepFetch('/api/prep/sheets-backup', {
                        method: 'POST',
                        body: JSON.stringify({ uic })
                    });
                    if (backupResult.success) backupMessage = 'Google Sheets backup completed.';
                } catch (backupError) {
                    console.error('[PREP SHEETS BACKUP]', backupError);
                    backupMessage += `\nReason: ${backupError.message || 'Unknown backup error'}`;
                }
                alert(`SUCCESS: Secure PrEP record written successfully for [${uic}].\n\n${backupMessage}`);
                closeClientModal();
                await initRealtimeRegistryListener();
            } catch (error) {
                if (overlay) overlay.classList.add('hidden');
                alert(error.message || "CRITICAL ERROR: Secure PrEP operation was denied.");
            }
        }

async function deleteClientRecord(uic, clickedButton = null) {

    const normalizedUic = String(uic || '')
        .trim()
        .toUpperCase();

    console.log('[PREP DELETE] CLICKED', {
        uic: normalizedUic,
        button: clickedButton
    });

    if (!normalizedUic) {
        alert('DELETE ERROR: Missing client UIC.');
        return;
    }

    // ---------------------------------------------------------
    // SECURE TYPED CONFIRMATION
    // ---------------------------------------------------------

    const modalId = `prep-delete-modal-${Date.now()}`;

    const modal = document.createElement('div');

    modal.id = modalId;

    modal.className =
        'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[9999] ' +
        'flex items-center justify-center p-4';

    modal.innerHTML = `
        <div class="bg-white w-full max-w-md rounded-xl shadow-2xl border border-slate-200 p-6">

            <div class="flex items-start gap-3">

                <div class="p-2 bg-rose-50 text-rose-600 rounded-lg">
                    <i data-lucide="alert-triangle" class="w-5 h-5"></i>
                </div>

                <div>
                    <h3 class="text-sm font-black text-slate-900 uppercase">
                        Archive PrEP Client
                    </h3>

                    <p class="text-xs text-slate-500 mt-1 leading-relaxed">
                        You are removing client
                        <span class="font-mono font-bold text-rose-600">
                            ${normalizedUic}
                        </span>
                        from the ACTIVE PrEP registry.
                    </p>

                    <p class="text-xs text-slate-500 mt-2">
                        The complete historical record will be preserved
                        in the PrEP archive.
                    </p>
                </div>

            </div>

            <div class="mt-5">

                <label class="text-[10px] uppercase font-bold text-slate-500 block mb-1.5">
                    Type
                    <span class="font-mono font-black text-slate-900">
                        DELETE
                    </span>
                    to continue
                </label>

                <input
                    id="${modalId}-input"
                    type="text"
                    autocomplete="off"
                    class="w-full bg-slate-50 border border-slate-300 rounded-lg
                           py-2 px-3 text-sm font-mono font-bold
                           focus:outline-none focus:border-rose-500
                           focus:bg-white text-center"
                    placeholder="Type DELETE"
                >

            </div>

            <div class="flex gap-2 mt-5">

                <button
                    type="button"
                    id="${modalId}-cancel"
                    class="flex-1 bg-slate-100 hover:bg-slate-200
                           text-slate-700 py-2 rounded-lg
                           font-bold text-xs uppercase"
                >
                    Cancel
                </button>

                <button
                    type="button"
                    id="${modalId}-confirm"
                    disabled
                    class="flex-1 bg-rose-300 text-white py-2 rounded-lg
                           font-bold text-xs uppercase cursor-not-allowed"
                >
                    Archive & Remove
                </button>

            </div>

        </div>
    `;

    document.body.appendChild(modal);

    if (window.lucide) {
        window.lucide.createIcons();
    }

    const input = document.getElementById(`${modalId}-input`);
    const cancelButton = document.getElementById(`${modalId}-cancel`);
    const confirmButton = document.getElementById(`${modalId}-confirm`);

    const closeModal = () => {
        modal.remove();
    };

    input.focus();

    // ---------------------------------------------------------
    // ENABLE CONFIRM BUTTON ONLY WHEN DELETE IS TYPED
    // ---------------------------------------------------------

    input.addEventListener('input', () => {

        const value = String(input.value || '')
            .trim()
            .toUpperCase();

        if (value === 'DELETE') {

            confirmButton.disabled = false;

            confirmButton.className =
                'flex-1 bg-rose-600 hover:bg-rose-700 ' +
                'text-white py-2 rounded-lg font-bold text-xs uppercase ' +
                'cursor-pointer transition';

        } else {

            confirmButton.disabled = true;

            confirmButton.className =
                'flex-1 bg-rose-300 text-white py-2 rounded-lg ' +
                'font-bold text-xs uppercase cursor-not-allowed';
        }
    });

    cancelButton.addEventListener('click', closeModal);

    // ---------------------------------------------------------
    // CONFIRM
    // ---------------------------------------------------------

    confirmButton.addEventListener('click', async () => {

        const value = String(input.value || '')
            .trim()
            .toUpperCase();

        if (value !== 'DELETE') {
            return;
        }

        console.log('[PREP DELETE] Confirmation accepted.');

        confirmButton.disabled = true;
        confirmButton.innerText = 'Processing...';

        if (clickedButton) {
            clickedButton.disabled = true;
            clickedButton.innerText = 'Deleting...';
            clickedButton.classList.add(
                'opacity-50',
                'cursor-not-allowed'
            );
        }

        try {

            // -------------------------------------------------
            // GET CSRF TOKEN
            // -------------------------------------------------

            console.log('[PREP DELETE] Requesting CSRF token...');

            const csrfResponse = await fetch(
                '/api/prep/csrf-token',
                {
                    method: 'GET',
                    credentials: 'same-origin',
                    cache: 'no-store',
                    headers: {
                        'Accept': 'application/json'
                    }
                }
            );

            const csrfText = await csrfResponse.text();

            let csrfData = {};

            try {
                csrfData = JSON.parse(csrfText);
            } catch {
                throw new Error(
                    `CSRF endpoint returned non-JSON (${csrfResponse.status}).`
                );
            }

            console.log('[PREP DELETE] CSRF response:', {
                status: csrfResponse.status,
                success: csrfData.success
            });

            if (
                !csrfResponse.ok ||
                !csrfData.success ||
                !csrfData.csrf_token
            ) {
                throw new Error(
                    csrfData.error ||
                    `Unable to obtain PrEP security token (${csrfResponse.status}).`
                );
            }

            // -------------------------------------------------
            // DELETE / ARCHIVE
            // -------------------------------------------------

            console.log(
                '[PREP DELETE] Sending archive request to encrypted archive endpoint.'
            );

            const deleteResponse = await fetch(
                '/api/prep/client/archive',
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    cache: 'no-store',
                    headers: {
                        'Accept': 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-Token': csrfData.csrf_token
                    },
                    body: JSON.stringify({ uic: normalizedUic })
                }
            );

            const responseText = await deleteResponse.text();

            let result = {};

            try {
                result = JSON.parse(responseText);
            } catch {
                throw new Error(
                    `Delete endpoint returned non-JSON (${deleteResponse.status}): ` +
                    responseText.slice(0, 500)
                );
            }

            console.log('[PREP DELETE] SERVER RESPONSE:', {
                status: deleteResponse.status,
                response: result
            });

            if (!deleteResponse.ok) {
                throw new Error(
                    result.error ||
                    `Server rejected deletion (${deleteResponse.status}).`
                );
            }

            // -------------------------------------------------
            // SUCCESS
            // -------------------------------------------------

            if (
                result.deleted === true &&
                result.archived === true
            ) {

                closeModal();

                alert(
                    `SUCCESS\n\n` +
                    `PrEP client [${normalizedUic}] was archived ` +
                    `and removed from the active registry.`
                );

                await initRealtimeRegistryListener();

            } else if (
                result.deleted === false &&
                result.archived === false
            ) {

                closeModal();

                alert(
                    `NOTICE\n\n` +
                    `No active PrEP record was found for [${normalizedUic}].`
                );

                await initRealtimeRegistryListener();

            } else {

                throw new Error(
                    'Unexpected response from the PrEP deletion endpoint.'
                );
            }

        } catch (error) {

            console.error(
                '[PREP DELETE FAILED]',
                error
            );

            confirmButton.disabled = false;
            confirmButton.innerText = 'Archive & Remove';

            if (clickedButton) {
                clickedButton.disabled = false;
                clickedButton.innerText = 'Delete';
                clickedButton.classList.remove(
                    'opacity-50',
                    'cursor-not-allowed'
                );
            }

            alert(
                `DELETE FAILED\n\n` +
                `${error.message || 'Unknown server error.'}`
            );
        }

    });

}

        window.addSTIField = addSTIField;
        window.handleBdayInput = handleBdayInput;
        window.toggleEditMode = toggleEditMode;
        window.calculateCcr = calculateCcr;
        window.handleDosageChange = handleDosageChange;
        window.calculateRefillDates = calculateRefillDates;
        window.toggleRegimenOtherField = toggleRegimenOtherField;
        window.toggleGahtFields = toggleGahtFields;
        window.initializeLocalRegistryControllers = initializeLocalRegistryControllers;
        window.openClientModal = openClientModal;
        window.closeClientModal = closeClientModal;
        window.runAutomatedUicBirthdayExtractor = runAutomatedUicBirthdayExtractor;
        window.deleteClientRecord = deleteClientRecord;
    