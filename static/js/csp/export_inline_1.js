// Extracted from templates/export.html; execution order preserved.

(() => {
    "use strict";

    let exportCsrfToken = null;
    let exportInitialized = false;
    let exportInProgress = false;

    const elements = {
        title: document.getElementById("facility-export-title"),
        subtitle: document.getElementById("facility-export-subtitle"),

        startDate: document.getElementById("export-date-start"),
        endDate: document.getElementById("export-date-end"),

        vlStatus: document.getElementById("export-filter-vl"),
        retentionStatus: document.getElementById("export-filter-retention"),

        hidePii: document.getElementById("toggle-hide-pii"),
        piiLabel: document.getElementById("label-hide-pii"),

        status: document.getElementById("export-status"),

        activeButton: document.getElementById("export-active-button"),
        deletedButton: document.getElementById("export-deleted-button"),

        clearFilters: document.getElementById("clear-filters")
    };

    function setStatus(message, type = "info") {
        if (!elements.status) return;

        elements.status.className =
            "rounded-xl border px-4 py-3 text-xs";

        if (type === "success") {
            elements.status.classList.add(
                "bg-emerald-50",
                "border-emerald-200",
                "text-emerald-700"
            );
        } else if (type === "error") {
            elements.status.classList.add(
                "bg-red-50",
                "border-red-200",
                "text-red-700"
            );
        } else {
            elements.status.classList.add(
                "bg-slate-50",
                "border-slate-200",
                "text-slate-600"
            );
        }

        elements.status.textContent = message;
        elements.status.classList.remove("hidden");
    }

    function clearStatus() {
        if (!elements.status) return;
        elements.status.classList.add("hidden");
        elements.status.textContent = "";
    }

    function setButtonsDisabled(disabled) {
        elements.activeButton.disabled = disabled;
        elements.deletedButton.disabled = disabled;
    }

    function setButtonLoading(button, loading, originalLabel) {
        if (!button) return;

        if (loading) {
            button.dataset.originalHtml = button.innerHTML;
            button.innerHTML = `
                <i data-lucide="loader-circle" class="w-4 h-4 animate-spin"></i>
                <span>Generating CSV...</span>
            `;
        } else if (button.dataset.originalHtml) {
            button.innerHTML = button.dataset.originalHtml;
            delete button.dataset.originalHtml;
        }

        if (window.lucide) {
            window.lucide.createIcons();
        }
    }

    async function loadExportCsrfToken() {
        const response = await fetch("/api/art/csrf-token", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: {
                "Accept": "application/json"
            }
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            window.location.href = "/login";
            throw new Error("Authentication required.");
        }

        if (!response.ok || !data.success || !data.csrf_token) {
            throw new Error(
                data.error || "Unable to initialize export security."
            );
        }

        exportCsrfToken = data.csrf_token;
        return exportCsrfToken;
    }

    async function initializeExportPage() {
        try {
            clearStatus();

            /*
             * We intentionally do NOT initialize Firebase in the browser.
             *
             * The export endpoint is server-side. The authenticated Flask
             * session determines the facility and tenant database.
             */
            await loadExportCsrfToken();

            /*
             * Optional facility information.
             * Failure here must NOT block the export because it is only UI metadata.
             */
            try {
                const response = await fetch("/api/firebase-config", {
                    method: "GET",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Accept": "application/json"
                    }
                });

                if (response.ok) {
                    const data = await response.json().catch(() => ({}));

                    if (data.facility_name) {
                        elements.title.textContent =
                            `${data.facility_name} • Registry Export`;

                        elements.subtitle.textContent =
                            `Secure export of operational registry records for ${data.facility_name}.`;
                    }
                }
            } catch (_) {
                /*
                 * Do not fail export initialization because facility
                 * display metadata could not be loaded.
                 */
            }

            exportInitialized = true;

            if (window.lucide) {
                window.lucide.createIcons();
            }

        } catch (error) {
            exportInitialized = false;

            console.error("Export initialization failed:", error);

            setStatus(
                error.message || "Unable to initialize secure export.",
                "error"
            );
        }
    }

    function validateFilters() {
        const start = elements.startDate.value;
        const end = elements.endDate.value;

        if (start && end && start > end) {
            throw new Error(
                "ART Enrollment From cannot be later than ART Enrollment To."
            );
        }
    }

    function parseCsvRowCount(csvText) {
        if (!csvText) return 0;

        const lines = csvText
            .replace(/^\uFEFF/, "")
            .split(/\r?\n/)
            .filter(line => line.trim() !== "");

        /*
         * First line is the header.
         */
        return Math.max(lines.length - 1, 0);
    }

    function getFilenameFromResponse(response, scope) {
        const disposition =
            response.headers.get("Content-Disposition") || "";

        const match = disposition.match(
            /filename\*?=(?:UTF-8''|")?([^";]+)"?/i
        );

        if (match && match[1]) {
            try {
                return decodeURIComponent(match[1]);
            } catch (_) {
                return match[1];
            }
        }

        const date = new Date()
            .toISOString()
            .split("T")[0];

        return `PLHIV_${scope.toUpperCase()}_EXPORT_${date}.csv`;
    }

    async function executeRegistryCsvExtraction(scope) {
        if (exportInProgress) return;

        exportInProgress = true;
        setButtonsDisabled(true);
        clearStatus();

        const activeButton = scope === "active"
            ? elements.activeButton
            : elements.deletedButton;

        setButtonLoading(activeButton, true);

        try {
            validateFilters();

            if (!exportInitialized || !exportCsrfToken) {
                await initializeExportPage();
            }

            if (!exportCsrfToken) {
                throw new Error(
                    "Secure export could not be initialized."
                );
            }

            const payload = {
                scope: scope === "deleted" ? "deleted" : "active",
                date_start: elements.startDate.value || "",
                date_end: elements.endDate.value || "",
                vl_status: elements.vlStatus.value || "",
                retention_status: elements.retentionStatus.value || "",
                hide_pii: Boolean(elements.hidePii.checked)
            };

            setStatus(
                scope === "deleted"
                    ? "Preparing deleted-record export..."
                    : "Preparing active-record export...",
                "info"
            );

            const response = await fetch("/api/art/export", {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Accept": "text/csv",
                    "Content-Type": "application/json",
                    "X-CSRF-Token": exportCsrfToken
                },
                body: JSON.stringify(payload)
            });

            if (response.status === 401) {
                window.location.href = "/login";
                return;
            }

            if (response.status === 403) {
                const data = await response.json().catch(() => ({}));

                if (
                    data.error &&
                    data.error.toLowerCase().includes("csrf")
                ) {
                    /*
                     * Refresh the token once and retry.
                     */
                    exportCsrfToken = null;
                    await loadExportCsrfToken();

                    const retryResponse = await fetch(
                        "/api/art/export",
                        {
                            method: "POST",
                            credentials: "same-origin",
                            cache: "no-store",
                            headers: {
                                "Accept": "text/csv",
                                "Content-Type": "application/json",
                                "X-CSRF-Token": exportCsrfToken
                            },
                            body: JSON.stringify(payload)
                        }
                    );

                    if (!retryResponse.ok) {
                        const retryData =
                            await retryResponse.json().catch(() => ({}));

                        throw new Error(
                            retryData.error ||
                            "Secure ART export failed."
                        );
                    }

                    return await downloadCsv(
                        retryResponse,
                        scope
                    );
                }

                throw new Error(
                    data.error || "Export permission denied."
                );
            }

            if (!response.ok) {
                const contentType =
                    response.headers.get("content-type") || "";

                let message =
                    "Unable to generate ART export.";

                if (contentType.includes("application/json")) {
                    const data =
                        await response.json().catch(() => ({}));

                    message = data.error || message;
                } else {
                    const text =
                        await response.text().catch(() => "");

                    if (text) {
                        message = text;
                    }
                }

                throw new Error(message);
            }

            await downloadCsv(response, scope);

        } catch (error) {
            console.error("Secure ART export failure:", error);

            setStatus(
                error.message ||
                "Failed to generate the secure CSV export.",
                "error"
            );

            alert(
                `EXPORT ERROR:\n${
                    error.message ||
                    "Failed to generate the secure CSV export."
                }`
            );

        } finally {
            exportInProgress = false;
            setButtonsDisabled(false);
            setButtonLoading(activeButton, false);
        }
    }

    async function downloadCsv(response, scope) {
        const blob = await response.blob();

        if (!blob || blob.size === 0) {
            throw new Error(
                "The server returned an empty export."
            );
        }

        /*
         * Read a copy of the CSV so we can tell the user how many
         * data rows were actually returned.
         */
        let rowCount = 0;

        try {
            const csvText = await blob.text();
            rowCount = parseCsvRowCount(csvText);
        } catch (_) {
            rowCount = 0;
        }

        const filename =
            getFilenameFromResponse(response, scope);

        const blobUrl =
            URL.createObjectURL(blob);

        const anchor =
            document.createElement("a");

        anchor.href = blobUrl;
        anchor.download = filename;
        anchor.style.display = "none";

        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();

        setTimeout(() => {
            URL.revokeObjectURL(blobUrl);
        }, 1500);

        if (rowCount === 0) {
            setStatus(
                "CSV generated, but it contains the header only. No records matched the selected filters.",
                "error"
            );
        } else {
            setStatus(
                `${rowCount.toLocaleString()} record${rowCount === 1 ? "" : "s"} exported successfully.`,
                "success"
            );
        }
    }

    elements.hidePii.addEventListener("change", () => {
        elements.piiLabel.textContent =
            elements.hidePii.checked
                ? "PII Hidden"
                : "PII Visible";
    });

    elements.clearFilters.addEventListener("click", () => {
        elements.startDate.value = "";
        elements.endDate.value = "";
        elements.vlStatus.value = "";
        elements.retentionStatus.value = "";
        clearStatus();
    });

    window.executeRegistryCsvExtraction =
        executeRegistryCsvExtraction;

    initializeExportPage();

})();
