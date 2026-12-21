# Peptide Tracker

A phone app for a peptide tracking Google Sheet. The sheet stays the only copy of the data: the app reads from it and writes to it.

- `public/` is the app (plain HTML, CSS and JavaScript, no build step).
- `apps-script/Code.gs` runs inside the Google Sheet and is what the app talks to.
- `dev/` is a local preview and the tests. It uses invented data only.

No health data and no sheet ID live in this repository.

## Set up (about 5 minutes, on a laptop)

1. Open the Google Sheet.
2. Click **Extensions > Apps Script**.
3. Delete whatever is in the editor and paste in all of `apps-script/Code.gs`.
4. Click **Save**. (`PT_APP_URL` near the top is the address the app is hosted at. Change it only if the app moves.)
5. Click **Deploy > New deployment**. Pick type **Web app**.
6. Set **Execute as: Me** and **Who has access: Anyone**. Click **Deploy** and approve the Google permission prompt.
7. Copy the **Web app URL** (it ends in `/exec`).
8. Reload the Google Sheet. A new menu **Peptide App** appears.
9. Click **Peptide App > Connect my phone**, paste the URL from step 7 and click **Save**.
10. Scan the QR code with the iPhone camera. The app opens in Safari, already connected.
11. In Safari tap **Share > Add to Home Screen**, then open the app from the home screen.

"Anyone" in step 6 means anyone *who has the secret key*. The key is made by the sheet, sits inside the link from step 9, and every request without it is refused. **Peptide App > Make a new app key** replaces it and disconnects every phone.

If **Connect my phone** hangs on "Running script" and no window opens: try the sheet in a private window signed in to one Google account. If that does not help, paste the Web app URL between the quotes of `PT_WEBAPP_URL` near the top of `Code.gs`, save, pick `ptPrintLink` in the editor toolbar, click **Run**, and open the link from the Execution log on the phone.

After changing `Code.gs` later: **Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy**. The URL stays the same.

## How the sheet is read

- Every tab with a header row that has `Date` and `Taken?` is a peptide. Add a tab with the same header row and it shows up in the app.
- Columns are found by their header name, so the order can differ per tab.
- One row is one day. If a day is missing at the bottom of a tab, the app adds rows up to it with the same date formulas.
- Cells that hold a formula (Units, Syringe) are left alone unless the app sends a different value.
- A dose logged after midnight counts for the night before. The cutoff hour (5 AM by default) is in the app's settings.

## Scale weight (Renpho, through Apple Health)

Renpho has no public API, so the weight goes Renpho > Apple Health > iOS Shortcut > sheet.

1. In the Renpho app, turn on **Apple Health** sync for weight.
2. Open the **Shortcuts** app > **Automation** > **+** > **App** > pick **Renpho** > **Is Closed** > **Run Immediately**.
3. Add the action **Find Health Samples**: type **Weight**, sort by **Start Date**, **Latest First**, limit **1**.
4. Add the action **Get Contents of URL**:
   - URL: the Web app URL. In the app: **Settings > Scale shortcut > Copy the web app URL**.
   - Method: **POST**
   - Request Body: **JSON** with four fields:
     - `key` (Text): the app key. In the app: **Settings > Scale shortcut > Copy the key**.
     - `action` (Text): `weight`
     - `lbs` (Text): the **Health Samples** variable from the previous action, set to **Value**
     - `date` (Text): the same variable, set to **Start Date** with the custom format `yyyy-MM-dd`
5. Weigh yourself, open and close Renpho once, and check the Weight cell for today.

The `date` field puts each reading on the day it was taken, so a reading that reaches Apple Health late never lands on the wrong day. The weight is only filled in when that day's Weight cell is empty, so a number typed by hand is never replaced. Add a field `mode` = `overwrite` to change that. Use `kg` instead of `lbs` if the scale is set to kilograms.

## Hosting

The app is the `public/` folder served as static files. `vercel.json` adds the security headers. It runs at `https://peptide-tracker-dun.vercel.app/`. Vercel is not linked to this repository, so a push does not update the site by itself: redeploy from Vercel, or install Vercel's GitHub integration to make pushes deploy.

## Run it locally

```bash
node dev/server.js
```

That serves the app with a fake sheet and prints a link that connects it. Tests:

```bash
node dev/test-backend.js
```

```bash
node dev/e2e.js
```

The first one runs `Code.gs` against a fake spreadsheet. The second one clicks through the app in a phone-sized browser (needs Playwright).
