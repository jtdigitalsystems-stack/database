/**
 * DEPRECATED — direct browser-side clinical archival has been disabled.
 *
 * Clinical archival must be performed by the authenticated Flask API, which
 * enforces staff roles, CSRF, facility binding, archive snapshots and audit.
 * Do not restore direct Firestore writes from the browser.
 */
export async function executeArchivalPipeline() {
    throw new Error('Direct client-side archival is disabled. Use the authenticated Flask archive endpoint.');
}

export function openSecureDeleteModal() {
    throw new Error('This legacy modal is disabled. Use the archive workflow in the Client Database.');
}
