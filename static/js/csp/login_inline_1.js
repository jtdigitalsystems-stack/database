// Extracted from templates/login.html; execution order preserved.

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

let auth = null;
let firebaseApp = null;
let currentFacilityId = null;
let currentFacilityConfig = null;

lucide.createIcons();

function displayStatus(message, type = "error") {
    const box = document.getElementById("status-box");
    if (!box) return;
    box.textContent = message;
    box.className = "p-3 rounded text-xs font-semibold border";
    if (type === "success") {
        box.classList.add("bg-emerald-50", "text-emerald-700", "border-emerald-200");
    } else {
        box.classList.add("bg-red-50", "text-red-700", "border-red-200");
    }
}

function hideStatus() {
    const box = document.getElementById("status-box");
    if (box) box.classList.add("hidden");
}

async function autoDetectFacilityByEmail(email) {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes("@")) return false;

    try {
        const response = await fetch("/api/resolve-user", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ email: normalizedEmail }),
            cache: "no-store",
            credentials: "same-origin",
            redirect: "error"
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data.success || data.ready !== true) {
            currentFacilityId = null;
            currentFacilityConfig = null;
            auth = null;
            firebaseApp = null;
            return false;
        }

        currentFacilityId = null;
        return await connectToFacilityNode(normalizedEmail);
    } catch (error) {
        currentFacilityId = null;
        currentFacilityConfig = null;
        auth = null;
        firebaseApp = null;
        return false;
    }
}

async function connectToFacilityNode(email) {
    try {
        const configResponse = await fetch("/api/login/firebase-config", {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin"
        });

        const configData = await configResponse.json().catch(() => ({}));

        if (!configResponse.ok || !configData.success || !configData.firebase) {
            throw new Error(configData.error || "Unable to retrieve facility authentication configuration.");
        }

        if (!configData.firebase.apiKey || !configData.firebase.authDomain || !configData.firebase.projectId || !configData.firebase.appId) {
            throw new Error("Facility Firebase configuration is incomplete.");
        }

        const resolvedFacilityId = String(configData.facility_id || "").trim();
        if (!resolvedFacilityId || resolvedFacilityId.toLowerCase() === "master" || resolvedFacilityId.toUpperCase() === "NONE SELECTED") {
            throw new Error("Invalid facility authentication context.");
        }
        currentFacilityId = resolvedFacilityId;
        currentFacilityConfig = configData;


const existingApps = getApps();

// Give each facility its own named Firebase app so one facility
// cannot accidentally reuse another facility's default app.
const appName = `facility_${String(currentFacilityId).replace(/[^a-zA-Z0-9_-]/g, "_")}`;

let app = existingApps.find(existingApp => existingApp.name === appName);

if (app) {
    const existingConfig = app.options;
    const requestedConfig = configData.firebase;

    if (
        existingConfig.apiKey !== requestedConfig.apiKey ||
        existingConfig.authDomain !== requestedConfig.authDomain ||
        existingConfig.projectId !== requestedConfig.projectId ||
        existingConfig.appId !== requestedConfig.appId
    ) {
        throw new Error(
            `Firebase configuration mismatch for facility ${currentFacilityId}.`
        );
    }
} else {
    app = initializeApp(configData.firebase, appName);
}

firebaseApp = app;
auth = getAuth(firebaseApp);


        const label = document.getElementById("facility-sub-label");
        if (label && configData.facility_name) {
            label.textContent = `Facility Detected: ${configData.facility_name}`;
        }

        displayStatus(`Facility detected: ${configData.facility_name || currentFacilityId}`, "success");
        setTimeout(hideStatus, 1800);
        return true;
    } catch (error) {
    console.error(
        "[Facility Auth Initialization Failed]",
        {
            facilityId: currentFacilityId,
            message: error?.message,
            code: error?.code,
            error: error
        }
    );

    currentFacilityConfig = null;
    auth = null;
    firebaseApp = null;

    displayStatus(
        `Unable to initialize facility authentication: ${
            error?.message || "Unknown error"
        }`
    );

    return false;
}
}

async function ensureFacilityConnection(email) {
    if (currentFacilityId && auth && firebaseApp) return true;
    return await autoDetectFacilityByEmail(email);
}

async function requestStaffMfa(user) {
    if (!user) throw new Error("Firebase authentication did not return a user.");
    const idToken = await user.getIdToken(true);
    const response = await fetch("/api/staff/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ id_token: idToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.success || data.mfa_required !== true) {
        throw new Error(data.error || "Unable to start email verification.");
    }
    if (String(data.facility_id || "").trim() !== currentFacilityId) {
        throw new Error("Security verification failed: facility context mismatch.");
    }
    document.getElementById("login-form").classList.add("hidden");
    document.getElementById("mfa-panel").classList.remove("hidden");
    document.getElementById("mfa-hint").textContent =
        `Enter the code sent to ${data.masked_email || "your registered email"}. It expires in 5 minutes.`;
    document.getElementById("mfa-code").focus();
}

async function completeStaffMfa() {
    const otp = document.getElementById("mfa-code").value.trim();
    const button = document.getElementById("mfa-verify-btn");
    if (!/^\d{6}$/.test(otp)) {
        displayStatus("Enter the 6-digit verification code.");
        return;
    }
    button.disabled = true;
    button.textContent = "Verifying...";
    try {
        const response = await fetch("/api/staff/mfa/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            cache: "no-store",
            body: JSON.stringify({ otp })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            throw new Error(data.error || "Verification failed.");
        }
        if (String(data.facility_id || "").trim() !== currentFacilityId) {
            throw new Error("Security verification failed: facility context mismatch.");
        }
        sessionStorage.setItem("user_clearance", data.clearancePermission || "Viewer");
        sessionStorage.setItem("user_position", data.positionRole || "Staff");
        await signOutFirebase();
        displayStatus("Verification successful. Redirecting...", "success");
        window.location.replace("/landing.html");
    } catch (error) {
        displayStatus(error.message || "Unable to verify code.");
        button.disabled = false;
        button.textContent = "Verify code";
    }
}


async function signOutFirebase() {
    try {
        if (auth) {
            await auth.signOut();
        }
    } catch (error) {
    }
}

document.getElementById("login-form").addEventListener("submit", async event => {
    event.preventDefault();

    const email = document.getElementById("login-email").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;
    const button = document.getElementById("btn-submit");

    button.disabled = true;
    button.innerHTML = "Authenticating...";
    hideStatus();

    try {
        if (!email || !password) {
            throw new Error("Email and password are required.");
        }

        const connected = await ensureFacilityConnection(email);

        if (!connected || !auth || !firebaseApp) {
            throw new Error("Unable to resolve the facility authentication node for this account.");
        }

const userCredential = await signInWithEmailAndPassword(auth, email, password);
const user = userCredential.user;

await requestStaffMfa(user);
displayStatus("Verification code sent. Check your registered email.", "success");
button.disabled = false;
button.innerHTML = '<i data-lucide="key-round" class="w-4 h-4"></i> Login';
lucide.createIcons();
    } catch (error) {
        await signOutFirebase();

        button.disabled = false;
        button.innerHTML = '<i data-lucide="key-round" class="w-4 h-4"></i> Login';
        lucide.createIcons();

        if (
            error.code === "auth/invalid-credential" ||
            error.code === "auth/user-not-found" ||
            error.code === "auth/wrong-password"
        ) {
            displayStatus("Access Denied: Invalid email or password.");
            return;
        }

        if (error.code === "auth/operation-not-allowed") {
            displayStatus("Email/Password authentication is not enabled for this facility.");
            return;
        }

        if (error.code === "auth/too-many-requests") {
            displayStatus("Too many login attempts. Please try again later.");
            return;
        }

        displayStatus(error.message || "Failed to verify credentials.");
    }
});

document.getElementById("mfa-verify-btn").addEventListener("click", completeStaffMfa);

document.getElementById("mfa-code").addEventListener("keydown", event => {
    if (event.key === "Enter") {
        event.preventDefault();
        completeStaffMfa();
    }
});

document.getElementById("mfa-resend-btn").addEventListener("click", async () => {
    const button = document.getElementById("mfa-resend-btn");
    button.disabled = true;
    try {
        const response = await fetch("/api/staff/mfa/resend", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            cache: "no-store",
            body: JSON.stringify({})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || "Unable to resend code.");
        displayStatus(data.message || "A new code has been sent.", "success");
    } catch (error) {
        displayStatus(error.message || "Unable to resend code.");
    } finally {
        button.disabled = false;
    }
});

document.getElementById("mfa-back-btn").addEventListener("click", async () => {
    await signOutFirebase();
    window.location.reload();
});

document.getElementById("forgot-password-btn").addEventListener("click", async () => {
    const email = document.getElementById("login-email").value.trim().toLowerCase();

    if (!email) {
        displayStatus("Please enter your email address first.");
        return;
    }

    try {
        const connected = await ensureFacilityConnection(email);

        if (!connected || !auth) {
            throw new Error("Unable to resolve the facility authentication node.");
        }

        await sendPasswordResetEmail(auth, email);

        displayStatus("Password reset link sent to your email inbox.", "success");
    } catch (error) {

        if (error.code === "auth/too-many-requests") {
            displayStatus("Too many recovery attempts. Please try again later.");
            return;
        }

        displayStatus("Could not dispatch the password recovery link.");
    }
});

window.autoDetectFacilityByEmail = autoDetectFacilityByEmail;

