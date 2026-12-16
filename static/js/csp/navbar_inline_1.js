// Navbar initialisation. Display details (name, clearance, facility) come from
// the server session via /api/staff/me and are NOT persisted in browser storage.

document.addEventListener("DOMContentLoaded", async () => {
    if (window.lucide) {
        window.lucide.createIcons();
    }

    // Legacy cleanup: older builds stored the display name in sessionStorage.
    try { sessionStorage.removeItem("user_name"); sessionStorage.removeItem("facility_name"); } catch (_) {}

    const nameEl = document.getElementById("nav-user-name");
    const roleEl = document.getElementById("nav-user-role");
    const facilityEl = document.getElementById("nav-facility-name");
    if (!nameEl && !roleEl && !facilityEl) {
        return;
    }

    try {
        const response = await fetch("/api/staff/me", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Accept": "application/json" }
        });
        if (!response.ok) {
            return;
        }
        const payload = await response.json();
        const staff = (payload && payload.staff) || {};
        if (nameEl && staff.name) {
            nameEl.textContent = String(staff.name);
        }
        if (roleEl && staff.clearance) {
            roleEl.textContent = "Clearance: " + String(staff.clearance);
        }
        if (facilityEl && staff.facility_name) {
            facilityEl.textContent = String(staff.facility_name);
        }
    } catch (_) {
        // Navbar details are cosmetic; the page itself enforces access.
    }
});
