
/*
 * auth_guard.js
 * Server-authoritative staff session guard
 * for the multi-tenant Flask system.
 *
 * SECURITY:
 * - Flask /api/staff/me is the authorization source.
 * - sessionStorage is UI metadata only.
 * - No direct Firestore access.
 * - All authenticated staff roles can access /facility.
 * - Viewer and Editor are read-only on the Facility page.
 * - Admin and SuperAdmin retain facility management access.
 * - Backend authorization remains mandatory.
 */

function clearStoredAuthorization() {
    sessionStorage.removeItem("user_name");
    sessionStorage.removeItem("user_clearance");
    sessionStorage.removeItem("user_position");
}


// =====================================================
// UI ROLE HELPERS
// =====================================================

window.getUserClearance = function () {
    return sessionStorage.getItem("user_clearance") || "Viewer";
};

window.hasWriteAccess = function () {
    return ["SuperAdmin", "Admin", "Editor"].includes(
        window.getUserClearance()
    );
};

window.hasAdminAccess = function () {
    return ["SuperAdmin", "Admin"].includes(
        window.getUserClearance()
    );
};

window.hasFacilityManagementAccess = function () {
    return ["Admin", "SuperAdmin"].includes(
        window.getUserClearance()
    );
};


// =====================================================
// SERVER-AUTHORITATIVE STAFF SESSION GUARD
// =====================================================

async function initializeFacilityAuthGuard() {
    try {
        const response = await fetch("/api/staff/me", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: {
                "Accept": "application/json"
            }
        });

        // Invalid or expired server session
        if (!response.ok) {
            clearStoredAuthorization();
            window.location.replace("/login");
            return;
        }

        const data = await response.json();

        if (!data.success || !data.staff) {
            clearStoredAuthorization();
            window.location.replace("/login");
            return;
        }

        const staff = data.staff;

        const validRoles = [
            "Viewer",
            "Editor",
            "Admin",
            "SuperAdmin"
        ];

        // Validate authoritative staff session data
        if (
            !staff.uid ||
            !staff.email ||
            !staff.facility_id ||
            !validRoles.includes(staff.clearance)
        ) {
            clearStoredAuthorization();
            window.location.replace("/login");
            return;
        }

        // Store UI metadata only.
        // Never use sessionStorage as backend authorization.
        // The staff display name is personal data: keep it out of browser
        // storage. The navbar reads it from /api/staff/me when needed.
        sessionStorage.removeItem("user_name");

        sessionStorage.setItem(
            "user_clearance",
            staff.clearance
        );

        sessionStorage.setItem(
            "user_position",
            staff.position || "Staff"
        );


        // =================================================
        // FACILITY PAGE ACCESS
        // =================================================
        // All authenticated staff roles may access /facility.
        //
        // Viewer and Editor:
        // - Read-only facility information.
        // - No facility editing or staff management.
        //
        // Admin and SuperAdmin:
        // - Facility management access.
        //
        // The Flask backend must independently enforce
        // permissions on every protected API endpoint.
        // =================================================

    } catch (error) {
        console.error(
            "Staff authentication guard error:",
            error
        );

        clearStoredAuthorization();
        window.location.replace("/login");
    }
}


// =====================================================
// INITIALIZE GUARD
// =====================================================

initializeFacilityAuthGuard();
