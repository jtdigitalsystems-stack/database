// Extracted from templates/howto.html; execution order preserved.

        function printSlidesAsPDF() {
            const slidesPubUrl = "https://docs.google.com/presentation/d/e/2PACX-1vRaf8doPI6o3umSp24aLiUKord9tdJfOk56JDiUI0T673VFWvDmUwFH2i5e7AAvcr_xQ64TKdnYLfPz/pub?start=false&loop=false";
            
            const printWin = window.open(slidesPubUrl, '_blank');
            if (printWin) {
                printWin.focus();
            } else {
                alert("POPUP BLOCKED: Please enable browser popups to open the printable slide deck.");
            }
        }
    