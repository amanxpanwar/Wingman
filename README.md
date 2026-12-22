# Wingman

A Chrome extension + local dashboard that tracks who you asked for a referral, grouped by company.

1. Start the server: `node server/server.js` → dashboard at http://localhost:4545 (data in `server/tracker.db`).
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → pick the `extension/` folder.
3. On a job page, click the extension icon → **Save job & make active**.
4. On LinkedIn, click **Connect** on people at that company → saved as `requested` under that company.
5. On any profile, use the bottom-right panel to save someone you didn't click Connect on (e.g. already connected).
6. Open My Network → Connections now and then → tracked people flip to `connected`.
7. Import your old sheet: Excel → Save As CSV → dashboard **Import sheet CSV**.

If the server is off, clicks are queued in the extension and sync within a minute of it coming back.
When LinkedIn changes its page markup, fix the `SEL` block at the top of `extension/content.js`.
Self-check: `node test.js`.
