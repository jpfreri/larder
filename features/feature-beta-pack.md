# Feature: Larder Beta Pack

**Branch:** `feature/beta-pack` (build on top of `feature/users-auth`; requires sign-in and per-user data)
**Stack:** Node.js/Express `server.js`, plain HTML/CSS/vanilla JS `index.html`, JSON storage in `data/`. No frameworks, no build step. US units. Keep the cozy espresso/gold look and the Pantry L logo.
Do NOT touch `backup-2026-12-01-before-cursor`. Never commit `.env`. Voice stays removed.
Build each part as its own commit, in this order, and keep the app working after each one.

---

## 1. Expiry alerts + "Use it up" mode
- On sign-in and on the Inventory page, show a banner: "3 items expire in the next 3 days" with a list. Items expired → red, ≤3 days → amber.
- Optional browser notification (Notification API, ask permission only when the user clicks "Turn on reminders"). Check once a day while the app is open.
- In the Recipes page add a toggle **Use it up first**. When on, Chef Claude's prompt lists expiring items first and must use at least one of them; recipe cards show a "Uses: spinach, milk" badge.
- Setting saved per user (`prefs.expiryDays`, default 3).

## 2. Receipt scanning
- "Scan receipt" button in Add Item: upload or take a photo (`<input type="file" accept="image/*" capture="environment">`).
- New route `POST /api/receipt` (auth): resize image client-side to ≤1600px, send base64 to the server, server sends it to Claude (vision, same model as Chef Claude) asking for JSON: `[{ name, quantity, unit, storage: fridge|pantry|freezer, estimatedUseByDays, calories }]`. Validate with zod.
- Show a review screen: editable rows with checkboxes; user confirms before anything is saved. Skip non-food lines (bags, tax, totals).
- Clear error if no API key or the photo can't be read.

## 3. Shared household
- A user can create a **Household** and invite others by username. Invitee sees a pending invite in the header and can accept/decline.
- Members share one kitchen: inventory, shopping list, meal plan. Calorie log, dietary profile and water stay personal.
- Storage: `data/households/<id>.json` holds the shared kitchen; `data/households.json` holds `{id, name, ownerId, memberIds, invites}`. User file gets `householdId`.
- Owner can remove members; a member can leave (they keep an empty personal kitchen).
- Deleting an account also removes them from a household. If they owned it, ownership moves to the oldest remaining member. If nobody remains, the household is deleted.
- Routes: `POST /api/household`, `POST /api/household/invite`, `POST /api/household/accept`, `POST /api/household/decline`, `POST /api/household/leave`, `DELETE /api/household/members/:userId`. Only members can read/write a household; others get `404`.
- Item cards show "added by Jane" in a shared kitchen.

## 4. Weekly meal planner
- New **Planner** tab: Monday–Sunday × Breakfast/Lunch/Dinner grid (stacks to a list on phones).
- Add a saved or generated recipe to a slot (button "Add to plan" on recipe cards, plus drag-and-drop on desktop). Servings per slot.
- **Fill shopping list from plan**: compares all planned ingredients (scaled by servings) to inventory and adds what's missing to the Shopping List, merging duplicates, tagged "for Tue dinner".
- Week navigation (previous/next), saved per kitchen (shared in a household).

## 5. Dietary profile
- **Profile** page: allergies (multi-select + free text), diet (none, vegetarian, vegan, pescatarian, keto, gluten-free, dairy-free), dislikes, daily calorie goal.
- Every Chef Claude request includes the profile as hard rules ("never include peanuts"). In a household, combine allergies of all members.
- Recipes and planner warn if a recipe conflicts with the profile. Calorie page shows progress vs. goal.

## 6. Auto-deduct when you cook
- **I cooked this** button on recipes and planner slots. Shows a confirm sheet listing each ingredient and the amount to subtract (editable), then deducts from inventory, converting units where sensible (oz/lb, cups/tbsp/tsp, fl oz/cups); if units can't convert, ask the user.
- Items that hit zero are removed and offered to be added to the shopping list.
- Logs the meal's calories to the user's calorie log. One-click **Undo** for 10 seconds.

## 8. Waste & savings stats
- When deleting an item, ask why: **Used it**, **Threw it out**, **Other**. Store events in `history` (item, qty, reason, date, optional price).
- Optional price field on items (and from receipt scans).
- **Stats** tab: this week / month / all time — items used vs. wasted (bar chart, plain SVG or canvas, no libraries), estimated money wasted, money saved by cooking at home vs. a configurable takeout average ($15/meal default), most-wasted items, streak of zero-waste weeks.

---

## Tests (`npm test`, node --test + supertest, temp data folder)
- Receipt route: mocked Claude response is validated and returned; bad output → 502.
- Household: invite/accept shares inventory; non-member gets 404; leave gives an empty kitchen.
- Planner → shopping list adds only missing ingredients and merges duplicates.
- Dietary profile is included in the chef prompt (mock Claude, assert prompt text).
- Cook deducts quantities, converts units, removes empty items, logs calories, and undo restores.
- Stats: used vs. wasted counts and money totals are correct.
- Expiry: items within `expiryDays` are flagged.

## Done when
- `npm test` passes, no console errors, works on phone and laptop.
- README.md and ResourcesUsed.md updated (Claude vision for receipts, new tabs).
- Don't build anything not in this file.
