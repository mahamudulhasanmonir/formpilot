# FormPilot – Smart Form Autofill

Save your details once into **profiles** (Government Job, Non-Government Job, Education, Other) and autofill any web form with one click. Everything is stored **locally in your browser** (`chrome.storage.local`). Nothing is sent anywhere.

## Install (Chrome / Edge / Brave)
1. Unzip `formpilot.zip` into a folder you will keep (do not delete it afterwards).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `formpilot` folder.
4. Pin the extension (puzzle icon → pin FormPilot).

## How to use
**Capture (first time on a form)**
1. Open the form, click the FormPilot icon, switch on **Enable on this site**.
2. Fill the form by hand as usual. A small FormPilot bar appears at the bottom-right.
3. Press the site's **Submit** (or the bar's **Save**). FormPilot asks: *Save this form's data?* Pick a profile (or create a new one) and press **Save data**.
   - If the page reloads after submit, the prompt reappears on the next page (within 15 minutes), or use the popup banner **Review & save**.

**Autofill (next time)**
- Open the form → icon → **Fill this form**, or press **Alt+Shift+F**, or use the bar's **Fill** button.
- Fields are matched by section + label (so "District" under *Present Address* and *Permanent Address* stay separate). Dropdowns that load after another dropdown (district → upazila) and sections unlocked by an "If Applicable" tick are handled automatically.

**Profiles**: icon → **Manage profiles**. Create, rename, duplicate, delete, edit any saved value, add fields manually, search.

**Export / Import**: top of the Manage page (or **Export backup** in the popup). Exports a `.json` file. Import supports **Merge** (keeps existing data) or **Replace**. Export a single profile with **Export profile**.

## What it deliberately does NOT save or tick
Password fields, captcha / verification-code / OTP fields, card numbers, and "I declare / I agree" checkboxes. You tick the declaration yourself.

## Shortcuts
| Action | Shortcut |
|---|---|
| Fill form | Alt+Shift+F |
| Save form | Alt+Shift+S |
Change them at `chrome://extensions/shortcuts`.

## Privacy & security notes
- Data lives in the browser profile in plain text (like Chrome's own autofill data without a lock). Anyone with access to your unlocked browser can read it.
- Exported JSON files contain the same details in plain text. Store them safely and delete them when done.
- The extension runs a small script on web pages but only acts on sites you enabled (or when you press Fill/Save).

## Files
`manifest.json` · `common.js` (storage, import/export) · `content.js` (detect/capture/fill/prompt) · `background.js` (shortcuts) · `popup.*` · `options.*` · `ui.css` · `icons/`
