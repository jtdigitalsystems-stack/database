// Extracted from templates/qr_phone_scanner.html; execution order preserved.

(() => {
  'use strict';
  // The bearer token is carried in the QR URL fragment, which browsers do not
  // send to the web server. Remove it from the visible history immediately.
  const pairToken = String(window.location.hash || '').slice(1);
  window.history.replaceState(null, '', window.location.pathname);
  const connection = document.getElementById('connection');
  const feedback = document.getElementById('feedback');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  let stream = null;
  let scanning = false;
  let busy = false;
  let detector = null;

  if (!/^[A-Za-z0-9_-]{40,64}$/.test(pairToken)) {
    connection.textContent = 'Invalid or expired pairing. Scan a fresh pairing QR from the staff laptop.';
    return;
  }
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') {
    connection.textContent = 'A secure HTTPS connection is required for camera access.';
    return;
  }
  connection.textContent = 'Pairing token received. Ready to scan.';
  startBtn.disabled = false;

  async function onScan(decodedText) {
    if (busy) return;
    const cipher = String(decodedText || '').trim();
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(cipher)) {
      feedback.textContent = 'This QR format is not recognized.';
      return;
    }
    busy = true;
    startBtn.disabled = true;
    feedback.textContent = 'Checking QR with the secure client directory…';
    try {
      const response = await fetch('/api/qr/scan/submit', {
        method:'POST', credentials:'omit', cache:'no-store',
        headers:{'Content-Type':'application/json','Accept':'application/json'},
        body:JSON.stringify({pair_token:pairToken, cipher})
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || 'QR could not be matched.');
      feedback.textContent = 'Client matched. You can return to the staff laptop now.';
      connection.textContent = 'Scan completed. This pairing is now closed.';
      if (scanner && scanner.isScanning) await scanner.stop();
      stopBtn.hidden = true;
    } catch (error) {
      feedback.textContent = error.message || 'Unable to process this QR code.';
      busy = false;
      startBtn.disabled = false;
    }
  }

  async function scanLoop() {
    if (!scanning || busy || !detector) return;
    const video = document.getElementById('camera');
    try {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        const results = await detector.detect(video);
        if (results.length) {
          await onScan(results[0].rawValue);
          return;
        }
      }
    } catch (_) {
      // Ignore transient frame decode errors; continue scanning.
    }
    if (scanning && !busy) window.setTimeout(scanLoop, 180);
  }

  async function startCamera() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
      feedback.textContent = 'This browser does not support the built-in QR scanner. Please open the pairing link in an up-to-date Chrome browser on Android.';
      return;
    }
    try {
      const formats = await BarcodeDetector.getSupportedFormats();
      if (!formats.includes('qr_code')) throw new Error('QR scanning is not supported by this browser.');
      detector = new BarcodeDetector({formats:['qr_code']});
      stream = await navigator.mediaDevices.getUserMedia({
        audio:false,
        video:{facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:720}}
      });
      const video = document.getElementById('camera');
      video.srcObject = stream;
      await video.play();
      scanning = true;
      startBtn.hidden = true;
      stopBtn.hidden = false;
      feedback.textContent = 'Camera active. Aim at the client QR code.';
      scanLoop();
    } catch (error) {
      feedback.textContent = 'Unable to start camera: ' + (error.message || error);
      stopCamera();
    }
  }

  async function stopCamera() {
    scanning = false;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    const video = document.getElementById('camera');
    if (video) video.srcObject = null;
    startBtn.hidden = false;
    startBtn.disabled = busy;
    stopBtn.hidden = true;
  }
  startBtn.addEventListener('click', startCamera);
  stopBtn.addEventListener('click', stopCamera);
})();
