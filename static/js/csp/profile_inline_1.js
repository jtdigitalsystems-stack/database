// Extracted from templates/profile.html; execution order preserved.

        let profileCsrfToken = null;

        async function apiRequest(url, options = {}) {
            const response = await fetch(url, {
                credentials: 'same-origin',
                cache: 'no-store',
                ...options,
                headers: {
                    'Accept': 'application/json',
                    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                    ...(options.headers || {})
                }
            });

            const payload = await response.json().catch(() => ({}));
            if (!response.ok || payload.success === false) {
                const error = new Error(payload.error || `Request failed (${response.status}).`);
                error.status = response.status;
                throw error;
            }
            return payload;
        }

        async function loadProfile() {
            const button = document.getElementById('btn-update-profile');
            if (button) button.disabled = true;

            try {
                // Both endpoints authenticate using the existing secure Flask session.
                const [csrf, result] = await Promise.all([
                    apiRequest('/api/art/csrf-token'),
                    apiRequest('/api/profile')
                ]);
                profileCsrfToken = csrf.csrf_token;

                const profile = result.profile || {};
                document.getElementById('profile-name').value = profile.name || '';
                document.getElementById('profile-bday').value = profile.bday || '';
                document.getElementById('profile-email').value = profile.email || '';
                document.getElementById('profile-position').value = profile.position || '';
                document.getElementById('profile-clearance').value = profile.clearance || '';

                const facilityLabel = document.getElementById('facility-node-label');
                if (facilityLabel && profile.facility_id) {
                    // Display a server-authorized facility identifier; do not use it for authorization.
                    facilityLabel.textContent = `Staff Node: ${profile.facility_id}`;
                }
                calculateProfileAge(profile.bday || '');
            } catch (error) {
                console.error('Profile load failed:', error);
                if (error.status === 401 || error.status === 403) {
                    alert('Your session is no longer authorized. Please sign in again.');
                } else {
                    alert('Unable to load your profile. Please try again.');
                }
            } finally {
                if (button) button.disabled = false;
            }
        }

        function calculateProfileAge(birthdate) {
            const ageField = document.getElementById('profile-age');
            if (!ageField) return;
            if (!birthdate) { ageField.value = ''; return; }

            const birth = new Date(`${birthdate}T00:00:00`);
            if (Number.isNaN(birth.getTime())) { ageField.value = ''; return; }

            const today = new Date();
            let age = today.getFullYear() - birth.getFullYear();
            const monthDiff = today.getMonth() - birth.getMonth();
            if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age--;
            ageField.value = age >= 0 ? age : '';
        }

        async function saveProfileChanges() {
            const button = document.getElementById('btn-update-profile');
            const name = document.getElementById('profile-name').value.trim();
            const bday = document.getElementById('profile-bday').value;

            if (!profileCsrfToken) {
                alert('Your security token is unavailable. Reload the page and try again.');
                return;
            }
            if (name.length < 2 || name.length > 120) {
                alert('Please enter a name between 2 and 120 characters.');
                return;
            }

            button.disabled = true;
            const originalText = button.textContent;
            button.textContent = 'Saving Changes...';

            try {
                await apiRequest('/api/profile/update', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': profileCsrfToken },
                    body: JSON.stringify({ name, bday })
                });
                await loadProfile();
                alert('Profile information updated successfully.');
            } catch (error) {
                console.error('Profile update failed:', error);
                if (error.status === 401 || error.status === 403) {
                    alert('Your session or security token has expired. Reload the page and sign in again.');
                } else {
                    alert(error.message || 'Failed to update profile.');
                }
            } finally {
                button.disabled = false;
                button.textContent = originalText || 'Update Profile';
            }
        }

        window.calculateProfileAge = calculateProfileAge;
        window.saveProfileChanges = saveProfileChanges;
        document.addEventListener('DOMContentLoaded', loadProfile, { once: true });
    