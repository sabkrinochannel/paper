# Paper

Paper checks a research draft before you submit it. It works like a Turnitin-style similarity report, plus a writing editor, and it runs on your own device.

- **Similarity report.** Paper compares your draft with your own library of papers and, if you turn it on, with open sources (OpenAlex abstracts and Wikipedia). It shows a Similarity Index, a ranked source list with colours, and every matching passage. Quotes, the reference list and very short matches can be left out, like Turnitin's filters.
- **Fix each match.** For a matching passage you can quote it and add the citation, rewrite it in your own words with a live overlap meter, add only the citation, or exclude the source. Citations are written for you in APA style.
- **AI-style signal.** Paper flags sentences that read like generic machine text (very even sentence length, stock phrases, repeated openers). This is a writing signal only: it is not proof of anything, and the report says so.
- **Writing editor.** Paper suggests tracked edits (wordy phrases, filler, hedges, passive voice, long sentences, repeated words). It never touches citations, numbers, units, quotes or the reference list. You accept or reject each edit, and you can undo.
- **Check against your own references.** Turn on *Check against the references cited in this paper* and Paper reads your reference list (APA, Harvard, Vancouver, IEEE and similar), finds each cited work in OpenAlex by DOI or title, and compares your draft with its abstract, or with its full text when it is open access (Europe PMC, or an open-access PDF the publisher lets the app download). References it cannot match are listed so you can add their PDFs to your library.
- **See what was checked.** *Sources checked* in the report lists every document the score is based on, grouped as cited works, your library and online results, with authors, year, how much text was compared and its share of the score. Untick a source to leave it out, or download the list as a CSV.
- **Edit and re-check as you type.** Choose *Edit text* in the report to change the paper directly. The similarity index, AI-style signal and suggestions update about a third of a second after you stop typing, and a badge shows the change since the check. Undo takes you back.
- **Download the final paper.** *Download paper* saves the edited text as a Word document (.docx), a PDF or plain text, on every version of the app. Text in scripts the built-in PDF fonts cannot draw (for example Arabic or Chinese) opens the print dialog instead, where you choose Save as PDF.
- **Private by default.** Your drafts and library stay on your device. Only when you turn on the open-source search does Paper send about eight short phrases (12 words each) to OpenAlex and Wikipedia. The reference check sends only the DOIs or titles from your reference list.

## What Paper will not do

- It is not tuned to beat AI detectors, and it does not hide AI use. The editor improves clarity and keeps your meaning and citations; you approve every change.
- It cannot see Turnitin's private archive of student papers or paywalled publisher full text, so a Turnitin score can be higher than Paper's. Add the papers you cite to your library to close most of that gap.

## Apps

All versions run the same web core (`src/`, `web/`).

| Version | File | How to install |
|---|---|---|
| Web app | `paper-web-1.1.0.zip` | Unzip and open `index.html`, or host the folder on any static web host (it works offline as a PWA when hosted over https). |
| Windows | `Paper-1.1.0-win.zip` | Unzip anywhere and run `Paper.exe`. You can drag a `.txt` or `.md` file onto `Paper.exe` to check it. |
| Chrome extension | `paper-chrome-extension-1.1.0.zip` | Unzip, open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick the folder. Click the Paper icon to open it in the side panel, or select text on any page, right-click and choose **Check selection with Paper**. |
| Android | `Paper-1.1.0.apk` | Copy to the phone and open it. Android asks you to allow installs from that app once. Share text from any app to **Check with Paper**. |

**Not yet tested on real hardware.** The Windows app was built and checked on Linux (icon, version info, packaged files, and the same Electron shell running a full check). It has not been run on a Windows PC. The exe is not code-signed, so Windows SmartScreen will show a warning the first time ("More info", then "Run anyway"). The Android APK was built, signed and inspected, and its web core passed the same browser tests, but it has not been run on a phone or emulator.

## Build from source

Requirements: Node 20+.

```bash
npm install
npm test                 # engine unit tests
node test/export.test.mjs  # DOCX/PDF export and reference-list parsing
node scripts/build.mjs   # builds dist/web and copies it into desktop/, extension/ and android/
node test/e2e.mjs        # browser test of the built app (needs Playwright + Chrome)
```

- **Windows app:** `cd desktop && npm install && npx electron-builder --win zip --x64`. This cross-builds from Linux or macOS without Wine. `build/after-pack.mjs` stamps the icon and version into `Paper.exe` with resedit.
- **Chrome extension:** after `node scripts/build.mjs`, the `extension/` folder is ready to load or zip. `node test/extension-e2e.mjs` loads it in Chrome and tests the side panel and the right-click handoff.
- **Android:** `apt-get install aapt apksigner zipalign android-sdk-platform-23 dalvik-exchange`, then `bash android/build.sh`. No Gradle or Google SDK download is needed. The first build creates a signing key in `android/keystore/`. Keep that key and its password private and backed up: Android only installs updates signed with the same key. It is excluded from git.

## How the similarity score works

1. Text is split into words. Each run of 5 words is hashed, and winnowing keeps a small, position-stable set of fingerprints per document (the method behind MOSS).
2. Fingerprints that match a library document are seeds. Each seed is extended word by word in both directions, allowing up to 2 changed words in a row, so light paraphrase still counts.
3. Matches shorter than the minimum (8 words by default) are dropped. Each word in your draft is credited to at most one source, the highest-ranked one, so the Similarity Index never counts a word twice.
4. Similarity Index = matched words / countable words (words not in excluded quotes or references).

## Changes in 1.1.0

- Edit mode with a live similarity, AI-signal and suggestion count, and a change-since-check badge.
- Download the edited paper as .docx, .pdf or .txt (the Android app gained a binary save bridge for this).
- Sources checked list with include/exclude and CSV export.
- Check against the works cited in the paper's own reference list.

## Licences of the building blocks

pdf.js (Apache-2.0) reads PDFs, mammoth (BSD-2-Clause) reads .docx, jsPDF (MIT) writes PDFs (the .docx writer is Paper's own code), esbuild (MIT) bundles the code, Electron (MIT) runs the Windows app. The similarity, AI-signal and editor engines are original code written for Paper. No GPL code is shipped.
