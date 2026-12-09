// Extracted from templates/facility.html; execution order preserved.

        let currentFacilityId = 'master';
        let cachedUsers = [];
        let facilityDeleteTarget = { uid: '', email: '' };
        let facilityDeleteInProgress = false;

        document.addEventListener('DOMContentLoaded', () => {
            if (window.lucide) lucide.createIcons();
            initFacilityWorkspace();
        });

        
async function initFacilityWorkspace() {
    const fields = {
        name: document.getElementById('view-fac-name'),
        email: document.getElementById('view-fac-email'),
        contact: document.getElementById('view-fac-contact'),
        address: document.getElementById('view-fac-address')
    };

    const badge = document.getElementById('active-node-badge');
    const subtitle = document.getElementById('facility-node-subtitle');

    try {
        const res = await fetch('/api/firebase-config', {
            method: 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Accept': 'application/json' }
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
            throw new Error(
                data.error || `Facility request failed (${res.status})`
            );
        }

        currentFacilityId = data.facility_id;

        if (!currentFacilityId || currentFacilityId === 'master') {
            throw new Error('Invalid facility context.');
        }

        // Populate facility information
        fields.name.value = data.facility_name || data.name || 'Not provided';
        fields.email.value = data.email || 'Not provided';
        fields.contact.value = data.contact_number || 'Not provided';
        fields.address.value = data.address || 'Not provided';

        badge.textContent = `Node ID: ${currentFacilityId}`;
        subtitle.textContent =
            `Active Tenant Node: ${data.facility_name || currentFacilityId}`;

        console.log('Facility information loaded successfully.');

        // Load staff only after facility context is validated
        await loadFacilityUsersList();

    } catch (error) {
        console.error('Facility workspace initialization error:', error);

        Object.values(fields).forEach(field => {
            if (field) field.value = 'Unable to load';
        });

        badge.textContent = 'Node ID: Error';
        subtitle.textContent = error.message || 'Facility information unavailable.';
    }
}


        async function loadFacilityUsersList() {
            const tbody = document.getElementById('users-table-body');
            const countBadge = document.getElementById('user-count-badge');
            if (!tbody) return;

            try {
                const res = await fetch('/api/users', {
                    method: 'GET',
                    credentials: 'same-origin',
                    cache: 'no-store'
                });
                const data = await res.json().catch(() => ({}));

                if (!res.ok || !data.success) {
                    throw new Error(data.error || `Unable to load staff list (HTTP ${res.status}).`);
                }

                cachedUsers = Array.isArray(data.users) ? data.users : [];
                if (countBadge) countBadge.textContent = `Users: ${cachedUsers.length}`;
                tbody.replaceChildren();

                if (cachedUsers.length === 0) {
                    const row = document.createElement('tr');
                    const cell = document.createElement('td');
                    cell.colSpan = 4;
                    cell.className = 'p-4 text-center text-slate-400 italic';
                    cell.textContent = 'No registered staff accounts found for this facility.';
                    row.appendChild(cell);
                    tbody.appendChild(row);
                    return;
                }

                cachedUsers.forEach(user => {
                    const u = user || {};
                    const tr = document.createElement('tr');
                    tr.className = 'hover:bg-slate-50 transition';

                    const identityCell = document.createElement('td');
                    identityCell.className = 'py-2.5 px-3';
                    const name = document.createElement('div');
                    name.className = 'font-bold text-slate-800 text-xs';
                    name.textContent = u.lastNameFirstName || 'Unnamed Staff';
                    const email = document.createElement('div');
                    email.className = 'text-[10px] text-slate-400 font-mono';
                    email.textContent = u.email || '';
                    identityCell.append(name, email);

                    const roleCell = document.createElement('td');
                    roleCell.className = 'py-2.5 px-3 font-medium text-slate-600 text-[11px]';
                    roleCell.textContent = u.positionRole || 'Staff';

                    const clearanceCell = document.createElement('td');
                    clearanceCell.className = 'py-2.5 px-3';
                    const clearance = document.createElement('span');
                    const permission = String(u.clearancePermission || 'Viewer');
                    clearance.className = 'text-[10px] font-bold px-2 py-0.5 rounded uppercase ' +
                        (permission === 'Admin' || permission === 'SuperAdmin'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            : 'bg-slate-100 text-slate-600');
                    clearance.textContent = permission;
                    clearanceCell.appendChild(clearance);

                    const actionsCell = document.createElement('td');
                    actionsCell.className = 'py-2.5 px-3 text-center space-x-1';
                    const editButton = document.createElement('button');
                    editButton.type = 'button';
                    editButton.className = 'text-[10px] bg-slate-100 hover:bg-slate-200 px-2 py-1 rounded font-bold text-slate-700';
                    editButton.textContent = 'Edit';
                    editButton.addEventListener('click', () => editUserAccount(String(u.uid || '')));

                    const deleteButton = document.createElement('button');
                    deleteButton.type = 'button';
                    deleteButton.className = 'text-[10px] bg-rose-50 hover:bg-rose-100 px-2 py-1 rounded font-bold text-rose-600';
                    deleteButton.textContent = 'Del';
                    deleteButton.addEventListener('click', () => deleteUserAccount(String(u.uid || ''), String(u.email || '')));
                    actionsCell.append(editButton, deleteButton);

                    tr.append(identityCell, roleCell, clearanceCell, actionsCell);
                    tbody.appendChild(tr);
                });

                if (window.lucide) lucide.createIcons();
            } catch (err) {
                console.error('Error loading staff users list:', err);
                tbody.replaceChildren();
                const row = document.createElement('tr');
                const cell = document.createElement('td');
                cell.colSpan = 4;
                cell.className = 'p-4 text-center text-rose-600';
                cell.textContent = err.message || 'Unable to load staff directory.';
                row.appendChild(cell);
                tbody.appendChild(row);
            }
        }

        async function getStaffAdminCsrfToken() {
            const response = await fetch('/api/staff-admin/csrf-token', {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { 'Accept': 'application/json' }
            });
            const data = await response.json().catch(() => ({}));

            if (!response.ok || !data.success || !data.csrf_token) {
                throw new Error(data.error || `Unable to obtain CSRF token (HTTP ${response.status}). Please refresh and try again.`);
            }
            return data.csrf_token;
        }

        function clearUserForm() {
            document.getElementById('usr-uid-hidden').value = '';
            document.getElementById('usr-old-email-hidden').value = '';
            document.getElementById('usr-name').value = '';
            document.getElementById('usr-email').value = '';
            document.getElementById('usr-password').value = '';
            document.getElementById('usr-position').value = '';
            document.getElementById('usr-bday').value = '';
            document.getElementById('usr-permission').value = 'Editor';
            const passwordInput = document.getElementById('usr-password');
            const passwordLabel = document.getElementById('usr-password-label');
            if (passwordInput) { passwordInput.required = true; passwordInput.placeholder = 'At least 6 characters'; }
            if (passwordLabel) passwordLabel.textContent = 'Password *';
            
            const btn = document.getElementById('btn-save-user');
            if (btn) btn.innerHTML = `<i data-lucide="user-plus" class="w-4 h-4"></i> Save Staff Member`;
            if (window.lucide) lucide.createIcons();
        }

        function editUserAccount(uid) {
            const user = cachedUsers.find(u => u.uid === uid);
            if (!user) return;

            document.getElementById('usr-uid-hidden').value = user.uid;
            document.getElementById('usr-old-email-hidden').value = user.email;
            document.getElementById('usr-name').value = user.lastNameFirstName || '';
            document.getElementById('usr-email').value = user.email || '';
            document.getElementById('usr-position').value = user.positionRole || '';
            document.getElementById('usr-bday').value = user.bday || '';
            document.getElementById('usr-permission').value = user.clearancePermission || 'Editor';
            const passwordInput = document.getElementById('usr-password');
            const passwordLabel = document.getElementById('usr-password-label');
            if (passwordInput) { passwordInput.value = ''; passwordInput.required = false; passwordInput.placeholder = 'Leave blank to keep current password'; }
            if (passwordLabel) passwordLabel.textContent = 'New Password (Optional)';

            const btn = document.getElementById('btn-save-user');
            if (btn) btn.innerHTML = `<i data-lucide="save" class="w-4 h-4"></i> Update Staff Member`;
            if (window.lucide) lucide.createIcons();
        }

        async function saveFacilityUser() {
            const uid = document.getElementById('usr-uid-hidden').value;
            const isCreate = !uid;
            const saveButton = document.getElementById('btn-save-user');

            const name = document.getElementById('usr-name').value.trim();
            const email = document.getElementById('usr-email').value.trim();
            const password = document.getElementById('usr-password').value;

            if (isCreate && password.length < 6) {
                alert('Password must contain at least 6 characters.');
                document.getElementById('usr-password').focus();
                return;
            }

            if (!currentFacilityId || currentFacilityId === 'master') {
                alert('No active facility is selected.');
                return;
            }

            const payload = {
                uid: uid,
                old_email: document.getElementById('usr-old-email-hidden').value,
                new_email: email,
                email: email,
                name: name,
                password: password,
                position: document.getElementById('usr-position').value.trim(),
                bday: document.getElementById('usr-bday').value,
                permission: document.getElementById('usr-permission').value,
                facility_id: currentFacilityId
            };

            const endpoint = uid ? '/api/update-user' : '/api/provision-user';

            try {
                if (saveButton) {
                    saveButton.disabled = true;
                    saveButton.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Saving...`;
                    if (window.lucide) lucide.createIcons();
                }

                const csrfToken = await getStaffAdminCsrfToken();
                const res = await fetch(endpoint, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-CSRF-Token': csrfToken,
                        'Accept': 'application/json'
                    },
                    body: JSON.stringify(payload)
                });

                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success) {
                    alert(data.message || "Staff member saved successfully.");
                    clearUserForm();
                    loadFacilityUsersList();
                } else {
                    alert("User Operation Error: " + (data.error || `Unable to save staff account (HTTP ${res.status}).`));
                }
            } catch (err) {
                console.error("Save staff user error:", err);
                alert("CRITICAL ERROR: Failed to communicate with server.");
            } finally {
                if (saveButton) {
                    saveButton.disabled = false;
                    const editing = document.getElementById('usr-uid-hidden').value;
                    saveButton.innerHTML = editing
                        ? `<i data-lucide="save" class="w-4 h-4"></i> Update Staff Member`
                        : `<i data-lucide="user-plus" class="w-4 h-4"></i> Save Staff Member`;
                    if (window.lucide) lucide.createIcons();
                }
            }
        }

        function openFacilityDeleteModal(uid, email) {
            const normalizedUid = String(uid || '').trim();
            const normalizedEmail = String(email || '').trim().toLowerCase();

            if (!normalizedUid || !normalizedEmail) return;

            facilityDeleteTarget = {
                uid: normalizedUid,
                email: normalizedEmail
            };

            const modal = document.getElementById('facility-delete-modal');
            const emailEl = document.getElementById('facility-delete-email');
            const input = document.getElementById('facility-delete-confirmation');
            const confirmButton = document.getElementById('facility-delete-confirm');

            if (!modal || !emailEl || !input) return;

            emailEl.textContent = normalizedEmail;
            input.value = '';
            input.classList.remove('border-rose-400', 'ring-2', 'ring-rose-100');

            if (confirmButton) {
                confirmButton.disabled = true;
                confirmButton.innerHTML = `<i data-lucide="user-x" class="w-4 h-4"></i> Remove Staff Account`;
            }

            modal.classList.remove('hidden');
            modal.classList.add('flex');

            if (window.lucide) lucide.createIcons();
            setTimeout(() => input.focus(), 50);
        }

        function closeFacilityDeleteModal() {
            if (facilityDeleteInProgress) return;

            const modal = document.getElementById('facility-delete-modal');
            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }

            facilityDeleteTarget = { uid: '', email: '' };
        }

        function deleteUserAccount(uid, email) {
            if (facilityDeleteInProgress) return;
            openFacilityDeleteModal(uid, email);
        }

        async function executeFacilityDelete() {
            if (facilityDeleteInProgress) return;

            const input = document.getElementById('facility-delete-confirmation');
            const confirmButton = document.getElementById('facility-delete-confirm');

            if (!input) return;

            if (input.value !== 'DELETE') {
                input.classList.add('border-rose-400', 'ring-2', 'ring-rose-100');
                input.focus();
                return;
            }

            const { uid, email } = facilityDeleteTarget;

            if (!uid || !email || !currentFacilityId || currentFacilityId === 'master') {
                alert('Delete Error: No valid facility context is available.');
                return;
            }

            facilityDeleteInProgress = true;

            if (confirmButton) {
                confirmButton.disabled = true;
                confirmButton.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Removing...`;
            }

            if (window.lucide) lucide.createIcons();

            try {
                const csrfToken = await getStaffAdminCsrfToken();
                const res = await fetch('/api/delete-user', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-CSRF-Token': csrfToken,
                        'Accept': 'application/json'
                    },
                    body: JSON.stringify({
                        uid: uid,
                        email: email,
                        facility_id: currentFacilityId
                    })
                });

                const data = await res.json().catch(() => ({}));

                if (!res.ok || !data.success) {
                    throw new Error(data.error || `Delete request failed (HTTP ${res.status}).`);
                }

                closeFacilityDeleteModal();
                alert(data.message || 'Staff account successfully removed.');
                await loadFacilityUsersList();

            } catch (err) {
                console.error('Delete staff user error:', err);
                alert('Delete Error: ' + (err.message || 'Failed to execute delete operation.'));
            } finally {
                facilityDeleteInProgress = false;

                if (confirmButton) {
                    confirmButton.disabled = true;
                    confirmButton.innerHTML = `<i data-lucide="user-x" class="w-4 h-4"></i> Remove Staff Account`;
                }

                if (window.lucide) lucide.createIcons();
            }
        }

        document.addEventListener('DOMContentLoaded', () => {
            const input = document.getElementById('facility-delete-confirmation');
            const confirmButton = document.getElementById('facility-delete-confirm');

            if (!input || !confirmButton) return;

            input.addEventListener('input', () => {
                const valid = input.value === 'DELETE';
                confirmButton.disabled = !valid;
                input.classList.remove('border-rose-400', 'ring-2', 'ring-rose-100');
            });

            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    if (input.value === 'DELETE') executeFacilityDelete();
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    closeFacilityDeleteModal();
                }
            });

            console.log('🔥 FACILITY STAFF MANAGEMENT V2 LOADED');
        });
    