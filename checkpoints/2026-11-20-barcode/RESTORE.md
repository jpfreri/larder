# Larder checkpoint: 2026-11-20 (barcode scanning)

This folder is a saved copy of Larder from November 20, 2026, after barcode scanning was added. It includes:
- the olive and gold design, with dish photos
- barcode and QR scanning with Open Food Facts nutrition
- your kitchen data at that moment, in `data/larder.json`

It does **not** include your `.env` file (your API key) or `node_modules`. Both stay where they are in the Recipe folder.

## How to go back to this version

1. Stop Larder by closing its command window.
2. Copy every file in this folder into the main Recipe folder, and replace the files there.
   - Skip `data/larder.json` if you want to keep the food you've logged since the checkpoint. Copy it too if you want your kitchen exactly as it was.
   - Don't copy `RESTORE.md`.
3. In the Recipe folder, run `npm install`, then `npm start`.

Or just ask Claude to "restore the 2026-11-20 checkpoint".
