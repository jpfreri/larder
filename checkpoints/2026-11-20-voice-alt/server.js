// Larder web app server.
// Serves index.html, stores your kitchen in data/larder.json, and asks Claude for recipes ("Chef Claude").
// Start it with:  npm start   (see README.md)

import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(here, "data");
const DATA_FILE = path.join(DATA_DIR, "larder.json");
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "localhost";
const COLLECTIONS = new Set(["items", "log", "saved", "water"]);
const MODEL = "claude-opus-5-5";

/* ---------------- storage: one JSON file ---------------- */

let db = { items: [], log: [], saved: [], water: [], prefs: {} };

function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// A few example items so the app isn't empty the first time. "Remove examples" in the app deletes them.
function exampleItems() {
  const rows = [
    ["eggs", "fridge", 12, "pc", 143, 50, 21], ["milk", "fridge", 0.5, "gal", 61, 0, 4],
    ["cheddar cheese", "fridge", 8, "oz", 403, 0, 20], ["spinach", "fridge", 5, "oz", 23, 0, 2],
    ["bell pepper", "fridge", 2, "pc", 31, 120, 6], ["chicken breast", "fridge", 1, "lb", 165, 0, 1],
    ["onion", "pantry", 4, "pc", 40, 110, 30], ["garlic", "pantry", 8, "pc", 149, 5, 45],
    ["pasta", "pantry", 1, "lb", 371, 0, 400], ["rice", "pantry", 2, "lb", 360, 0, 500],
    ["canned tomatoes", "pantry", 2, "can", 32, 0, 365], ["olive oil", "pantry", 16, "floz", 884, 0, 300],
    ["black beans", "pantry", 1, "can", 132, 0, 365], ["tortillas", "pantry", 8, "pc", 310, 45, 9],
    ["frozen peas", "freezer", 1, "lb", 81, 0, 200],
  ];
  return rows.map(([name, location, qty, unit, kcal100, piece, days], i) => ({
    id: "ex" + (i + 1), name, foodKey: name, location, qty, fullQty: qty, unit, kcal100, piece,
    expires: daysFromNow(days), example: true, addedAt: Date.now(),
  }));
}

async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const parsed = JSON.parse(await readFile(DATA_FILE, "utf8"));
    for (const c of COLLECTIONS) db[c] = Array.isArray(parsed[c]) ? parsed[c] : [];
    db.prefs = parsed.prefs && typeof parsed.prefs === "object" ? parsed.prefs : {};
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    db.items = exampleItems();
    await save();
    console.log("Created data/larder.json with example items.");
  }
}

// Writes go through one queue and land atomically (temp file + rename), so the file is never half-written.
let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    const tmp = DATA_FILE + ".tmp";
    await writeFile(tmp, JSON.stringify(db, null, 2));
    await rename(tmp, DATA_FILE);
  });
  return saving;
}

const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v);
const safeId = (v) => (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : null);

/* ---------------- Chef Claude ---------------- */

const Ingredient = z.object({
  name: z.string(),
  amount: z.string(),
  grams_per_serving: z.number(),
  optional: z.boolean(),
  kcal_per_100g: z.number(),
  protein_per_100g: z.number(),
  carbs_per_100g: z.number(),
  fat_per_100g: z.number(),
});
const Dish = z.object({
  role: z.enum(["low_calorie", "high_calorie", "best_macros", "extra"]),
  title: z.string(),
  cuisine: z.string(),
  meal: z.enum(["Breakfast", "Lunch", "Dinner", "Snack"]),
  minutes: z.number(),
  emoji: z.string(),        // one emoji showing the finished dish
  photo_query: z.string(),  // 2-4 words to search for a photo of the dish
  ingredients: z.array(Ingredient),
  steps: z.array(z.string()),
});
const Menu = z.object({ recipes: z.array(Dish) });

const SYSTEM = "You are Chef Claude, the friendly cooking assistant inside Larder, a home pantry app. " +
  "You suggest practical home recipes built from what the household already has, written for a US kitchen " +
  "(cups, tablespoons, ounces, °F). Always follow the household's diet and avoid list exactly.";

let client = null;
function getClient() {
  if (!client) client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment (.env)
  return client;
}

/* ---------------- web server ---------------- */

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => res.sendFile(path.join(here, "index.html")));
app.get("/index.html", (req, res) => res.sendFile(path.join(here, "index.html")));

app.get("/api/health", (req, res) => {
  res.json({ app: "larder", chef: Boolean(process.env.ANTHROPIC_API_KEY) });
});

app.get("/api/state", (req, res) => res.json(db));

app.put("/api/prefs", async (req, res) => {
  if (!isPlainObject(req.body)) return res.status(400).json({ error: "Preferences must be an object." });
  db.prefs = req.body;
  await save();
  res.json(db.prefs);
});

// Barcode lookup: asks Open Food Facts (a free, open product database) about a barcode.
// Goes through the server so the request carries a proper User-Agent, and answers are cached.
const OFF_FIELDS = "code,product_name,product_name_en,generic_name,brands,quantity,product_quantity,product_quantity_unit,serving_size,serving_quantity,image_front_small_url,image_front_url,nutriments,nutriscore_grade,categories_tags";
const barcodeCache = new Map();
app.get("/api/barcode/:code", async (req, res) => {
  const code = String(req.params.code || "").replace(/\D/g, "");
  if (code.length < 6 || code.length > 14) return res.status(400).json({ error: "A barcode is 6 to 14 digits." });
  if (barcodeCache.has(code)) return res.json(barcodeCache.get(code));
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${OFF_FIELDS}`, {
      headers: { "User-Agent": "Larder/1.0 (personal home pantry app)" },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 404) { const out = { status: 0, code }; barcodeCache.set(code, out); return res.json(out); }
    if (!r.ok) return res.status(502).json({ error: `Open Food Facts answered ${r.status}. Try again.` });
    const data = await r.json();
    const out = { status: data.status ? 1 : 0, code, product: data.product || null };
    barcodeCache.set(code, out);
    res.json(out);
  } catch (err) {
    console.error("Barcode lookup failed", err.message);
    res.status(502).json({ error: "Couldn't reach Open Food Facts. Check your internet connection." });
  }
});

/* ---------------- Talk to Larder (voice) ---------------- */

const UNIT_CODES = ["pc", "oz", "lb", "can", "floz", "cup", "tbsp", "tsp", "gal", "g", "kg", "ml", "l"];
const VoiceAction = z.object({
  kind: z.enum(["use", "add", "set_qty", "remove", "drink_water"]),
  item_id: z.string().nullable(), // id of the matching inventory item, or null for something new
  name: z.string(),
  qty: z.number(),
  unit: z.enum(UNIT_CODES),
  location: z.enum(["pantry", "fridge", "freezer"]).nullable(),
});
const VoiceReply = z.object({
  say: z.string(),               // what Larder says out loud
  actions: z.array(VoiceAction), // changes to apply now (only ones with a known amount)
  awaiting_answer: z.boolean(),  // true when "say" asks the person something
});

const VOICE_SYSTEM = `You are Larder, the friendly voice of a home pantry app. The person talks to you out loud, usually while cooking, so their words arrive as a speech-to-text transcript that may contain small recognition mistakes. Read it generously.

Your jobs:
1. Keep the inventory right. When they say they used, ate, finished, bought, got, added or threw out food, turn it into actions.
   - "use": they used or ate some (qty = how much was used). "add": they got more or put food away (qty = how much was added).
   - "set_qty": they tell you how much is left ("I have half a bag of rice left"). "remove": it's all gone or thrown out.
   - "drink_water": they drank water (qty in floz, unit "floz").
   - Match existing items by name and set item_id to the inventory id. For new food set item_id to null and pick the location they said, or the usual one (cheese, milk, meat, vegetables in the fridge; dry goods in the pantry; frozen food in the freezer). If they named a place, use it.
   - Use the item's own unit when you can (tortillas are "pc"). Otherwise pick the unit they said.
2. Never guess amounts. "the tortilla", "some cheese" or "cheese" are not amounts; "a tortilla", "one", "two" and "a bag" are. Apply right away only the actions whose amount you know. For each missing amount, ask ONE short question at a time, like "How many tortillas did you use?" then, after the answer, "How much cheese did you put in the pantry?". Set awaiting_answer to true whenever you ask. When the answer comes, apply that action and ask the next question, if any.
3. Answer cooking questions, and questions about the recipe they are cooking when one is given. Keep answers practical and US-kitchen (cups, ounces, °F).

Speaking style: your "say" text is read aloud by a speech engine. Keep it to one to three short sentences, warm and natural. No lists, emoji, markdown or symbols. Write numbers the way you'd say them. Confirm what you changed in plain words ("Got it, two tortillas used.").`;

app.post("/api/voice", async (req, res) => {
  const turns = req.body?.messages;
  const kitchen = typeof req.body?.kitchen === "string" ? req.body.kitchen.slice(0, 20000) : "";
  const cooking = typeof req.body?.cooking === "string" ? req.body.cooking.slice(0, 20000) : "";
  if (!Array.isArray(turns) || !turns.length || turns.length > 40) {
    return res.status(400).json({ code: "bad_request", error: "Send the conversation as messages." });
  }
  const messages = [];
  for (const t of turns) {
    if (!t || !["user", "assistant"].includes(t.role) || typeof t.content !== "string" || !t.content.trim()) {
      return res.status(400).json({ code: "bad_request", error: "Each message needs a role and text." });
    }
    messages.push({ role: t.role, content: t.content.slice(0, 4000) });
  }
  if (messages[0].role !== "user" || messages.at(-1).role !== "user") {
    return res.status(400).json({ code: "bad_request", error: "The conversation must start and end with the person." });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(503).json({ code: "no_key", error: "Add ANTHROPIC_API_KEY to the .env file and restart the server." });
  }
  // The kitchen changes every turn, so it rides on the newest message; the system prompt stays fixed and cacheable.
  const today = new Date().toISOString().slice(0, 10);
  messages[messages.length - 1] = {
    role: "user",
    content: `Today is ${today}.\n\nInventory right now (id | name | amount | unit code | place):\n${kitchen || "(empty)"}\n` +
      (cooking ? `\nThey are cooking this recipe right now:\n${cooking}\n` : "") +
      `\nWhat they just said: "${messages.at(-1).content}"`,
  };
  try {
    const response = await getClient().beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(VoiceReply) }, // low effort keeps replies quick for talking
      system: VOICE_SYSTEM,
      messages,
    });
    if (response.stop_reason === "refusal") {
      return res.json({ say: "Sorry, I can't help with that one.", actions: [], awaiting_answer: false });
    }
    if (!response.parsed_output) {
      return res.status(502).json({ code: "bad_output", error: "Larder didn't catch that. Try again." });
    }
    res.json(response.parsed_output);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return res.status(401).json({ code: "no_key", error: "Your Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env." });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ code: "rate_limited", error: "Too many requests. Try again in a minute." });
    }
    if (err instanceof Anthropic.APIError) {
      console.error("Claude API error (voice)", err.status, err.message);
      return res.status(502).json({ code: "api_error", error: `Claude API error (${err.status ?? "network"}).` });
    }
    console.error(err);
    res.status(500).json({ code: "error", error: "Something went wrong on the server." });
  }
});

// Chef route goes before the generic /api/:col routes so "chef" isn't treated as a list name.
app.post("/api/chef", async (req, res) => {
  const prompt = req.body?.prompt;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 20000) {
    return res.status(400).json({ code: "bad_request", error: "Missing or too-long recipe request." });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(503).json({ code: "no_key", error: "Add ANTHROPIC_API_KEY to the .env file and restart the server." });
  }
  try {
    const response = await getClient().beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if the main model declines, the API retries on a fallback model
      output_config: { effort: "medium", format: betaZodOutputFormat(Menu) },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    if (response.stop_reason === "refusal") {
      return res.status(422).json({ code: "refused", error: "Chef Claude can't help with that request. Try rewording it." });
    }
    if (!response.parsed_output) {
      return res.status(502).json({ code: "bad_output", error: "Chef Claude's answer was incomplete. Try again." });
    }
    res.json(response.parsed_output);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return res.status(401).json({ code: "no_key", error: "Your Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env." });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ code: "rate_limited", error: "Too many requests. Try again in a minute." });
    }
    if (err instanceof Anthropic.APIError) {
      console.error("Claude API error", err.status, err.message);
      return res.status(502).json({ code: "api_error", error: `Claude API error (${err.status ?? "network"}).` });
    }
    console.error(err);
    res.status(500).json({ code: "error", error: "Something went wrong on the server." });
  }
});

app.post("/api/:col", async (req, res) => {
  const { col } = req.params;
  if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
  if (!isPlainObject(req.body)) return res.status(400).json({ error: "Send a JSON object." });
  const doc = { ...req.body, id: safeId(req.body.id) || randomUUID() };
  db[col] = db[col].filter((d) => d.id !== doc.id);
  db[col].push(doc);
  await save();
  res.status(201).json(doc);
});

app.patch("/api/:col/:id", async (req, res) => {
  const { col, id } = req.params;
  if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
  if (!isPlainObject(req.body)) return res.status(400).json({ error: "Send a JSON object." });
  const doc = db[col].find((d) => d.id === id);
  if (!doc) return res.status(404).json({ error: "Not found." });
  const { id: _ignored, ...changes } = req.body;
  Object.assign(doc, changes);
  await save();
  res.json(doc);
});

app.delete("/api/:col/:id", async (req, res) => {
  const { col, id } = req.params;
  if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
  const before = db[col].length;
  db[col] = db[col].filter((d) => d.id !== id);
  if (db[col].length === before) return res.status(404).json({ error: "Not found." });
  await save();
  res.status(204).end();
});

await load();
app.listen(PORT, HOST, () => {
  console.log(`Larder is running at http://${HOST}:${PORT}`);
  if (!process.env.ANTHROPIC_API_KEY) console.log("Chef Claude is off until you add ANTHROPIC_API_KEY to .env.");
});
