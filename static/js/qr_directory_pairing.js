(() => {
    'use strict';

    if (window.__qrDirectoryPairingLoaded) return;
    window.__qrDirectoryPairingLoaded = true;

    const els = {};
    let pairToken = null;       // Kept in memory only; never persisted.
    let expiresAt = 0;
    let pollTimer = null;
    let countdownTimer = null;
    let polling = false;
    let creating = false;

    function byId(id) { return document.getElementById(id); }

    function setStatus(message, tone = 'muted') {
        const node = byId('qr-pair-status');
        if (!node) return;
        node.textContent = message;
        node.className = 'mt-3 text-xs leading-relaxed ' + ({
            success: 'text-emerald-700',
            error: 'text-rose-700',
            muted: 'text-slate-500',
            warning: 'text-amber-700'
        }[tone] || 'text-slate-500');
    }

    function stopTimers() {
        if (pollTimer) window.clearInterval(pollTimer);
        if (countdownTimer) window.clearInterval(countdownTimer);
        pollTimer = null;
        countdownTimer = null;
        polling = false;
    }

    function hideQr() {
        const wrap = byId('qr-pair-image-wrap');
        const image = byId('qr-pair-image');
        const placeholder = byId('qr-pair-placeholder');
        if (wrap) wrap.classList.add('hidden');
        if (placeholder) placeholder.classList.remove('hidden');
        if (image) image.removeAttribute('src');
    }

    function setCreateButtonReady(ready, label) {
        const button = byId('qr-pair-create');
        if (!button) return;
        button.disabled = !ready;
        if (label) button.textContent = label;
    }

    async function getDualCsrfHeaders() {
        const [artResponse, prepResponse] = await Promise.all([
            fetch('/api/art/csrf-token', {
                credentials: 'same-origin', cache: 'no-store',
                headers: { 'Accept': 'application/json' }
            }),
            fetch('/api/prep/csrf-token', {
                credentials: 'same-origin', cache: 'no-store',
                headers: { 'Accept': 'application/json' }
            })
        ]);

        const [art, prep] = await Promise.all([
            artResponse.json().catch(() => ({})),
            prepResponse.json().catch(() => ({}))
        ]);

        if (!artResponse.ok || !prepResponse.ok ||
            !art.success || !prep.success ||
            !art.csrf_token || !prep.csrf_token) {
            throw new Error('ART and PrEP authorization could not be verified. Please sign in again.');
        }

        return {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-CSRF-Token': art.csrf_token,
            'X-CSRF-Token-Prep': prep.csrf_token
        };
    }

    async function createPairing() {
        if (creating) return;
        creating = true;
        stopTimers();
        pairToken = null;
        hideQr();

        const button = byId('qr-pair-create');
        if (button) {
            button.disabled = true;
            button.textContent = 'Creating secure pairing…';
        }
        setStatus('Creating a short-lived scanner session…');

        try {
            const headers = await getDualCsrfHeaders();
            const response = await fetch('/api/qr/pairing/create', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers,
                body: JSON.stringify({})
            });
            const data = await response.json().catch(() => ({}));

            if (!response.ok || data.success !== true ||
                typeof data.phone_url !== 'string' ||
                typeof data.qr_data_uri !== 'string') {
                throw new Error(data.error || `Pairing creation failed (HTTP ${response.status}).`);
            }

            const phoneUrl = new URL(data.phone_url, window.location.origin);
            if (phoneUrl.origin !== window.location.origin ||
                phoneUrl.pathname !== '/qr-scan/phone') {
                throw new Error('The server returned an invalid scanner link.');
            }

            const token = phoneUrl.hash.replace(/^#/, '');
            if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
                throw new Error('The scanner pairing token is invalid.');
            }
            if (!data.qr_data_uri.startsWith('data:image/svg+xml;base64,') ||
                data.qr_data_uri.length > 150000) {
                throw new Error('The server returned an invalid pairing QR image.');
            }

            pairToken = token;
            const image = byId('qr-pair-image');
            const wrap = byId('qr-pair-image-wrap');
            if (image) {
                image.src = data.qr_data_uri;
                image.alt = 'Temporary phone scanner pairing QR code';
            }
            if (wrap) wrap.classList.remove('hidden');
            const placeholder = byId('qr-pair-placeholder');
            if (placeholder) placeholder.classList.add('hidden');

            const ttl = Math.max(1, Math.min(600, Number(data.expires_in) || 300));
            expiresAt = Date.now() + ttl * 1000;
            const countdown = byId('qr-pair-countdown');
            if (countdown) countdown.textContent = formatRemaining(ttl);
            setStatus('Waiting for the authorized phone to connect and scan a client QR.', 'success');

            countdownTimer = window.setInterval(updateCountdown, 1000);
            pollTimer = window.setInterval(pollPairing, 1800);
            updateCountdown();
            pollPairing();
        } catch (error) {
            pairToken = null;
            hideQr();
            setStatus(error.message || 'Unable to create a scanner session.', 'error');
        } finally {
            creating = false;
            if (button) {
                button.disabled = Boolean(pairToken);
                button.textContent = pairToken
                    ? 'Pairing active — waiting for scan'
                    : 'Create pairing QR';
            }
        }
    }

    function formatRemaining(seconds) {
        const safe = Math.max(0, Math.floor(seconds));
        const minutes = Math.floor(safe / 60);
        const remainder = safe % 60;
        return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
    }

    function updateCountdown() {
        if (!pairToken) return;
        const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
        const countdown = byId('qr-pair-countdown');
        if (countdown) countdown.textContent = formatRemaining(remaining);
        if (remaining <= 0) {
            stopTimers();
            pairToken = null;
            hideQr();
            setStatus('This pairing QR has expired. Create a new one to continue.', 'warning');
            setCreateButtonReady(true, 'Create new pairing');
        }
    }

    async function pollPairing() {
        if (!pairToken || polling) return;
        if (Date.now() >= expiresAt) {
            updateCountdown();
            return;
        }
        polling = true;

        try {
            const headers = await getDualCsrfHeaders();
            const response = await fetch('/api/qr/pairing/poll', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers,
                body: JSON.stringify({ pair_token: pairToken })
            });
            const data = await response.json().catch(() => ({}));

            if (!response.ok || data.success !== true) {
                if ([401, 403, 410].includes(response.status)) {
                    stopTimers();
                    pairToken = null;
                    hideQr();
                    setStatus(data.error || 'Scanner session is no longer available. Create a new pairing.', 'warning');
                    setCreateButtonReady(true, 'Create new pairing');
                } else {
                    setStatus(data.error || 'Unable to check scanner status. Retrying…', 'warning');
                }
                return;
            }

            if (data.status !== 'completed') return;

            const matchedUic = String(data.uic || '').trim().toUpperCase();
            if (!/^[A-Z0-9._:-]{1,64}$/.test(matchedUic)) {
                throw new Error('The scanner returned an invalid client match.');
            }

            const programs = Array.isArray(data.programs)
                ? data.programs.filter(value => value === 'ART' || value === 'PREP')
                : [];

            stopTimers();
            pairToken = null;
            hideQr();

            const lastScan = byId('qr-pair-last-scan');
            if (lastScan) {
                lastScan.textContent = programs.length
                    ? `Matched client · ${programs.join(' + ')}`
                    : 'Matched client';
                lastScan.classList.remove('hidden');
            }

            const countdown = byId('qr-pair-countdown');
            if (countdown) countdown.textContent = 'Completed';
            setStatus('Client matched. The directory is locating the authorized record.', 'success');

            if (window.UnifiedClientDirectory &&
                typeof window.UnifiedClientDirectory.selectByUic === 'function') {
                await window.UnifiedClientDirectory.selectByUic(matchedUic);
            } else {
                window.dispatchEvent(new CustomEvent('unified-client-directory:select', {
                    detail: { uic: matchedUic }
                }));
            }

            setCreateButtonReady(true, 'Create new pairing');
        } catch (error) {
            setStatus(error.message || 'Scanner status check failed. Retrying…', 'warning');
        } finally {
            polling = false;
        }
    }

    function initialize() {
        const button = byId('qr-pair-create');
        if (!button) return;
        button.addEventListener('click', createPairing);

        const lastScan = byId('qr-pair-last-scan');
        if (lastScan) lastScan.classList.add('hidden');

        window.addEventListener('pagehide', stopTimers, { once: true });
        setStatus('No phone is paired. Create a temporary pairing QR to begin.');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})();
