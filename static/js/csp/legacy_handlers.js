/* CSP-safe delegated event handlers (replace former inline HTML attributes). */
(() => {
  const events = ["click", "input", "change", "submit", "blur"];
  const dispatch = (evt, el, key) => {
    switch (key) {
      case "b95257730db0": { document
                            .getElementById('mobile-navbar-drawer')
                            .classList.toggle('hidden'); break; }
      case "212ed18b40c7": { executeRegistryCsvExtraction('active'); break; }
      case "179d1a2d0379": { executeRegistryCsvExtraction('deleted'); break; }
      case "51435a479c1b": { autoDetectFacilityByEmail(el.value); break; }
      case "b44a10c3d010": { window.location.href='/howto'; break; }
      case "6310b7817ac1": { alert('Opening FAQs...'); break; }
      case "8973608603ee": { window.location.href='/support'; break; }
      case "72992b9a59e3": { window.location.href='/art-import'; break; }
      case "83d57512a0c9": { window.closeClientModal(); break; }
      case "fd28086c7596": { window.generateClientQrLabelFromProfile(); break; }
      case "5863e2805781": { evt.preventDefault();; break; }
      case "190f6cc40da3": { window.runAutomatedUicBirthdayExtractor(el.value); break; }
      case "6d406fe42eca": { window.handleBdayInput(el.value); break; }
      case "1797d527bf3e": { el.value = el.value.replace(/[^0-9]/g, ''); break; }
      case "727c346ff701": { window.toggleConditionalFields(); break; }
      case "19182ea8b793": { window.handleOutcomeTick('Deceased', el.checked); break; }
      case "2875bd54399b": { window.handleOutcomeTick('Trans-out', el.checked); break; }
      case "51b526db3c90": { window.calculateTOT(el.value, document.getElementById('input-art-date').value); break; }
      case "284eda23720a": { window.toggleOIContainer(); break; }
      case "26892f383c86": { window.addOIField(); break; }
      case "fdb604ca82a1": { window.calculateTOT(document.getElementById('input-t0-date').value, el.value); break; }
      case "e2de1496cabb": { window.toggleProphylaxisFields('ipt'); break; }
      case "83a11de1a9a6": { window.toggleProphylaxisFields('cpt'); break; }
      case "15c8527ecf6f": { window.toggleTbFields(); break; }
      case "199fc3f028b2": { window.toggleConfirmatoryFields(); break; }
      case "87c796790400": { window.addCD4Field(); break; }
      case "5988c4a5d904": { window.addVLField(); break; }
      case "fa492ed7fec1": { window.calculateRefillDates(); break; }
      case "a3fc7d04f113": { window.calculateRefillDates(); break; }
      case "e7c799e49b6e": { document.getElementById('refill-history-body').classList.toggle('hidden'); break; }
      case "6e864b489d91": { window.closeArtDeleteModal(); break; }
      case "7d45e1a8ba90": { window.executeArtDelete(); break; }
      case "c39b0cb79e77": { clearFacilityForm(); break; }
      case "ae19cb57d7bc": { formatFirebaseConfigInput(); break; }
      case "d6b4af346904": { deleteFacilityNode(); break; }
      case "014980c80a6f": { saveFacilityNode(); break; }
      case "ea8ad01b4796": { evt.preventDefault(); saveUserAccount();; break; }
      case "af214f7272dd": { clearUserForm(); break; }
      case "e2d87b4b7b3c": { printSlidesAsPDF(); break; }
      case "4c949050b173": { calculateProfileAge(el.value); break; }
      case "d92abfaf5c70": { saveProfileChanges(); break; }
      case "1b89ba8aac94": { previewMissingTenantProfiles(); break; }
      case "3d2497a4b21e": { toggleUploadAccordion(); break; }
      case "06e3e284d1a9": { autoMatchDropdowns(); break; }
      case "2c3d9cab2c1f": { resetMapperWorkspace(); break; }
      case "d07cd02924f2": { generateDataPreview(); break; }
      case "04af3bcaf97a": { executeBatchMigration(); break; }
      case "59b86a518500": { closePreviewModal(); break; }
      case "49b75c6d188c": { evt.preventDefault(); saveFacilityUser();; break; }
      case "14aab4f2912d": { closeFacilityDeleteModal(); break; }
      case "ca52c19873d6": { executeFacilityDelete(); break; }
      case "b5a6e5319d2b": { document.getElementById('${entryId}').remove(); break; }
      case "85877423c463": { document.getElementById('${rowId}').remove(); break; }
      case "0d2266b7bd2a": { window.calculateCcr(); break; }
      case "3bca63daaaeb": { window.handleDosageChange(el.value); break; }
      case "b4a2833cfc7d": { window.toggleRegimenOtherField(el.value); break; }
      case "298e9289d1cb": { window.calculateCcr(); break; }
      case "955e3fdb7f67": { window.addSTIField(); break; }
      case "d29973f42c61": { window.toggleGahtFields(); break; }
      default: return;
    }
  };
  for (const type of events) {
    document.addEventListener(type, (evt) => {
      const el = evt.target instanceof Element
        ? evt.target.closest(`[data-csp-${type}]`) : null;
      if (!el) return;
      dispatch(evt, el, el.getAttribute(`data-csp-${type}`));
    }, type === "blur");
  }
  document.addEventListener("click", (evt) => {
    const el = evt.target instanceof Element ? evt.target.closest("[data-csp-nav]") : null;
    if (el) window.location.assign(el.getAttribute("data-csp-nav"));
  });
})();
