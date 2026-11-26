# Company profile PDF

The ERP **Website CMS → Company profile** button builds this PDF from the **published** CMS content.

- First download after a publish regenerates the PDF (needs Chrome or Edge on the API server).
- Later downloads reuse the cached PDF until the next CMS publish.
- Publishing website content also starts a background rebuild.

Optional env (backend `.env`):

- `COMPANY_PROFILE_SCRIPT` — path to `website/scripts/build-company-profile.mjs`
- `WEBSITE_PUBLIC_DIR` — path to `website/public` (logos + award images)
- `CHROME_PATH` — Chrome/Edge executable if not in the default location
