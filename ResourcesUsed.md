# Resources used

December 2, 2026

This file lists the AI tools, services, libraries, and other resources used to build Larder. It was written from `server.js`, `index.html`, `package.json`, `package-lock.json`, `README.md`, `.env.example`, and `gemini-design-prompt.md`. Nothing from `.env` is included. Items marked **(verify)** are not stated outright in those files.

## 1. Project overview

Larder is a home kitchen app for the food in the pantry, fridge, and freezer, with quantities and use-by dates. Each person signs in to their own kitchen. An admin account can see who has signed up. Chef Claude generates recipes from that inventory, and the Shopping List collects ingredients those recipes need that are not already on hand. The same app tracks calories and macros, water intake, and barcode lookup so a package can be added to the kitchen or logged as eaten. The page also has Planner, Profile, and Stats tabs. Planner holds a weekly meal plan. Profile stores diet and allergies. Stats compares food used with food thrown out.

## 2. AI tools used to build the project

These are the tools used while making the project, not the model the running app calls.

| Tool | Type | Used for | Link |
| --- | --- | --- | --- |
| Claude (Anthropic), through Claude Code / claude.ai projects | AI assistant | Planned and wrote the original app (server, UI, recipe generation, barcode feature), ran it locally, made backups and checkpoints, and wrote prompts for the other tools. | [claude.ai](https://claude.ai) · [Claude Code](https://docs.anthropic.com/en/docs/claude-code) **(verify the exact product page)** |
| Google Gemini | AI assistant | Produced the initial UI design file and direction (`gemini-design-prompt.md`, `larder-design.css`) and generated the Pantry L logo and lockup (`assets/larder-logos.jpg`). | [gemini.google.com](https://gemini.google.com) **(verify)** |
| Cursor | AI code editor | Redesigned the GUI (fridge, pantry, and freezer outlines, layout and scrollbar fixes, header logo), removed the voice feature, added the Shopping List page, added sign-in with per-person kitchens and an Admin tab, and added the Planner, Profile, and Stats tabs. | [cursor.com](https://cursor.com) |

The repo contains `checkpoints/` (including `checkpoints/2026-11-20-barcode/`) and `backup-2026-12-01-before-cursor/`. `README.md` still describes a voice assistant and `POST /api/assistant`. The current `server.js` and `index.html` do not include that route or browser speech recognition.

## 3. AI used inside the app at runtime

### Anthropic Claude API (Chef Claude)

The recipes screen calls the local route `POST /api/chef`. `server.js` then calls the Anthropic SDK:

- Model: `claude-opus-5-5` (`const MODEL` in `server.js`)
- SDK method: `client.beta.messages.parse` from `@anthropic-ai/sdk`
- Structured output: Zod schema `Menu` / `Dish`, passed through `betaZodOutputFormat`
- Beta flag in code: `server-side-fallback-2026-07-01`, with `fallbacks: "default"`
- System prompt: Chef Claude, practical home recipes, US measures, and the household diet and avoid list
- The HTTP URL of Anthropic's API is not written in `server.js`. The SDK sends the request. **(verify)** [Anthropic messages API](https://docs.anthropic.com/en/api/messages)

The key is read from the environment as `ANTHROPIC_API_KEY` (see `.env.example`). The app does not embed the key.

### Anthropic Claude vision (receipts)

**Scan receipt** calls `POST /api/receipt`. The page shrinks the photo to at most 1600 pixels and sends JPEG base64. `server.js` calls the same model and the same `client.beta.messages.parse` method, with an image content block plus a text instruction. Zod schema `ReceiptItem` checks each line (`name`, `quantity`, `unit`, `storage`, `estimatedUseByDays`, `calories`, and an optional `price`). The page shows those lines for confirmation before saving. Bags, tax, and totals are dropped. This is Claude vision: the request includes the photo, not only text.

`chefPrompt()` in `index.html` builds the user message. It includes an `Inventory:` block, one line per item that still has quantity: name, US quantity, location, and use-by date when there is one. It also sends diet, meals, cuisines, foods to avoid, calorie and time limits, servings, and an optional note. The prompt asks for at least three dishes (low calorie, high calorie, best macros), US amounts, 6 to 10 steps, an emoji, and a `photo_query`. The server returns the parsed recipes. The page then computes calories and assigns the Low calorie, High calorie, and Best macros badges itself (`assignRoles`). Generating recipes also updates the shopping list with missing ingredients.

### claude.ai, when the page is opened there

If `window.claude.use` exists, the page uses Claude's built-in storage (`window.claude.use("db")`) and asks Claude through `window.claude.use("sample")` instead of `POST /api/chef`. That path is only for a claude.ai artifact. The local server path is `api/chef`.

No other model API is called from `server.js` or `index.html`.

## 4. External APIs and data sources

| Name | Type | Used for | Link |
| --- | --- | --- | --- |
| Open Food Facts | Product and nutrition API | Barcode lookup. The server requests `https://world.openfoodfacts.org/api/v2/product/{code}.json` with a `User-Agent` of `Larder/1.0 (personal home pantry app)`. The browser uses the same API directly when it is not talking to the local server. Fields include product name, brand, quantity, Nutri-Score, and per-100 g nutriments. | [world.openfoodfacts.org](https://world.openfoodfacts.org) |
| Wikimedia Commons API | Photo search | Dish photos. `index.html` calls `https://commons.wikimedia.org/w/api.php` (`action=query`) for a known file or a search of the dish name. Cards credit the artist and license. | [commons.wikimedia.org](https://commons.wikimedia.org) |
| USDA FoodData Central | Reference data, stored in the page | The calorie table `FOODS_RAW` in `index.html` is commented as per-100 g USDA FoodData Central averages. The app does not call a USDA URL. The numbers live in the file. **(verify which FoodData Central entries were used)** | [fdc.nal.usda.gov](https://fdc.nal.usda.gov) **(verify)** |
| Browser Barcode Detector | Browser API | Camera scanning when `BarcodeDetector` exists and supports EAN-13. Formats requested: EAN, UPC, QR, Code 128, and ITF. | Not a hosted service |
| `getUserMedia` | Browser API | Camera access for the barcode scanner. | Not a hosted service |

## 5. Libraries and frameworks

Versions below are the ones pinned in `package-lock.json`. `package.json` declares the ranges `^1.8.0`, `^6.0.0`, `^5.1.0`, and `^4.1.0`. Node.js is required at `>=22.9` in `package.json` (`>=22` in the lockfile).

| Name | Type | Used for | Link |
| --- | --- | --- | --- |
| Node.js | Runtime | Runs `server.js`. Start script: `node --env-file-if-exists=.env server.js`. | [nodejs.org](https://nodejs.org) |
| express 5.3.0 | Server library | HTTP server, JSON body parsing, and the `/api` routes. | [expressjs.com](https://expressjs.com) |
| @anthropic-ai/sdk 1.8.0 | API client | Chef Claude requests (`beta.messages.parse`). | [github.com/anthropics/anthropic-sdk-typescript](https://github.com/anthropics/anthropic-sdk-typescript) |
| zod 4.6.7 | Schema library | Recipe JSON shape (`Menu`, `Dish`, `Ingredient`) and receipt lines (`ReceiptItem`) for structured output. | [zod.dev](https://zod.dev) |
| bcrypt 6.0.0 | Password hashing library | Hashes account passwords with `SALT_ROUNDS = 10` in `server.js`. Hashes are stored in `data/accounts.json` and are not sent back to the browser. Sessions are random tokens in `data/sessions.json`, not JWTs, so jsonwebtoken is not used. | [github.com/kelektiv/node.bcrypt.js](https://github.com/kelektiv/node.bcrypt.js) |
| supertest 7.3.2 | Test library (devDependency) | HTTP checks in `test/users-auth.test.js`, run with `npm test` (`node --test`). | [github.com/ladjs/supertest](https://github.com/ladjs/supertest) |
| jsdom 31.0.1 | Test library (devDependency) | Loads `index.html` in `test/sign-out-form.test.js` to check that Sign out clears the form and the previous kitchen. | [github.com/jsdom/jsdom](https://github.com/jsdom/jsdom) |
| @zxing/library 0.21.3 | Barcode library, loaded in the browser | Fallback scanner from `https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js` when the browser has no `BarcodeDetector`. README lists the license as Apache-2.0. | [github.com/zxing-js/library](https://github.com/zxing-js/library) |

The front end is plain HTML, CSS, and JavaScript in `index.html`. There is no React, Vue, or other UI framework in `package.json`.

Front-end resources that are not npm packages:

| Name | Type | Used for | Link |
| --- | --- | --- | --- |
| Atkinson Hyperlegible | Google Font | Body text. Weights 400 and 700, plus italic 400. Loaded from `fonts.googleapis.com`. | [fonts.google.com/specimen/Atkinson+Hyperlegible](https://fonts.google.com/specimen/Atkinson+Hyperlegible) |
| Fraunces | Google Font | Headings (`opsz` and weights 500, 600, 700) and the header wordmark (a separate weight-800 file from `fonts.gstatic.com`). | [fonts.google.com/specimen/Fraunces](https://fonts.google.com/specimen/Fraunces) |
| Unicode emoji | Characters in the page | Food icons, dish emoji, and empty-state icons. There is no emoji image library. | — |
| Inline SVG | Markup in `index.html` | Tab icons, the search icon, appliance outlines, and the Pantry L header lockup. | — |

`server.js` also uses Node's own `fs/promises`, `path`, `url`, and `crypto` modules. They are not separate packages.

`package-lock.json` installs further packages that Express and the Anthropic SDK depend on (for example `body-parser` and `@opentelemetry/api`). Those are not imported by name in `server.js`.

## 6. Design inspiration and references

| Source | Type | Used for | Link |
| --- | --- | --- | --- |
| `gemini-design-prompt.md` | Design brief | Asked for a warm, cozy kitchen look: readable type, a warm palette, dark mode, Google Fonts, food icons, distinct pantry/fridge/freezer areas, and US recipe steps. | Add the Gemini chat or file link: |
| `larder-design.css` | Stylesheet | README calls this the original design file from Gemini. The live styles are inlined in `index.html`. | Add a link if the file was shared: |
| `assets/larder-logos.jpg` | Logo sheet | Four logo concepts. The header uses the Pantry L lockup from the top row (gold cabinet, L, leaf, and the word Larder). | Add the Gemini image link: |
| Inspiration images for the GUI | Images | **(verify)** The design prompt describes the mood (sunny kitchen, wood, produce) but does not name image files. | Add links or filenames: |
| OpenNutriTracker | Open-source project cited in README | Idea reference for calorie and macro tracking. README says no code was copied. | [github.com/simonoppowa/OpenNutriTracker](https://github.com/simonoppowa/OpenNutriTracker) |
| Food-Pantry-Inventory | Open-source project cited in README | Idea reference for pantry inventory. README says no code was copied. | [github.com/deadlyvices/Food-Pantry-Inventory](https://github.com/deadlyvices/Food-Pantry-Inventory) |
| GitHub topic: recipe-generator | Topic page cited in README | Idea reference for generating recipes from ingredients. | [github.com/topics/recipe-generator](https://github.com/topics/recipe-generator) |

## 7. How AI was used

I started from the idea of a pantry, fridge, and freezer inventory that could suggest recipes and track calories. Claude, through Claude Code and claude.ai projects, planned and wrote the original server, the single-page UI, Chef Claude, and barcode lookup, and it made the checkpoints and backups in this folder. I then used the brief in `gemini-design-prompt.md` with Google Gemini for the cozy kitchen design direction and, later, the Pantry L logo sheet. In Cursor I iterated on the GUI with prompts and screenshots: appliance outlines, layout and scrollbar fixes, the header lockup, removing voice, adding the Shopping List, and adding the Planner, Profile, and Stats tabs. I reviewed and tested those changes in the browser. This document was written last, from the files in the project, so the list matches what the code actually calls.

## 8. Add anything else here

Course materials, tutorials, articles, and other sites I used but that are not named in the code:

| Name | Type | Used for | Link |
| --- | --- | --- | --- |
| | | | |
| | | | |
| | | | |
