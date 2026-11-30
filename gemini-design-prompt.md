I'm attaching `index.html`, a single-file web app called **Larder**. It tracks the food in my pantry, fridge and freezer, suggests recipes from what I have, and counts calories. Redesign its UI and visual design, and improve the recipe content as described below. Return the complete updated `index.html`.

## Look and feel
- Modern, warm and cozy, with "good food" energy: think a sunny kitchen, wooden cutting boards, fresh produce and a well-stocked shelf. It should feel inviting, not clinical.
- It must be very easy to read: large, clear type (body at least 16px), strong contrast, generous spacing, and obvious buttons.
- Use a warm, appetizing palette, for example tomato red, butter yellow, basil green and toasted-bread brown on a soft warm background. Keep good contrast. Design a matching dark mode ("kitchen at night") as well.
- Use a friendly rounded display font for headings and a highly legible font for body text. Load them from Google Fonts.

## Visual elements
- Give every inventory item a food icon or illustration. Draw them as inline SVG, or use food emoji as a fallback (🥚🧀🥛🍅🧅🥕🍝🍚). Add a placeholder icon for unknown foods.
- Give the Pantry, Fridge and Freezer each their own visual identity, such as a shelf, a fridge door and a frosty freezer, with its own icon and color.
- Show quantity levels visually, for example a fill bar or jar level showing how much is left. Expiring items should stand out with a gentle badge.
- Recipe cards get a colorful illustrated header (an SVG pattern or a large food icon on a colored band). Show time, servings and calories as icon chips. Show macros as a small donut or three colored bars for protein, carbs and fat.
- Make the three Chef Claude badges (Low calorie, High calorie, Best macros) distinctive and fun, each with its own icon. Give Chef Claude a small chef-hat mascot icon.
- Calories tab: keep the daily ring and the 7-day chart, but make them warmer and friendlier.
- Add subtle micro-interactions: a hover lift on cards, a little bounce when adding an item, and a celebration when you cook a recipe. Respect `prefers-reduced-motion`.

## Recipes: more detailed steps and US measurements
- Rewrite the steps of every built-in recipe in the `RECIPES` array so each one has 5 to 10 clear steps. Include pan size, heat level (low, medium, medium-high), oven temperature in °F, cooking times and doneness cues (for example "until golden, about 4 minutes").
- Show every ingredient amount in conventional US measures: cups, tablespoons, teaspoons, ounces, pounds, pieces and °F. Pick the natural measure for each food (for example "1 cup rice", "2 tbsp olive oil", "6 oz chicken breast", "2 large eggs"). Keep grams internally, because the calorie math uses them. You may show the grams in small grey text, like "1 cup (185 g)".
- Use US measures in the inventory too: add oz, lb, fl oz, cups and gallons as units, and make lb or oz the default for weight foods. All conversions to grams must stay correct.
- Update the Chef Claude prompt in `chefPrompt()` to ask for 6 to 10 detailed steps written with US measures and °F. Ask for each ingredient's display amount as a new `"amount"` field (like "1 cup"), alongside the existing `grams_per_serving`. Display that amount on the cards.

## Do not break (important)
- Keep it ONE self-contained HTML file. Its `<title>`, `<style>` and markup come first, with no `<html>`, `<head>` or `<body>` tags. Scripts may only load from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com, pinned to exact versions. Fonts may only come from Google Fonts. No other external URLs: no image links or remote images, so draw everything with inline SVG, CSS or data: URIs.
- Do not change the data and AI logic: `Store`, `window.claude.use("db")`, `window.claude.use("sample")`, `sampleFn.json(...)`, the collection names (`items`, `log`, `saved`, `prefs/main`), the item fields, `assignRoles`, or the calorie math. Only change markup, styles and display code, plus the recipe text and units described above.
- Define every color as a CSS variable on `:root`, with dark-mode values under `@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]`. `body` must have an explicit background.
- The app must work at phone width (390px) with no sideways scrolling, and use at least 16px side padding.
- Don't use `alert()`, `confirm()` or `prompt()`. Keep the existing `<dialog>` approach.
