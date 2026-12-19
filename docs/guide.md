# Readify listening guide

[Download Readify.zip](https://github.com/Nomadcxx/readify/releases/latest/download/Readify.zip) · [Installation](../README.md#installation) · [Voices](#voices) · [PDFs](#pdfs) · [Privacy and costs](#privacy-and-costs)

## Voices

Open the extension from the toolbar and click the gear. Choose a **Default TTS Provider**, fill in its settings and click **Save Changes**.

| Provider | Setup |
| --- | --- |
| Browser Web Speech (Free) | Pick a voice from your browser or operating system. If you hear nothing, check for installed speech voices in your system settings. |
| Speechify AI (default) | Enter your developer API key. Click **Test Connection**, then **Refresh Voices**. The defaults are Harper (`harper_32`), `simba-3.5` and `en-US`. Check **Language Pinning** for other languages. |
| ElevenLabs | Enter your API key, voice ID and model. Click **Test** to check access to the voice list. |
| OpenAI / Local TTS | Enter a base URL, model and voice. Add a key if your server requires one. If it has no voice list, enter the voice IDs in **Voice Presets**, separated by commas. |

For an OpenAI-compatible server, enter the URL up to and including `/v1`, such as `http://127.0.0.1:8004/v1` or `https://api.openai.com/v1`. The extension appends `/audio/speech`. Click **Test** to request access to the host. Try a short passage to verify playback. A configured endpoint can pass the settings check without producing audio.

### Change voices while listening

Click the voice name in the floating player. Choose a provider, then click a voice to restart the current passage in that voice. Click the star to find it later under **Saved**.

If a Speechify voice is missing, switch from **Featured** to **All**, clear the language filter and check the model. Changing models can select a different voice if the current one doesn't support the new model.

## Web pages

- **Start partway through an article.** Hover over a paragraph and click the play button in the margin. Playback continues from that paragraph.
- **Hear a short excerpt.** Select the text and click **Listen**. The selection shortcut falls back to the full page if the selection is empty or unreadable.
- **Keep your place.** Scroll to inspect another part of the page. Click **Follow Reading** to return to the spoken text.
- **Skip distractions.** Click the gear on the floating player to skip citations, URLs or code blocks. Use **Re-scan** after the page changes. During playback or a pause, this restarts reading from the top.

If the player doesn't appear, reload the tab and check the extension's site access. Chromium blocks extensions on internal pages and the Chrome Web Store. Under **Disabled Domains**, enter one exact hostname per line to hide hover and selection controls. Add subdomains separately. You can still start playback from the toolbar.

## PDFs

Open **PDF Reader** in the toolbar popup. Drop a file into the viewer or click **Open Local PDF**. Choose **Listen from Start** or click a paragraph to start there.

For web addresses ending in `.pdf`, open the PDF in the browser and choose **Open this PDF in Readify**. If the viewer asks for access, grant it for that site or download the PDF and open it from disk.

Try selecting a line of text if a PDF won't play. Image-only scans need optical character recognition (OCR) before you can listen.

## Privacy and costs

**Check the provider before reading private text.** With a network provider, you send passages of text to its speech endpoint, including text from local PDFs. You can use a trusted local server instead. Some browser voices also use online services. Check the voice on your device before relying on offline playback.

The player requests up to two passages ahead. Your provider may charge for them even if you stop early. Check your provider's dashboard for actual usage. The default warning appears above 50,000 remaining characters for pages and PDFs. Selected text bypasses that warning.

| Browser storage | Contents |
| --- | --- |
| Local extension storage | Settings, API keys and voice catalogs. Anyone with access to your browser profile may be able to read them. |
| Session storage | Text for the reading session, page title, URL and playback position. Press **Stop** to discard the queued text. |
| IndexedDB | Audio and timing data, which can include spoken words. Stop playback and click **Clear** next to **Audio Cache** in settings to remove them. |

The extension runs on HTTP and HTTPS pages to show reading controls and highlight text. It uses tab access to route playback and detect PDFs, and an offscreen document to play audio while you switch tabs. Voice lists, avatars and previews can contact provider servers before playback.

### Import and export

**Export** leaves the API key fields blank. Importing that file clears existing keys. Check the endpoints and disabled domains before sharing a file. Import settings only from a source you trust, since an import can change where you send text and credentials.

If you keep keys in an environment file, you can create a private import file from the project directory.

```sh
ENV_FILE="$HOME/.env" pnpm dev:export-settings
```

The helper reads `SPEECHIFY_API_KEY` and `ELEVENLABS_API_KEY` and writes **plaintext keys** to `.local-secrets/settings.json`. It overwrites the previous bundle. Use **Import Settings JSON** in settings, then remove the bundle when you no longer need it. Keep it out of commits, screenshots and bug reports.
