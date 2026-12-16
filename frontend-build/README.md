# Frontend asset build

The app no longer loads anything from third-party CDNs. These assets are self-hosted:

| Asset | Location | Source / version |
|---|---|---|
| Tailwind CSS (compiled) | `static/css/tailwind.css` | tailwindcss 3.4.17 |
| Firebase Web SDK (app + auth) | `static/vendor/firebase/` | firebase 10.12.0 (esbuild bundle) |
| Lucide icons | `static/vendor/lucide/` | lucide 0.462.0 |
| QRCode.js | `static/vendor/qrcodejs/` | qrcodejs 1.0.0 |
| SheetJS | `static/vendor/xlsx/` | xlsx 0.18.5 (Apache-2.0) |

Rebuild after adding/changing Tailwind classes in templates or JS:

    cd frontend-build
    npm install
    npm run build

`static/vendor/firebase/firebase-app.js` and `firebase-auth.js` share one chunk so the SDK keeps a single app registry. Do not replace them with separately bundled files.
