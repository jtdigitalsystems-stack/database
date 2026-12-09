// Extracted from templates/upload.html; execution order preserved.

      (async function loadFacilityLabel() {
        try {
          const response = await fetch('/api/firebase-config', {
            method: 'GET', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Accept': 'application/json' }
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok || !data.success) {
            throw new Error(data.error || `Facility session unavailable (HTTP ${response.status}).`);
          }
          const name = data.facility_name || data.facility_id || 'Authenticated facility';
          document.getElementById('node-upload-title').innerText = `${name} • Data Migration & Mapper`;
          document.getElementById('target-node-badge').innerText = `Node: ${name}`;
        } catch (error) {
          console.error('Facility label initialization failed:', error);
          document.getElementById('target-node-badge').innerText = 'Node: Session verification required';
        }
        if (window.lucide) window.lucide.createIcons();
      })();
    