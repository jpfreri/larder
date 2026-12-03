# Larder 🥕

Larder is a cozy kitchen inventory app. Use it to:

- Log what's in your **pantry, fridge and freezer**, with quantities and **use-by dates**. A banner lists food that expires within your reminder window (3 days unless you change it). **Turn on reminders** asks the browser before it notifies you, and it checks once a day while Larder is open. On Recipes, **Use it up first** tells Chef Claude to cook the expiring food first.
- Get recipe ideas from what you have, using built-in recipes or **Chef Claude**. Chef Claude always gives at least 3 dishes: a low-calorie one, a high-calorie one and a best-macros one.
- **Scan receipt** on Add food. The photo is shrunk to 1600 pixels, Claude vision reads the food lines, and you check them before anything is saved. Bags, tax, and totals are left out. A price is optional.
- Plan the week on **Planner**. Add a saved or generated dish to a meal, then fill the shopping list with what you still need. In a household the plan is shared.
- **Profile** stores your diet, allergies, dislikes, and daily calorie goal. Allergies are hard rules for Chef Claude. A household combines every member's allergies. Recipes and the planner mark conflicts, and Calories shows progress against the goal.
- **I cooked this** on a recipe or a planner meal confirms each ingredient, converts cups, spoons, and ounces when it can, and logs that meal's calories. Food that runs out can go on the shopping list. **Undo** stays for 10 seconds.
- **Stats** compares food you used with food you threw out for this week, this month, and all time. Deleting an item asks why. Money wasted uses the optional price, and money saved compares meals you cooked with a takeout average that starts at $15.
- Count **calories** and macros for recipes and for the foods you have.
- Track **water intake** against a daily goal.

All amounts are in US kitchen measures (cups, tbsp, oz, lb, °F). The app keeps grams behind the scenes for the calorie math.

## Where food is stored

Each item has a category. The category decides which areas are allowed. Add food, Edit, drag onto a shelf, a receipt line, and the shopping list all use the same rules. A shopping row shows 🧊 Fridge, 🥫 Pantry, or ❄️ Freezer, and you can switch it only to another allowed area. Checking food off and **Move bought items to kitchen** puts each line in that area, with a use-by date for the category, and merges it with the same name already there.

| Category | Allowed areas | Default |
| --- | --- | --- |
| Fresh meat, poultry, fish | Fridge or Freezer | Fridge |
| Frozen foods | Freezer | Freezer |
| Dairy and eggs | Fridge. Butter and cheese may also go in the Freezer | Fridge |
| Fresh produce that needs cold | Fridge | Fridge |
| Countertop produce (potatoes, onions, garlic, bananas, tomatoes, avocados, winter squash) | Pantry | Pantry |
| Bread and baked goods | Pantry or Freezer | Pantry |
| Deli, leftovers, opened sauces, tofu, fresh pasta | Fridge or Freezer | Fridge |
| Canned goods, dry goods, snacks, unopened shelf-stable drinks | Pantry | Pantry |
| Condiments | Pantry until opened, then Fridge | Pantry |
| Drinks that need cold once opened (juice, milk alternatives) | Pantry until opened, then Fridge | Pantry |
| Other / unknown | Fridge, Pantry, or Freezer, flagged "check storage" | Pantry |

Moving something into the Freezer extends its use-by date (meat gets 90 more days) and tags it "frozen on" that day. Milk in the Pantry, or ice cream in the Fridge, is rejected.

## Run it on your computer

1. Install **Node.js 22.9 or newer** from https://nodejs.org.
2. Open a terminal in this folder and run:
   ```
   npm install
   ```
3. Copy `.env.example` to a new file named `.env`. Then put your Anthropic API key after `ANTHROPIC_API_KEY=`. You can get a key at https://console.anthropic.com/ under Settings > API keys.
   - Without a key, everything except Chef Claude still works: the inventory, the built-in recipes, calories and water.
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD` are optional. They set the built-in admin account. If you leave them out, the server uses `LarderA` and `LarderAdmin!1`.
4. Start the app:
   ```
   npm start
   ```
5. Open **http://localhost:3000** in your browser.

## Send a prototype

The same running server is both the website and the installable app. Testers open one HTTPS address. In Chrome or Edge they can choose **Install Larder**. On an iPhone they tap **Share**, then **Add to Home Screen**. The icon opens full screen, with the same sign-in and the same kitchen as the website.

A public host has to reach the process, so set `HOST=0.0.0.0` there. Leave `HOST=localhost` on your own computer. Put `ANTHROPIC_API_KEY` only in the host's environment. Testers never see that key, and Chef Claude spends from it, so set a limit in the Anthropic console. Change `ADMIN_PASSWORD` before anyone else can open the site. The default `LarderAdmin!1` is only for your computer.

`render.yaml` is a [Render](https://render.com) web service. Connect this repo, let Render create the service, and fill in `ANTHROPIC_API_KEY` when it asks. Render's free disk is wiped when the service restarts, so kitchens disappear on the next deploy. Attach a persistent disk mounted at `data/` if testers should keep what they add.

Each tester creates their own account on the sign-in page. Kitchens stay on that server, in `data/users/`.

## Sign in

Open http://localhost:3000 and create an account (first name, last name, email, username, and a password of at least 8 characters). Each account has its own kitchen, and a new account starts empty. The header shows "Hi, " plus your first name. **Sign out** is next to it. A session lasts 24 hours, and signing in again during that time keeps the same session.

The first time the server starts it creates an admin account if that username is not already there:

| | |
| --- | --- |
| Username | `LarderA` (stored as `lardera`) |
| Password | `LarderAdmin!1` |
| Name | Larder Admin |
| Email | `admin@larder.local` |

Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` before that first start if you want different values. The admin account has an **Admin** tab that lists every account (name, username, email, role, item count, joined date, last sign-in). A regular account does not see that tab, and the server answers `403` if one asks for the list.

From that tab an admin can make someone else an admin, remove that role, or delete an account. Deleting asks you to type the username, then removes the account, their sign-in sessions, and their kitchen. A copy of the kitchen is kept in `data/deleted/`. If they belonged to a household, they are removed from it; when they were the owner, the oldest remaining member becomes the owner, and an empty household is deleted. You can't change your own account there, you can't change the main `LarderA` account, and Larder always keeps at least one admin. The role is read from the account on each request, and the page checks `GET /api/auth/me` when it loads so the Admin tab matches.

A second built-in account, **TestU** / `TestUser1!` (`TEST_USERNAME` / `TEST_PASSWORD`), is a normal user whose kitchen starts with the sample foods. That sample list is written only when the account is created. Later restarts leave it as it is. A person who registers gets an empty kitchen.

A household shares one inventory and shopping list. Calorie logs, water, and preferences stay personal. Start one from Inventory, then invite someone by username. They accept or decline from the header. Leaving, or being removed, leaves you an empty personal kitchen. The owner can remove members. Each kitchen is saved in `data/users/<id>.json`. Shared kitchens are in `data/households/`. Accounts are in `data/accounts.json` and sessions in `data/sessions.json`. If `data/larder.json` is still there from before accounts, the server copies it to `data/larder.pre-users.json` and moves that kitchen onto the admin account. Opening the page without the server still saves in this browser only, and that copy starts empty.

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
  | `GET /api/health` | Health check (no sign-in) |
  | `POST /api/auth/register` | Create an account and a session |
  | `POST /api/auth/login` | Sign in |
  | `POST /api/auth/logout` | End the current session |
  | `GET /api/auth/me` | The signed-in account |
  | `GET /api/admin/users` | Admin only: every account, with no passwords |
  | `PATCH /api/admin/users/:id/role` | Admin only: set `role` to `admin` or `user` |
  | `DELETE /api/admin/users/:id` | Admin only: delete that account, sessions, and kitchen |
  | `GET /api/state` | Returns the signed-in kitchen |
  | `POST /api/:list` | Adds an entry to a list |
  | `PATCH /api/:list/:id` | Changes an entry |
  | `DELETE /api/:list/:id` | Deletes an entry |
  | `PUT /api/prefs` | Saves preferences |
  | `POST /api/chef` | Asks Chef Claude for dishes |
  | `POST /api/receipt` | Claude vision reads a receipt photo and returns food lines to confirm |
  | `PUT /api/plan` | Saves the shared or personal meal plan |
  | `POST /api/plan/shop` | Adds missing planned ingredients to the shopping list |
  | `POST /api/cook` | Deducts cooked amounts and logs the meal |
  | `POST /api/cook/undo` | Restores the last cook |
  | `POST /api/items/:id/discard` | Removes an item and records used, threw out, or other |
  | `GET /api/stats` | Used, wasted, and money totals for `week`, `month`, or `all` |
  | `POST /api/household` | Start a shared household |
  | `POST /api/household/invite` | Invite a username into your household |
  | `POST /api/household/accept` | Accept a household invite |
  | `POST /api/household/decline` | Decline a household invite |
  | `POST /api/household/leave` | Leave, and keep an empty personal kitchen |
  | `DELETE /api/household/members/:userId` | Owner removes a member |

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
