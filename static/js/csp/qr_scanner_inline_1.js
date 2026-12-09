// Extracted from templates/qr_scanner.html; execution order preserved.

(() => {
  'use strict';
  let pairToken = null;
  let pollHandle = null;
  let csrfHeaders = null;
  const statusEl = document.getElementById('pairStatus');
  const qrEl = document.getElementById('pairQr');
  const newPairBtn = document.getElementById('newPair');

  function setStatus(message, kind) {
    statusEl.textContent = message;
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  async function getCsrfHeaders() {
    const [artResponse, prepResponse] = await Promise.all([
      fetch('/api/art/csrf-token', {credentials:'same-origin', cache:'no-store'}),
      fetch('/api/prep/csrf-token', {credentials:'same-origin', cache:'no-store'})
    ]);
    const [art, prep] = await Promise.all([artResponse.json(), prepResponse.json()]);
    if (!artResponse.ok || !prepResponse.ok || !art.success || !prep.success) {
      throw new Error('Your staff session could not be verified. Please sign in again.');
    }
    csrfHeaders = {
      'Content-Type':'application/json',
      'X-CSRF-Token':art.csrf_token,
      'X-CSRF-Token-Prep':prep.csrf_token
    };
    return csrfHeaders;
  }

  async function createPairing() {
    if (pollHandle) window.clearInterval(pollHandle);
    pairToken = null;
    qrEl.replaceChildren(document.createTextNode('Creating secure pairing…'));
    newPairBtn.disabled = true;
    setStatus('Creating secure scanner session…');
    try {
      const headers = await getCsrfHeaders();
      const response = await fetch('/api/qr/pairing/create', {
        method:'POST', credentials:'same-origin', cache:'no-store', headers
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || 'Unable to create pairing.');
      const url = new URL(payload.phone_url, window.location.origin);
      pairToken = url.hash.slice(1);
      if (!pairToken) throw new Error('The pairing token was not created.');
      qrEl.replaceChildren();
      const qrImage = document.createElement('img');
      qrImage.alt = 'Temporary phone pairing QR code';
      qrImage.width = 220;
      qrImage.height = 220;
      qrImage.src = payload.qr_data_uri;
      qrEl.appendChild(qrImage);
      setStatus('Waiting for your phone to scan the client QR…');
      newPairBtn.disabled = false;
      pollHandle = window.setInterval(pollPairing, 1500);
    } catch (error) {
      setStatus(error.message || 'Unable to start scanner.', 'err');
      qrEl.textContent = 'Pairing QR unavailable.';
      newPairBtn.disabled = false;
    }
  }

  async function pollPairing() {
    if (!pairToken) return;
    try {
      const response = await fetch('/api/qr/pairing/poll', {
        method:'POST', credentials:'same-origin', cache:'no-store',
        headers:csrfHeaders || await getCsrfHeaders(),
        body:JSON.stringify({pair_token:pairToken})
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 410) {
        window.clearInterval(pollHandle); pollHandle = null; pairToken = null;
        setStatus('Pairing expired. Generate a new QR code.', 'err');
        return;
      }
      if (!response.ok || !payload.success) throw new Error(payload.error || 'Scanner polling failed.');
      if (payload.status === 'completed') {
        window.clearInterval(pollHandle); pollHandle = null; pairToken = null;
        setStatus('Client matched successfully.', 'ok');
        document.getElementById('matchTitle').textContent = 'Unique client match found';
        document.getElementById('matchText').textContent = 'Opening the Unified Client Directory and highlighting the matched client…';
        window.dispatchEvent(new CustomEvent('unified-client-directory:select', {detail:{uic:payload.uic}}));
        document.getElementById('matchText').textContent = 'The matched client is highlighted below. Choose the ART or PrEP button to open the existing record.';
      }
    } catch (error) {
      setStatus(error.message || 'Unable to check scanner session.', 'err');
    }
  }

  newPairBtn.addEventListener('click', createPairing);
  document.addEventListener('DOMContentLoaded', createPairing, {once:true});
})();
