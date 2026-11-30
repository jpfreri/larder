# Larder 🥕

Larder is a cozy kitchen inventory app. Use it to:

- Log what's in your **pantry, fridge and freezer**, with quantities and **use-by dates**.
- Get recipe ideas from what you have, using built-in recipes or **Chef Claude**. Chef Claude always gives at least 3 dishes: a low-calorie one, a high-calorie one and a best-macros one.
- Count **calories** and macros for recipes and for the foods you have.
- Track **water intake** against a daily goal.

All amounts are in US kitchen measures (cups, tbsp, oz, lb, °F). The app keeps grams behind the scenes for the calorie math.

## Run it on your computer

1. Install **Node.js 22.9 or newer** from https://nodejs.org.
2. Open a terminal in this folder and run:
   ```
   npm install
   ```
3. Copy `.env.example` to a new file named `.env`. Then put your Anthropic API key after `ANTHROPIC_API_KEY=`. You can get a key at https://console.anthropic.com/ under Settings > API keys.
   - Without a key, everything except Chef Claude still works: the inventory, the built-in recipes, calories and water.
4. Start the app:
   ```
   npm start
   ```
5. Open **http://localhost:3000** in your browser.

Your data is saved in `data/larder.json`. This repo ships with about 70 mock inventory items in that file (pantry, fridge and freezer) so the app has realistic data to work with. Their ids start with `mock-`. If you delete `data/larder.json`, the app starts over with 15 example items, which **Remove examples** clears.

Never commit your `.env` file. It holds your API key and is already in `.gitignore`. Each person uses their own key.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The whole app: layout, design, food and calorie table, and built-in recipes |
| `server.js` | Serves the app, saves your data, and sends recipe requests to Claude |
| `package.json` | Lists the app's dependencies and the `npm start` command |
| `.env.example` | Template for your private `.env` file. Never share `.env` or put it online |
| `larder-design.css` | The original design file from Gemini. Its styles are already merged into `index.html` |
| `gemini-design-prompt.md` | The design brief that was given to Gemini |

## How it works

- **Front end:** a single `index.html` file with plain HTML, CSS and JavaScript. The same file runs in three places:
  - With the Node server, where it talks to the `/api/...` routes.
  - As a claude.ai Artifact, where it uses Claude's built-in storage.
  - Opened directly from disk, where it saves to the browser (localStorage).
- **Server API:**

  | Route | What it does |
  | --- | --- |
  | `GET /api/health` | Health check |
  | `GET /api/state` | Returns all saved data |
  | `POST /api/:list` | Adds an entry to a list |
  | `PATCH /api/:list/:id` | Changes an entry |
  | `DELETE /api/:list/:id` | Deletes an entry |
  | `PUT /api/prefs` | Saves preferences |
  | `POST /api/chef` | Asks Chef Claude for dishes |

  The lists are `items`, `log`, `saved` and `water`.
- **Chef Claude:** uses the Anthropic SDK with structured outputs (a Zod schema), so the recipes always come back in a shape the app can read. The app works out calories and macros itself, and assigns the Low calorie, High calorie and Best macros badges from those numbers.
- **Barcode scanning:** "Scan barcode" on the Inventory tab, or "Scan" on the Calories tab, reads a barcode or product QR code. You can point your camera at it, use a photo of it, or type the number. The server looks the product up in [Open Food Facts](https://world.openfoodfacts.org), a free food database. You get its calories, protein, carbs, fat, sugar, fiber and sodium, and then add it to your kitchen or log it as eaten. The camera scanner uses the browser's own barcode reader, or loads the [ZXing](https://github.com/zxing-js/library) library (Apache-2.0) when there isn't one.
  The route is `GET /api/barcode/:code`.
- **Voice assistant:** tap the round mic button to talk to Larder. Say things like "I used two tortillas and bought a block of cheddar". Larder updates your kitchen, and it asks out loud about anything you left out ("How much cheese did you get?"). You can also ask it questions ("What can I make for dinner?") or tell it what you ate or drank. Your speech is turned into text by the browser's speech recognition, which works in Chrome and Edge. Claude works out what to change through `POST /api/assistant`, and the browser reads the answers aloud.
- **Cook with voice:** open a recipe and tap "Cook with voice". Larder reads the ingredients and each step out loud. Say "next", "back", "repeat", "ingredients" or "start timer", or use the buttons and arrow keys. When a step mentions a time, a timer button appears.
- **Dish photos:** recipe photos come from [Wikimedia Commons](https://commons.wikimedia.org). Only freely licensed photos (Creative Commons or public domain) are used, and each one shows its photographer and license on the card. The built-in recipes use hand-picked photos. For Chef Claude's dishes, the app searches Commons for the dish name Chef Claude gives. If a photo can't load, for example when you're offline, the card shows an emoji that matches the dish.
- **Calories:** come from a built-in table of per-100 g values in the style of the USDA data.

## Credits

The app's ideas came from these open-source projects. No code was copied from them, so their licenses don't apply to this code:

- [OpenNutriTracker](https://github.com/simonoppowa/OpenNutriTracker): calorie and macro tracking.
- [Food-Pantry-Inventory](https://github.com/deadlyvices/Food-Pantry-Inventory): pantry inventory.
- [GitHub topic: recipe-generator](https://github.com/topics/recipe-generator): generating recipes from ingredients.
