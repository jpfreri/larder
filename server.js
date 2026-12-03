// Larder web app server.
// Serves index.html, stores each person's kitchen, and asks Claude for recipes ("Chef Claude").
// Start it with:  npm start   (see README.md)

import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import bcrypt from "bcrypt";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { readFile, writeFile, rename, mkdir, unlink, access, copyFile, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, randomBytes } from "node:crypto";
import vm from "node:vm";

const storageContext = vm.createContext({ console });
vm.runInContext(readFileSync(new URL("./storage-rules.js", import.meta.url), "utf8"), storageContext, { filename: "storage-rules.js" });
const StorageRules = storageContext.StorageRules;

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "localhost";
const COLLECTIONS = new Set(["items", "log", "saved", "water", "shop"]);
const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-4-5";
const CHEF_MAX_TOKENS = 3200;
const SALT_ROUNDS = 10;
const SESSION_MS = 24 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  emoji: z.string(),
  photo_query: z.string(),
  ingredients: z.array(Ingredient),
  steps: z.array(z.string()),
});
const Menu = z.object({ recipes: z.array(Dish) });

function completeRecipes(text) {
  const source = String(text || "");
  const key = source.indexOf('"recipes"');
  if (key < 0) return [];
  const start = source.indexOf("[", key);
  if (start < 0) return [];
  const recipes = [];
  let i = start + 1;
  while (i < source.length) {
    while (i < source.length && /[\s,]/.test(source[i])) i += 1;
    if (source[i] === "]" || source[i] !== "{") break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let j = i;
    for (; j < source.length; j += 1) {
      const ch = source[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) { j += 1; break; }
      }
    }
    if (depth !== 0) break;
    try { recipes.push(JSON.parse(source.slice(i, j))); } catch { break; }
    i = j;
  }
  return recipes;
}

function writeChefEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function streamChefText(ai, body, onSnapshot, signal) {
  const beta = ai?.beta?.messages;
  if (beta && typeof beta.stream === "function") {
    const stream = beta.stream(body, { signal });
    if (signal) signal.addEventListener("abort", () => { try { stream.abort(); } catch { /* already closed */ } }, { once: true });
    let snapshot = "";
    if (stream && typeof stream.on === "function") {
      stream.on("text", (delta, snap) => {
        snapshot = typeof snap === "string" ? snap : snapshot + (typeof delta === "string" ? delta : "");
        onSnapshot(snapshot);
      });
    }
    if (typeof stream?.finalMessage === "function") {
      const finalMessage = await stream.finalMessage();
      if (typeof stream.finalText === "function") {
        const text = await stream.finalText();
        if (text && text !== snapshot) onSnapshot(text);
      }
      return { stop: finalMessage?.stop_reason || "end_turn" };
    }
  }
  if (beta && typeof beta.parse === "function") {
    const response = await beta.parse(body, { signal });
    if (response?.stop_reason === "refusal") return { stop: "refusal" };
    const recipes = response?.parsed_output?.recipes;
    if (!Array.isArray(recipes)) return { stop: "bad_output" };
    onSnapshot(JSON.stringify({ recipes }));
    return { stop: response.stop_reason || "end_turn" };
  }
  throw new Error("Chef client has no stream or parse.");
}

const SYSTEM = "You are Chef Claude, the friendly cooking assistant inside Larder, a home pantry app. " +
  "You suggest practical home recipes built from what the household already has, written for a US kitchen " +
  "(cups, tablespoons, ounces, °F). Always follow the household's diet and avoid list exactly.";

let client = null;
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v);
const safeId = (v) => (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : null);
const text = (v) => (typeof v === "string" ? v.trim() : "");

function emptyKitchen() {
  return { items: [], log: [], saved: [], water: [], shop: [], prefs: {}, history: [] };
}

export function expiryFlag(expires, days, now = new Date()) {
  if (!expires) return null;
  const windowDays = Number(days);
  const limit = Number.isFinite(windowDays) && windowDays >= 0 ? windowDays : 3;
  const day = String(expires).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const due = new Date(day + "T00:00:00");
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((due.getTime() - today.getTime()) / 864e5);
  if (Number.isNaN(diff)) return null;
  if (diff < 0) return "expired";
  if (diff <= limit) return "soon";
  return null;
}

const PLAN_DAYS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export function missingFromPlan(items, shop, slots) {
  const needed = new Map();
  for (const slot of Array.isArray(slots) ? slots : []) {
    const servings = Math.max(1, Number(slot?.servings) || 1);
    const label = String(slot?.label || "").trim();
    for (const ing of slot?.ingredients || []) {
      if (ing?.optional) continue;
      const name = String(ing?.name || "").trim();
      if (!name) continue;
      const unit = String(ing?.unit || "pc");
      const key = name.toLowerCase() + "|" + unit;
      const row = needed.get(key) || { name, unit, qty: 0, tags: [] };
      row.qty += (Number(ing.quantity) || 0) * servings;
      if (label && !row.tags.includes(label)) row.tags.push(label);
      needed.set(key, row);
    }
  }
  for (const item of Array.isArray(items) ? items : []) {
    if (!(Number(item?.qty) > 0)) continue;
    const key = String(item.name || "").trim().toLowerCase() + "|" + String(item.unit || "");
    const row = needed.get(key);
    if (row) row.qty -= Number(item.qty) || 0;
  }
  const next = (Array.isArray(shop) ? shop : []).map((line) => ({ ...line, recipes: Array.isArray(line.recipes) ? [...line.recipes] : [] }));
  for (const row of needed.values()) {
    const qty = Math.round(row.qty * 100) / 100;
    if (qty <= 0) continue;
    const tag = "for " + row.tags.join(", ");
    const found = next.find((line) => String(line.name || "").trim().toLowerCase() === row.name.toLowerCase() && String(line.unit || "") === row.unit);
    if (found) {
      found.qty = Math.round(((Number(found.qty) || 0) + qty) * 100) / 100;
      found.label = found.qty + " " + row.unit;
      for (const part of row.tags) if (!found.recipes.includes(part)) found.recipes.push(part);
      found.tag = "for " + found.recipes.join(", ");
      found.bought = false;
    } else {
      next.push({
        id: randomUUID(),
        name: row.name,
        key: row.name.toLowerCase(),
        qty,
        unit: row.unit,
        label: qty + " " + row.unit,
        recipes: [...row.tags],
        tag,
        section: "Other",
        bought: false,
      });
    }
  }
  return next;
}

const MEASURE = {
  oz: ["weight", 1],
  lb: ["weight", 16],
  g: ["weight", 1 / 28.3495],
  kg: ["weight", 1000 / 28.3495],
  tsp: ["volume", 1],
  tbsp: ["volume", 3],
  cup: ["volume", 48],
  floz: ["volume", 6],
};

export function convertQty(qty, fromUnit, toUnit) {
  if (fromUnit === toUnit) return Number(qty) || 0;
  const from = MEASURE[fromUnit];
  const to = MEASURE[toUnit];
  if (!from || !to || from[0] !== to[0]) return null;
  return (Number(qty) || 0) * from[1] / to[1];
}

export function cookDeduction(items, lines) {
  const before = (Array.isArray(items) ? items : []).map((item) => ({ ...item }));
  const next = before.map((item) => ({ ...item }));
  const ask = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    const item = next.find((row) => String(row.id) === String(line?.itemId));
    if (!item) {
      ask.push({ itemId: line?.itemId, name: line?.name || "item" });
      continue;
    }
    const take = convertQty(line?.qty, line?.unit || item.unit, item.unit);
    if (take == null || !Number.isFinite(take)) {
      ask.push({ itemId: item.id, name: item.name, haveUnit: item.unit, qty: line?.qty, unit: line?.unit });
      continue;
    }
    item.qty = Math.round((Number(item.qty) - take) * 1000) / 1000;
  }
  if (ask.length) return { ok: false, ask };
  const kept = [];
  const removed = [];
  for (const item of next) {
    if (Number(item.qty) <= 0.001) {
      const prior = before.find((row) => String(row.id) === String(item.id));
      removed.push({ id: item.id, name: item.name, unit: item.unit, qty: Number(prior?.qty) || 1 });
    } else kept.push(item);
  }
  return { ok: true, items: kept, removed, before };
}

export function flaggedItems(items, days, now = new Date()) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => Number(item?.qty) > 0 && expiryFlag(item.expires, days, now))
    .map((item) => ({ name: item.name, flag: expiryFlag(item.expires, days, now) }));
}

function normalizeKitchen(parsed) {
  const kitchen = emptyKitchen();
  if (!isPlainObject(parsed)) return kitchen;
  for (const col of COLLECTIONS) kitchen[col] = Array.isArray(parsed[col]) ? parsed[col] : [];
  kitchen.prefs = isPlainObject(parsed.prefs) ? parsed.prefs : {};
  kitchen.householdId = typeof parsed.householdId === "string" ? parsed.householdId : "";
  kitchen.plan = isPlainObject(parsed.plan) ? parsed.plan : { week: "", slots: {} };
  kitchen.history = Array.isArray(parsed.history) ? parsed.history : [];
  return kitchen;
}

function utcMonday(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

function statsDay(date) {
  return date.toISOString().slice(0, 10);
}

function inStatsRange(dateStr, range, now) {
  if (range === "all") return true;
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  if (range === "month") return dateStr.slice(0, 7) === statsDay(now).slice(0, 7);
  const start = utcMonday(now);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return dateStr >= statsDay(start) && dateStr <= statsDay(end);
}

function moneyAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

export function zeroWasteStreak(history, now = new Date()) {
  const rows = Array.isArray(history) ? history : [];
  const dates = rows.map((row) => row?.date).filter((day) => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)).sort();
  if (!dates.length) return 0;
  let cursor = utcMonday(now);
  const first = utcMonday(new Date(dates[0] + "T00:00:00Z"));
  let streak = 0;
  while (cursor >= first) {
    const start = statsDay(cursor);
    const end = new Date(cursor);
    end.setUTCDate(end.getUTCDate() + 6);
    const threw = rows.some((row) => row?.reason === "threw" && row.date >= start && row.date <= statsDay(end));
    if (threw) break;
    streak += 1;
    cursor = new Date(cursor);
    cursor.setUTCDate(cursor.getUTCDate() - 7);
  }
  return streak;
}

export function statsSummary(history, log, range, now = new Date(), takeout = 15) {
  const window = ["week", "month", "all"].includes(range) ? range : "week";
  const events = (Array.isArray(history) ? history : []).filter((row) => inStatsRange(row?.date, window, now));
  const meals = (Array.isArray(log) ? log : []).filter((row) => inStatsRange(row?.date, window, now));
  const rate = Number.isFinite(Number(takeout)) && Number(takeout) >= 0 ? Number(takeout) : 15;
  const wastedEvents = events.filter((row) => row?.reason === "threw");
  const counts = new Map();
  for (const row of wastedEvents) {
    const name = text(row.item) || "Item";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return {
    used: events.filter((row) => row?.reason === "used").length,
    wasted: wastedEvents.length,
    moneyWasted: moneyAmount(wastedEvents.reduce((sum, row) => sum + moneyAmount(row?.price), 0)),
    moneySaved: moneyAmount(meals.length * rate),
    mostWasted: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([name, count]) => ({ name, count })),
    streak: zeroWasteStreak(history, now),
    takeout: rate,
  };
}

function publicUser(user, token) {
  const out = {
    userId: user.id,
    username: user.username,
    email: user.email,
    fName: user.fName,
    lName: user.lName,
    role: user.role,
  };
  if (token) out.token = token;
  return out;
}

function adminView(user, itemCount) {
  return {
    id: user.id,
    fName: user.fName,
    lName: user.lName,
    email: user.email,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    itemCount,
    lastSignIn: user.lastSignIn || null,
  };
}

async function renameWithRetry(from, to, tries = 8) {
  for (let i = 0; ; i++) {
    try { return await rename(from, to); }
    catch (err) {
      if (i >= tries || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 50 * 2 ** Math.min(i, 5)));
    }
  }
}

async function exists(file) {
  try { await access(file); return true; }
  catch { return false; }
}

const ReceiptItem = z.object({
  name: z.string().trim().min(1),
  quantity: z.number().positive(),
  unit: z.string().trim().min(1),
  storage: z.enum(["fridge", "pantry", "freezer"]),
  estimatedUseByDays: z.number().int().nonnegative(),
  calories: z.number().nonnegative(),
  price: z.number().nonnegative().optional(),
});
const ReceiptList = z.array(ReceiptItem);
const NON_FOOD_LINE = /^(plastic bag|bags?|sales tax|tax|vat|subtotal|grand total|total|amount due|change|discount|bottle deposit|fee|fees)$/i;

function isNonFoodLine(name) {
  return NON_FOOD_LINE.test(String(name || "").trim());
}

export async function createApp(dataDir = path.join(here, "data"), options = {}) {
  const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || "LarderA").trim().toLowerCase();
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "LarderAdmin!1";
  const TEST_USERNAME = (process.env.TEST_USERNAME || "TestU").trim().toLowerCase();
  const TEST_PASSWORD = process.env.TEST_PASSWORD || "TestUser1!";
  await mkdir(path.join(dataDir, "users"), { recursive: true });
  await mkdir(path.join(dataDir, "households"), { recursive: true });
  const accountsFile = path.join(dataDir, "accounts.json");
  const sessionsFile = path.join(dataDir, "sessions.json");
  const queues = new Map();

  function enqueue(key, fn) {
    const prev = queues.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    queues.set(key, run);
    return run;
  }

  async function readJson(file, fallback) {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (err) {
      if (err.code === "ENOENT") return fallback;
      throw err;
    }
  }

  async function writeJson(file, value) {
    const tmp = file + ".tmp";
    await writeFile(tmp, JSON.stringify(value, null, 2));
    await renameWithRetry(tmp, file);
  }

  const readAccounts = () => readJson(accountsFile, []);
  const readSessions = () => readJson(sessionsFile, []);

  function withAccounts(fn) {
    return enqueue(accountsFile, async () => {
      const accounts = await readJson(accountsFile, []);
      const result = await fn(accounts);
      await writeJson(accountsFile, accounts);
      return result;
    });
  }

  function withSessions(fn) {
    return enqueue(sessionsFile, async () => {
      const sessions = await readJson(sessionsFile, []);
      const result = await fn(sessions);
      await writeJson(sessionsFile, sessions);
      return result;
    });
  }

  function kitchenFile(userId) {
    return path.join(dataDir, "users", userId + ".json");
  }

  async function readKitchen(userId) {
    return normalizeKitchen(await readJson(kitchenFile(userId), null));
  }

  function writeKitchen(userId, kitchen) {
    return enqueue("kitchen:" + userId, () => writeJson(kitchenFile(userId), normalizeKitchen(kitchen)));
  }

  const householdsFile = path.join(dataDir, "households.json");
  const SHARED = new Set(["items", "shop"]);

  function householdKitchenFile(id) {
    return path.join(dataDir, "households", id + ".json");
  }

  function readHouseholdKitchen(id) {
    return readJson(householdKitchenFile(id), null).then(normalizeKitchen);
  }

  function writeHouseholdKitchen(id, kitchen) {
    return enqueue("house:" + id, () => writeJson(householdKitchenFile(id), normalizeKitchen(kitchen)));
  }

  function withHouseholds(fn) {
    return enqueue(householdsFile, async () => {
      const rows = await readJson(householdsFile, []);
      const list = Array.isArray(rows) ? rows : [];
      const result = await fn(list);
      await writeJson(householdsFile, list);
      return result;
    });
  }

  async function householdRecord(id) {
    const list = await readJson(householdsFile, []);
    if (!Array.isArray(list)) return null;
    return list.find((house) => house && house.id === id) || null;
  }

  function isMember(house, userId) {
    return !!house && ((house.memberIds || []).some((id) => sameId(id, userId)) || sameId(house.ownerId, userId));
  }

  async function activeHouse(user) {
    const personal = await readKitchen(user.id);
    if (!personal.householdId) return null;
    const house = await householdRecord(personal.householdId);
    if (!isMember(house, user.id)) return null;
    return house;
  }

  async function seedAdmin() {
    const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, SALT_ROUNDS);
    const admin = await withAccounts((accounts) => {
      let row = accounts.find((u) => u.username === ADMIN_USERNAME);
      if (!row) {
        row = {
          id: accounts.reduce((max, u) => Math.max(max, Number(u.id) || 0), 0) + 1,
          fName: "Larder",
          lName: "Admin",
          email: "admin@larder.local",
          username: ADMIN_USERNAME,
          passwordHash,
          role: "admin",
          createdAt: new Date().toISOString(),
          lastSignIn: null,
        };
        accounts.push(row);
      }
      return row;
    });
    if (!(await exists(kitchenFile(admin.id)))) await writeKitchen(admin.id, emptyKitchen());
    return admin;
  }

  function isoInDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function sampleKitchen() {
    const rows = [
      ["eggs", "fridge", 12, "pc", 21, 143, 50],
      ["milk", "fridge", 0.5, "gal", 4, 61, 0],
      ["cheddar cheese", "fridge", 8, "oz", 20, 403, 0],
      ["spinach", "fridge", 5, "oz", 2, 23, 0],
      ["bell pepper", "fridge", 2, "pc", 6, 31, 120],
      ["chicken breast", "fridge", 1, "lb", 1, 165, 0],
      ["onion", "pantry", 4, "pc", 30, 40, 110],
      ["garlic", "pantry", 8, "pc", 45, 149, 5],
      ["pasta", "pantry", 1, "lb", 400, 371, 0],
      ["rice", "pantry", 2, "lb", 500, 360, 0],
      ["canned tomatoes", "pantry", 2, "can", 365, 32, 0],
      ["olive oil", "pantry", 16, "floz", 300, 884, 0],
      ["black beans", "pantry", 1, "can", 365, 132, 0],
      ["tortillas", "pantry", 8, "pc", 9, 310, 45],
      ["frozen peas", "freezer", 1, "lb", 200, 81, 0],
    ];
    const kitchen = emptyKitchen();
    const now = Date.now();
    kitchen.items = rows.map(([name, location, qty, unit, days, kcal100, piece], i) => ({
      id: "ex" + (i + 1),
      name,
      foodKey: name,
      location,
      qty,
      fullQty: qty,
      unit,
      kcal100,
      piece,
      expires: isoInDays(days),
      example: true,
      addedAt: now,
    }));
    return kitchen;
  }

  async function seedTestUser() {
    let created = false;
    const user = await withAccounts(async (accounts) => {
      let row = accounts.find((u) => u.username === TEST_USERNAME);
      if (row) return row;
      created = true;
      row = {
        id: accounts.reduce((max, u) => Math.max(max, Number(u.id) || 0), 0) + 1,
        fName: "Test",
        lName: "User",
        email: "test@larder.local",
        username: TEST_USERNAME,
        passwordHash: await bcrypt.hash(TEST_PASSWORD, SALT_ROUNDS),
        role: "user",
        createdAt: new Date().toISOString(),
        lastSignIn: null,
      };
      accounts.push(row);
      return row;
    });
    if (created) await writeKitchen(user.id, sampleKitchen());
    return user;
  }

  async function migrateLegacy(admin) {
    const legacy = path.join(dataDir, "larder.json");
    const copy = path.join(dataDir, "larder.pre-users.json");
    if (!(await exists(legacy)) || await exists(copy)) return;
    const raw = await readFile(legacy, "utf8");
    await writeFile(copy, raw);
    await writeKitchen(admin.id, normalizeKitchen(JSON.parse(raw)));
    await unlink(legacy);
  }

  function validateRegistration(body) {
    const fName = text(body?.fName);
    const lName = text(body?.lName);
    const email = text(body?.email).toLowerCase();
    const username = text(body?.username).toLowerCase();
    const password = typeof body?.password === "string" ? body.password : "";
    const confirm = typeof body?.confirmPassword === "string" ? body.confirmPassword : "";
    if (!fName) return { message: "First name is required." };
    if (!lName) return { message: "Last name is required." };
    if (!email) return { message: "Email is required." };
    if (!EMAIL_RE.test(email)) return { message: "Enter a valid email address." };
    if (!username) return { message: "Username is required." };
    if (!password.trim()) return { message: "Password is required." };
    if (password.length < 8) return { message: "Password must be at least 8 characters." };
    if (password !== confirm) return { message: "Passwords do not match." };
    return { fName, lName, email, username, password };
  }

  async function issueSession(user) {
    const now = Date.now();
    const token = await withSessions((sessions) => {
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (new Date(sessions[i].expirationDate).getTime() <= now) sessions.splice(i, 1);
      }
      let session = sessions.find((s) => s.userId === user.id);
      if (!session) {
        session = {
          token: randomBytes(32).toString("hex"),
          userId: user.id,
          expirationDate: new Date(now + SESSION_MS).toISOString(),
        };
        sessions.push(session);
      }
      return session.token;
    });
    await withAccounts((accounts) => {
      const row = accounts.find((u) => u.id === user.id);
      if (row) row.lastSignIn = new Date().toISOString();
    });
    return token;
  }

  async function userFromToken(token) {
    if (!token) return null;
    const now = Date.now();
    const sessions = await readSessions();
    const session = sessions.find((s) => s.token === token && new Date(s.expirationDate).getTime() > now);
    if (!session) return null;
    const accounts = await readAccounts();
    return accounts.find((u) => u.id === session.userId) || null;
  }

  function requireUser(req, res, next) {
    const header = req.get("authorization") || "";
    const match = header.match(/^Bearer\s+(\S+)\s*$/i);
    if (!match) return res.status(401).json({ message: "Please sign in again." });
    userFromToken(match[1]).then((user) => {
      if (!user) return res.status(401).json({ message: "Please sign in again." });
      req.user = user;
      req.token = match[1];
      next();
    }).catch(next);
  }

  function requireAdmin(req, res, next) {
    if (req.user?.role !== "admin") return res.status(403).json({ message: "Admin only." });
    next();
  }

  function prepareStoredItem(previous, incoming) {
    const name = text(incoming?.name || previous?.name);
    if (!name) return { error: "Name the food." };
    const opened = incoming?.opened != null ? !!incoming.opened : !!previous?.opened;
    const tags = incoming?.categories_tags || previous?.categories_tags;
    const info = StorageRules.describe(name, { opened, category: incoming?.category || previous?.category, tags });
    const location = incoming?.location || previous?.location || info.location;
    if (!AREAS_OK(info, location)) return { error: StorageRules.storageMessage(name, location) };
    const { id: _id, addedBy: _by, ...rest } = incoming || {};
    const next = { ...(previous || {}), ...rest, name, category: info.category, location, opened, storageFlag: info.flag || "" };
    if (!previous && !rest.expires) {
      const extra = location === "freezer" ? info.freezerDays : 0;
      next.expires = StorageRules.addDays(null, info.life + extra);
      if (extra) next.storageTag = "frozen on " + StorageRules.today();
    }
    return { item: StorageRules.withFreezerMove(previous, next) };
  }

  function prepareShopLine(doc) {
    const info = StorageRules.describe(doc?.name, { opened: !!doc?.opened, category: doc?.category, tags: doc?.categories_tags });
    const location = info.areas.includes(doc?.location) ? doc.location : info.location;
    return { ...doc, category: info.category, location, storageFlag: info.flag || "" };
  }

  function annotateKitchen(kitchen) {
    let changed = false;
    for (const item of kitchen.items) {
      if (item.category) continue;
      const info = StorageRules.describe(item.name, { opened: !!item.opened, tags: item.categories_tags });
      item.category = info.category;
      item.storageFlag = info.areas.includes(item.location) ? (info.flag || item.storageFlag || "") : "check storage";
      changed = true;
    }
    for (const line of kitchen.shop) {
      if (line.category && line.location) continue;
      const info = StorageRules.describe(line.name, { opened: !!line.opened, category: line.category, tags: line.categories_tags });
      if (!line.category) line.category = info.category;
      if (!info.areas.includes(line.location)) line.location = info.location;
      changed = true;
    }
    return changed;
  }

  async function migrateStorageRules() {
    for (const folder of ["users", "households"]) {
      let names = [];
      try { names = await readdir(path.join(dataDir, folder)); } catch { names = []; }
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        const kitchen = folder === "users" ? await readKitchen(id) : await readHouseholdKitchen(id);
        if (!annotateKitchen(kitchen)) continue;
        if (folder === "users") await writeKitchen(id, kitchen);
        else await writeHouseholdKitchen(id, kitchen);
      }
    }
  }

  const admin = await seedAdmin();
  await migrateLegacy(admin);
  await seedTestUser();
  await migrateStorageRules();

  const app = express();
  app.use(express.json({ limit: "8mb" }));

  function AREAS_OK(info, location) {
    return info.areas.includes(location);
  }

  app.get("/", (req, res) => res.sendFile(path.join(here, "index.html")));
  app.get("/index.html", (req, res) => res.sendFile(path.join(here, "index.html")));
  app.get("/storage-rules.js", (req, res) => {
    res.type("application/javascript");
    res.sendFile(path.join(here, "storage-rules.js"));
  });
  app.get("/manifest.webmanifest", (req, res) => {
    res.type("application/manifest+json");
    res.sendFile(path.join(here, "manifest.webmanifest"));
  });
  app.get("/sw.js", (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.type("application/javascript");
    res.sendFile(path.join(here, "sw.js"));
  });
  app.get("/icons/:file", (req, res) => {
    const file = path.basename(req.params.file);
    if (!/^icon-\d+\.png$/.test(file)) return res.status(404).end();
    res.type("image/png");
    res.sendFile(path.join(here, "icons", file));
  });

  app.get("/api/health", (req, res) => {
    res.json({ app: "larder", chef: Boolean(process.env.ANTHROPIC_API_KEY) });
  });

  app.post("/api/auth/register", async (req, res) => {
    const parsed = validateRegistration(req.body);
    if (parsed.message) return res.status(400).json({ message: parsed.message });
    const passwordHash = await bcrypt.hash(parsed.password, SALT_ROUNDS);
    let taken = null;
    const user = await withAccounts((accounts) => {
      if (accounts.some((u) => u.username === parsed.username)) { taken = "Username is already taken."; return null; }
      if (accounts.some((u) => u.email === parsed.email)) { taken = "Email is already registered."; return null; }
      const row = {
        id: accounts.reduce((max, u) => Math.max(max, Number(u.id) || 0), 0) + 1,
        fName: parsed.fName,
        lName: parsed.lName,
        email: parsed.email,
        username: parsed.username,
        passwordHash,
        role: "user",
        createdAt: new Date().toISOString(),
        lastSignIn: null,
      };
      accounts.push(row);
      return row;
    });
    if (!user) return res.status(400).json({ message: taken });
    await writeKitchen(user.id, emptyKitchen());
    const token = await issueSession(user);
    res.status(201).json(publicUser(user, token));
  });

  app.post("/api/auth/login", async (req, res) => {
    const username = text(req.body?.username).toLowerCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!username) return res.status(400).json({ message: "Username is required." });
    if (!password.trim()) return res.status(400).json({ message: "Password is required." });
    const accounts = await readAccounts();
    const user = accounts.find((u) => u.username === username);
    const ok = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!ok) return res.status(401).json({ message: "Invalid username or password." });
    const token = await issueSession(user);
    res.json(publicUser(user, token));
  });

  app.post("/api/auth/logout", requireUser, async (req, res) => {
    await withSessions((sessions) => {
      const kept = sessions.filter((s) => s.token !== req.token);
      sessions.splice(0, sessions.length, ...kept);
    });
    res.status(204).end();
  });

  app.get("/api/auth/me", requireUser, (req, res) => {
    res.json(publicUser(req.user));
  });

  const adminLogFile = path.join(dataDir, "admin-log.json");

  function logAdmin(adminId, action, targetUserId) {
    return enqueue(adminLogFile, async () => {
      const rows = await readJson(adminLogFile, []);
      rows.push({ adminId, action, targetUserId, date: new Date().toISOString() });
      await writeJson(adminLogFile, rows);
    });
  }

  function sameId(a, b) {
    return String(a) === String(b);
  }

  function guardAdminTarget(accounts, target, actorId, removingAdmin) {
    if (!target) return { status: 404, message: "Not found." };
    const self = sameId(target.id, actorId);
    // The built-in admin changing their own account always gets the self message,
    // even when they are the only admin. Anyone else who would remove the last admin is stopped first.
    if (self && target.username === ADMIN_USERNAME) {
      return { status: 400, message: "You can't change your own account here." };
    }
    const admins = accounts.filter((u) => u.role === "admin").length;
    if (removingAdmin && target.role === "admin" && admins <= 1) {
      return { status: 400, message: "Larder needs at least one admin." };
    }
    if (self) return { status: 400, message: "You can't change your own account here." };
    if (target.username === ADMIN_USERNAME) return { status: 400, message: "The main admin account can't be changed." };
    return null;
  }

  function withoutMember(house, user, accounts) {
    const members = (house.memberIds || []).filter((id) => !sameId(id, user.id));
    const invites = (house.invites || []).filter((invite) => !inviteMatches(invite, user));
    if (!members.length) return null;
    let ownerId = house.ownerId;
    if (sameId(ownerId, user.id)) {
      const people = accounts.filter((account) => members.some((id) => sameId(id, account.id)));
      people.sort((a, b) => {
        const delta = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
        if (delta) return delta;
        return Number(a.id) - Number(b.id);
      });
      ownerId = people.length ? people[0].id : members[0];
    }
    return { ...house, ownerId, memberIds: members, invites };
  }

  function presentHouse(house, accounts) {
    const members = (house.memberIds || []).map((id) => {
      const person = accounts.find((account) => sameId(account.id, id));
      return { id: person ? person.id : id, fName: person?.fName || "", lName: person?.lName || "", username: person?.username || "" };
    });
    return { id: house.id, name: house.name, ownerId: house.ownerId, members };
  }

  async function collectionKitchen(user, col) {
    if (SHARED.has(col)) {
      const house = await activeHouse(user);
      if (house) {
        const kitchen = await readHouseholdKitchen(house.id);
        return { kitchen, save: () => writeHouseholdKitchen(house.id, kitchen), shared: true };
      }
    }
    const kitchen = await readKitchen(user.id);
    return { kitchen, save: () => writeKitchen(user.id, kitchen), shared: false };
  }

  async function emptyPersonalKitchen(userId) {
    const personal = await readKitchen(userId);
    personal.householdId = "";
    personal.items = [];
    personal.shop = [];
    personal.plan = { week: "", slots: {} };
    await writeKitchen(userId, personal);
  }

  function inviteMatches(invite, user) {
    if (typeof invite === "string") return invite.trim().toLowerCase() === user.username;
    if (!invite || typeof invite !== "object") return false;
    if (invite.userId != null && sameId(invite.userId, user.id)) return true;
    if (typeof invite.username === "string" && invite.username.trim().toLowerCase() === user.username) return true;
    return false;
  }

  async function detachFromHouseholds(user, accounts) {
    const indexFile = path.join(dataDir, "households.json");
    if (!(await exists(indexFile))) return;
    const list = await readJson(indexFile, []);
    if (!Array.isArray(list)) return;
    const next = [];
    for (const house of list) {
      if (!house || typeof house !== "object") continue;
      const members = Array.isArray(house.memberIds) ? house.memberIds : [];
      const invites = Array.isArray(house.invites) ? house.invites : [];
      const wasMember = members.some((id) => sameId(id, user.id)) || sameId(house.ownerId, user.id);
      const nextInvites = invites.filter((invite) => !inviteMatches(invite, user));
      if (!wasMember && nextInvites.length === invites.length) { next.push(house); continue; }
      const remaining = members.filter((id) => !sameId(id, user.id));
      if (!remaining.length) {
        if (house.id != null) {
          const shared = path.join(dataDir, "households", house.id + ".json");
          if (await exists(shared)) await unlink(shared);
        }
        continue;
      }
      let ownerId = house.ownerId;
      if (sameId(ownerId, user.id)) {
        const people = accounts.filter((account) => remaining.some((id) => sameId(id, account.id)));
        people.sort((a, b) => {
          const delta = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
          if (delta) return delta;
          return Number(a.id) - Number(b.id);
        });
        ownerId = people.length ? people[0].id : remaining[0];
      }
      next.push({ ...house, ownerId, memberIds: remaining, invites: nextInvites });
    }
    await writeJson(indexFile, next);
  }

  async function backupKitchen(userId) {
    const folder = path.join(dataDir, "deleted");
    await mkdir(folder, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "");
    const dest = path.join(folder, userId + "-" + stamp + ".json");
    const src = kitchenFile(userId);
    if (await exists(src)) await copyFile(src, dest);
    else await writeFile(dest, JSON.stringify(emptyKitchen(), null, 2));
    if (await exists(src)) await unlink(src);
    return dest;
  }

  app.get("/api/admin/users", requireUser, requireAdmin, async (req, res) => {
    const accounts = await readAccounts();
    const users = [];
    for (const user of accounts) {
      const kitchen = await readKitchen(user.id);
      const house = kitchen.householdId ? await householdRecord(kitchen.householdId) : null;
      const items = house && isMember(house, user.id) ? (await readHouseholdKitchen(house.id)).items : kitchen.items;
      users.push(adminView(user, items.length));
    }
    res.json(users);
  });

  app.patch("/api/admin/users/:id/role", requireUser, requireAdmin, async (req, res) => {
    const role = req.body?.role;
    if (role !== "admin" && role !== "user") return res.status(400).json({ message: "Role must be admin or user." });
    let blocked = null;
    let updated = null;
    await withAccounts((rows) => {
      const target = rows.find((u) => sameId(u.id, req.params.id));
      blocked = guardAdminTarget(rows, target, req.user.id, role === "user");
      if (blocked) return;
      target.role = role;
      updated = { ...target };
    });
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    await logAdmin(req.user.id, role === "admin" ? "promote" : "demote", updated.id);
    const kitchen = await readKitchen(updated.id);
    res.json(adminView(updated, kitchen.items.length));
  });

  app.delete("/api/admin/users/:id", requireUser, requireAdmin, async (req, res) => {
    const accounts = await readAccounts();
    const target = accounts.find((u) => sameId(u.id, req.params.id));
    const blocked = guardAdminTarget(accounts, target, req.user.id, true);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    await backupKitchen(target.id);
    await withSessions((sessions) => {
      const kept = sessions.filter((s) => !sameId(s.userId, target.id));
      sessions.splice(0, sessions.length, ...kept);
    });
    await detachFromHouseholds(target, accounts);
    await withAccounts((rows) => {
      const kept = rows.filter((u) => !sameId(u.id, target.id));
      rows.splice(0, rows.length, ...kept);
    });
    await logAdmin(req.user.id, "delete", target.id);
    res.status(204).end();
  });

  app.use("/api", requireUser);

  app.get("/api/state", async (req, res) => {
    const personal = await readKitchen(req.user.id);
    const house = await activeHouse(req.user);
    const accounts = await readAccounts();
    const list = await readJson(householdsFile, []);
    const invites = (Array.isArray(list) ? list : [])
      .filter((row) => row && (row.invites || []).some((invite) => inviteMatches(invite, req.user)) && !isMember(row, req.user.id))
      .map((row) => ({ id: row.id, name: row.name }));
    let items = personal.items;
    let shop = personal.shop;
    let plan = personal.plan;
    let history = personal.history;
    if (house) {
      const shared = await readHouseholdKitchen(house.id);
      items = shared.items;
      shop = shared.shop;
      plan = shared.plan;
      history = shared.history;
    }
    res.json({
      items, log: personal.log, saved: personal.saved, water: personal.water, shop, prefs: personal.prefs, plan, history, invites,
      household: house ? presentHouse(house, accounts) : null,
    });
  });

  app.post("/api/household", async (req, res) => {
    const name = text(req.body?.name);
    if (!name) return res.status(400).json({ message: "Name the household." });
    if (await activeHouse(req.user)) return res.status(400).json({ message: "You're already in a household." });
    const id = randomUUID();
    const personal = await readKitchen(req.user.id);
    const shared = emptyKitchen();
    shared.items = personal.items;
    shared.shop = personal.shop;
    shared.plan = personal.plan;
    shared.history = personal.history;
    await writeHouseholdKitchen(id, shared);
    personal.items = [];
    personal.shop = [];
    personal.plan = { week: "", slots: {} };
    personal.history = [];
    personal.householdId = id;
    await writeKitchen(req.user.id, personal);
    const house = { id, name, ownerId: req.user.id, memberIds: [req.user.id], invites: [] };
    await withHouseholds((rows) => { rows.push(house); });
    res.status(201).json(presentHouse(house, await readAccounts()));
  });

  app.post("/api/household/invite", async (req, res) => {
    const house = await activeHouse(req.user);
    if (!house) return res.status(404).json({ message: "Not found." });
    const username = text(req.body?.username).toLowerCase();
    if (!username) return res.status(400).json({ message: "Username is required." });
    const accounts = await readAccounts();
    const person = accounts.find((account) => account.username === username);
    if (!person) return res.status(404).json({ message: "Not found." });
    if (sameId(person.id, req.user.id)) return res.status(400).json({ message: "You can't invite yourself." });
    if ((house.memberIds || []).some((id) => sameId(id, person.id))) return res.status(400).json({ message: "They're already in this household." });
    await withHouseholds((rows) => {
      const row = rows.find((entry) => entry.id === house.id);
      if (!row) return;
      row.invites = Array.isArray(row.invites) ? row.invites : [];
      if (row.invites.some((invite) => inviteMatches(invite, person))) return;
      row.invites.push({ username: person.username, userId: person.id, date: new Date().toISOString() });
    });
    res.status(201).json({ id: house.id, username: person.username });
  });

  app.post("/api/household/accept", async (req, res) => {
    if (await activeHouse(req.user)) return res.status(400).json({ message: "Leave your household before joining another." });
    const wanted = text(req.body?.id);
    const list = await readJson(householdsFile, []);
    const house = (Array.isArray(list) ? list : []).find((row) => row && (!wanted || row.id === wanted) && (row.invites || []).some((invite) => inviteMatches(invite, req.user)));
    if (!house) return res.status(404).json({ message: "Not found." });
    await withHouseholds((rows) => {
      const row = rows.find((entry) => entry.id === house.id);
      if (!row) return;
      row.memberIds = Array.isArray(row.memberIds) ? row.memberIds : [];
      if (!row.memberIds.some((id) => sameId(id, req.user.id))) row.memberIds.push(req.user.id);
      row.invites = (row.invites || []).filter((invite) => !inviteMatches(invite, req.user));
    });
    const personal = await readKitchen(req.user.id);
    personal.householdId = house.id;
    await writeKitchen(req.user.id, personal);
    res.json(presentHouse(await householdRecord(house.id), await readAccounts()));
  });

  app.post("/api/household/decline", async (req, res) => {
    const wanted = text(req.body?.id);
    let found = false;
    await withHouseholds((rows) => {
      for (const row of rows) {
        if (wanted && row.id !== wanted) continue;
        const before = (row.invites || []).length;
        row.invites = (row.invites || []).filter((invite) => !inviteMatches(invite, req.user));
        if (row.invites.length !== before) found = true;
      }
    });
    if (!found) return res.status(404).json({ message: "Not found." });
    res.status(204).end();
  });

  app.post("/api/household/leave", async (req, res) => {
    const house = await activeHouse(req.user);
    if (!house) return res.status(404).json({ message: "Not found." });
    const accounts = await readAccounts();
    await withHouseholds(async (rows) => {
      const index = rows.findIndex((entry) => entry.id === house.id);
      if (index < 0) return;
      const next = withoutMember(rows[index], req.user, accounts);
      if (!next) {
        rows.splice(index, 1);
        if (await exists(householdKitchenFile(house.id))) await unlink(householdKitchenFile(house.id));
      } else rows[index] = next;
    });
    await emptyPersonalKitchen(req.user.id);
    res.status(204).end();
  });

  app.delete("/api/household/members/:userId", async (req, res) => {
    const house = await activeHouse(req.user);
    if (!house || !sameId(house.ownerId, req.user.id)) return res.status(404).json({ message: "Not found." });
    if (sameId(req.params.userId, req.user.id)) return res.status(400).json({ message: "Use leave to exit the household." });
    const accounts = await readAccounts();
    const target = accounts.find((account) => sameId(account.id, req.params.userId));
    if (!target || !(house.memberIds || []).some((id) => sameId(id, target.id))) return res.status(404).json({ message: "Not found." });
    await withHouseholds(async (rows) => {
      const index = rows.findIndex((entry) => entry.id === house.id);
      if (index < 0) return;
      const next = withoutMember(rows[index], target, accounts);
      if (!next) {
        rows.splice(index, 1);
        if (await exists(householdKitchenFile(house.id))) await unlink(householdKitchenFile(house.id));
      } else rows[index] = next;
    });
    await emptyPersonalKitchen(target.id);
    res.status(204).end();
  });

  app.put("/api/prefs", async (req, res) => {
    if (!isPlainObject(req.body)) return res.status(400).json({ error: "Preferences must be an object." });
    const kitchen = await readKitchen(req.user.id);
    kitchen.prefs = req.body;
    await writeKitchen(req.user.id, kitchen);
    res.json(kitchen.prefs);
  });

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

  app.post("/api/chef", async (req, res) => {
    const prompt = req.body?.prompt;
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 20000) {
      return res.status(400).json({ code: "bad_request", error: "Missing or too-long recipe request." });
    }
    if (!process.env.ANTHROPIC_API_KEY && !options.chef) {
      return res.status(503).json({ code: "no_key", error: "Add ANTHROPIC_API_KEY to the .env file and restart the server." });
    }
    const rules = await dietaryRules(req.user);
    const fullPrompt = rules ? prompt + "\n\n" + rules : prompt;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(Object.assign(new Error("timeout"), { name: "TimeoutError" })), 50000);
    let started = false;
    let sent = 0;
    const onClose = () => { if (!res.writableEnded) ac.abort(); };
    res.on("close", onClose);
    const begin = () => {
      if (started) return;
      started = true;
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") res.flushHeaders();
    };
    const fail = (status, code, error) => {
      if (started) {
        writeChefEvent(res, "error", { message: error, retry: code !== "cancelled" });
        if (!res.writableEnded) res.end();
        return;
      }
      res.status(status).json({ code, error });
    };
    try {
      const outcome = await streamChefText(options.chef || getClient(), {
        model: MODEL,
        max_tokens: CHEF_MAX_TOKENS,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { format: betaZodOutputFormat(Menu) },
        system: SYSTEM,
        messages: [{ role: "user", content: fullPrompt }],
      }, (snapshot) => {
        const recipes = completeRecipes(snapshot);
        if (recipes.length <= sent) return;
        begin();
        while (sent < recipes.length) {
          writeChefEvent(res, "dish", recipes[sent]);
          sent += 1;
        }
      }, ac.signal);
      if (outcome.stop === "refusal") return fail(422, "refused", "Chef Claude can't help with that request. Try rewording it.");
      if (outcome.stop === "bad_output" && !sent) return fail(502, "bad_output", "Chef Claude's answer was incomplete. Try again.");
      begin();
      writeChefEvent(res, "done", { count: sent });
      res.end();
    } catch (err) {
      const timedOut = ac.signal.aborted && ac.signal.reason?.name === "TimeoutError";
      const cancelled = ac.signal.aborted && !timedOut;
      if (cancelled && res.writableEnded) return;
      if (timedOut) return fail(504, "timeout", "Chef Claude took too long. Try again.");
      if (cancelled) return fail(499, "cancelled", "Chef Claude stopped.");
      if (err instanceof Anthropic.AuthenticationError) {
        return fail(401, "no_key", "Your Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.");
      }
      if (err instanceof Anthropic.RateLimitError) {
        return fail(429, "rate_limited", "Too many requests. Try again in a minute.");
      }
      if (err instanceof Anthropic.APIError) {
        console.error("Claude API error", err.status, err.message);
        return fail(502, "api_error", `Claude API error (${err.status ?? "network"}).`);
      }
      console.error(err);
      fail(500, "error", "Something went wrong on the server.");
    } finally {
      clearTimeout(timer);
      res.off("close", onClose);
    }
  });

  app.post("/api/receipt", async (req, res) => {
    const image = typeof req.body?.image === "string" ? req.body.image.trim() : "";
    const mediaType = typeof req.body?.mediaType === "string" ? req.body.mediaType : "image/jpeg";
    if (!image || !/^image\/(jpeg|png|webp|gif)$/.test(mediaType)) {
      return res.status(400).json({ error: "That photo couldn't be read." });
    }
    if (!process.env.ANTHROPIC_API_KEY && !options.chef) {
      return res.status(503).json({ error: "Add ANTHROPIC_API_KEY to the .env file and restart the server." });
    }
    try {
      const client = options.chef || getClient();
      const response = await client.beta.messages.parse({
        model: MODEL,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { format: betaZodOutputFormat(z.object({ items: ReceiptList })) },
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
            { type: "text", text: "Read this grocery receipt. Return JSON {\"items\":[{\"name\":string,\"quantity\":number,\"unit\":string,\"storage\":\"fridge\"|\"pantry\"|\"freezer\",\"estimatedUseByDays\":number,\"calories\":number,\"price\":number}]}. quantity is the amount bought, unit is a US kitchen unit, storage is where it belongs, estimatedUseByDays is a whole number, calories is the total for that line. price is the line price in dollars when the receipt shows one; omit price when it does not. Skip non-food lines such as bags, tax, and totals." },
          ],
        }],
      });
      const check = ReceiptList.safeParse(response?.parsed_output?.items);
      if (!check.success) return res.status(502).json({ error: "That photo couldn't be read." });
      const items = check.data.filter((row) => !isNonFoodLine(row.name)).map((row) => {
        const info = StorageRules.describe(row.name, {});
        const storage = info.areas.includes(row.storage) ? row.storage : info.location;
        return { ...row, storage, category: info.category, ...(info.flag ? { storageFlag: info.flag } : {}) };
      });
      res.json({ items });
    } catch (err) {
      console.error("Receipt read failed", err.message);
      res.status(502).json({ error: "That photo couldn't be read." });
    }
  });

  async function dietaryRules(user) {
    const house = await activeHouse(user);
    const accounts = house ? await readAccounts() : [user];
    const members = house ? accounts.filter((account) => (house.memberIds || []).some((id) => sameId(id, account.id))) : [user];
    const allergies = [];
    const diets = [];
    const dislikes = [];
    for (const member of members) {
      const kitchen = await readKitchen(member.id);
      const prefs = kitchen.prefs || {};
      for (const name of [].concat(prefs.allergies || [])) if (String(name || "").trim()) allergies.push(String(name).trim());
      if (String(prefs.allergyNote || "").trim()) allergies.push(String(prefs.allergyNote).trim());
      if (String(prefs.dislikes || "").trim()) dislikes.push(String(prefs.dislikes).trim());
      if (prefs.diet && prefs.diet !== "none" && prefs.diet !== "any") diets.push(String(prefs.diet));
    }
    const lines = [];
    const uniqueAllergies = [...new Set(allergies)];
    if (uniqueAllergies.length) lines.push("Hard rules: never include " + uniqueAllergies.join(", ") + ".");
    if (diets.length) lines.push("Diet: " + [...new Set(diets)].join(", ") + ".");
    if (dislikes.length) lines.push("Dislikes: never include " + dislikes.join(", ") + ".");
    return lines.join("\n");
  }

  async function planKitchen(user) {
    const house = await activeHouse(user);
    if (house) {
      const kitchen = await readHouseholdKitchen(house.id);
      return { kitchen, save: () => writeHouseholdKitchen(house.id, kitchen) };
    }
    const kitchen = await readKitchen(user.id);
    return { kitchen, save: () => writeKitchen(user.id, kitchen) };
  }

  function planSlots(plan) {
    const week = plan?.week || "";
    const table = plan?.weeks && typeof plan.weeks === "object" ? plan.weeks[week] || {} : {};
    return Object.entries(table).map(([key, slot]) => {
      const [day, meal] = String(key).split("-");
      const label = (PLAN_DAYS[day] || day) + " " + (meal || "");
      return { ...slot, label: label.trim() };
    });
  }

  app.put("/api/plan", async (req, res) => {
    if (!isPlainObject(req.body)) return res.status(400).json({ error: "The plan must be an object." });
    const slot = await planKitchen(req.user);
    slot.kitchen.plan = {
      week: typeof req.body.week === "string" ? req.body.week : "",
      weeks: isPlainObject(req.body.weeks) ? req.body.weeks : {},
    };
    await slot.save();
    res.json(slot.kitchen.plan);
  });

  app.post("/api/plan/shop", async (req, res) => {
    const slot = await planKitchen(req.user);
    slot.kitchen.shop = missingFromPlan(slot.kitchen.items, slot.kitchen.shop, planSlots(slot.kitchen.plan));
    await slot.save();
    res.json(slot.kitchen.shop);
  });

  const cookUndos = new Map();

  app.post("/api/cook", async (req, res) => {
    const slot = await collectionKitchen(req.user, "items");
    const result = cookDeduction(slot.kitchen.items, req.body?.lines);
    if (!result.ok) return res.status(409).json({ ask: result.ask });
    const entry = {
      id: randomUUID(),
      date: new Date().toISOString().slice(0, 10),
      name: text(req.body?.title) || "Cooked meal",
      kcal: Math.round(Number(req.body?.kcal) || 0),
      servings: Math.max(1, Number(req.body?.servings) || 1),
      at: Date.now(),
    };
    slot.kitchen.items = result.items;
    if (slot.shared) {
      await slot.save();
      const personal = await readKitchen(req.user.id);
      personal.log.push(entry);
      await writeKitchen(req.user.id, personal);
    } else {
      slot.kitchen.log.push(entry);
      await slot.save();
    }
    cookUndos.set(String(req.user.id), { items: result.before, logId: entry.id });
    res.json({ removed: result.removed, log: entry });
  });

  app.post("/api/cook/undo", async (req, res) => {
    const snap = cookUndos.get(String(req.user.id));
    if (!snap) return res.status(404).json({ message: "Nothing to undo." });
    const slot = await collectionKitchen(req.user, "items");
    slot.kitchen.items = snap.items;
    if (slot.shared) {
      await slot.save();
      const personal = await readKitchen(req.user.id);
      personal.log = personal.log.filter((entry) => entry.id !== snap.logId);
      await writeKitchen(req.user.id, personal);
    } else {
      slot.kitchen.log = slot.kitchen.log.filter((entry) => entry.id !== snap.logId);
      await slot.save();
    }
    cookUndos.delete(String(req.user.id));
    res.json({ ok: true });
  });

  const classCache = new Map();
  const categoryIds = StorageRules.CATEGORIES.map((cat) => cat.id);

  app.post("/api/storage/classify", async (req, res) => {
    const name = text(req.body?.name);
    if (!name) return res.status(400).json({ message: "Name the food." });
    const tags = Array.isArray(req.body?.categories_tags) ? req.body.categories_tags : [];
    const opened = !!req.body?.opened;
    const chosen = categoryIds.includes(req.body?.category) ? req.body.category : "";
    const local = StorageRules.describe(name, { tags, opened, category: chosen });
    if (local.source !== "unknown") return res.json(local);
    const key = StorageRules.normName(name);
    if (classCache.has(key)) return res.json(classCache.get(key));
    if (!process.env.ANTHROPIC_API_KEY && !options.chef) {
      classCache.set(key, local);
      return res.json(local);
    }
    try {
      const CategoryPick = z.object({ category: z.string() });
      const response = await (options.chef || getClient()).beta.messages.parse({
        model: MODEL,
        max_tokens: 200,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { format: betaZodOutputFormat(CategoryPick) },
        messages: [{
          role: "user",
          content: "Classify this grocery item into one category id: " + categoryIds.join(", ") + ". Item: " + name + ". JSON only: {\"category\":\"...\"}.",
        }],
      });
      const raw = response?.parsed_output?.category;
      const picked = categoryIds.includes(raw) ? raw : "";
      const info = picked ? { ...StorageRules.describe(name, { opened, category: picked }), source: "chef" } : local;
      classCache.set(key, info);
      res.json(info);
    } catch (err) {
      console.error("Storage classify failed", err.message);
      classCache.set(key, local);
      res.json(local);
    }
  });

  const shopUndos = new Map();

  app.post("/api/shop/buy", async (req, res) => {
    const slot = await collectionKitchen(req.user, "items");
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
    const buying = slot.kitchen.shop.filter((line) => (ids ? ids.includes(String(line.id)) : !!line.bought));
    const before = {
      items: slot.kitchen.items.map((item) => ({ ...item })),
      shop: slot.kitchen.shop.map((line) => ({ ...line })),
    };
    const counts = { fridge: 0, pantry: 0, freezer: 0 };
    for (const line of buying) {
      const placed = prepareShopLine(line);
      const unit = placed.unit || "pc";
      const qty = Number(placed.qty) > 0 ? Number(placed.qty) : 1;
      const same = slot.kitchen.items.find((item) => item.location === placed.location && StorageRules.normName(item.name) === StorageRules.normName(placed.name) && (item.unit || "") === unit);
      if (same) {
        same.qty = Math.round((Number(same.qty) + qty) * 1000) / 1000;
        same.fullQty = Math.max(same.qty, Number(same.fullQty) || 0);
        if (!same.category) same.category = placed.category;
      } else {
        slot.kitchen.items.push({
          id: randomUUID(),
          name: placed.name,
          qty,
          fullQty: qty,
          unit,
          location: placed.location,
          category: placed.category,
          storageFlag: placed.storageFlag || "",
          expires: StorageRules.useByPlan(placed.name, { category: placed.category, location: placed.location, opened: placed.opened }).date,
          addedAt: Date.now(),
        });
      }
      counts[placed.location] = (counts[placed.location] || 0) + 1;
    }
    const boughtIds = new Set(buying.map((line) => String(line.id)));
    slot.kitchen.shop = slot.kitchen.shop.filter((line) => !boughtIds.has(String(line.id)));
    await slot.save();
    if (buying.length) shopUndos.set(String(req.user.id), before);
    res.json({ counts, message: StorageRules.boughtSummary(counts) });
  });

  app.post("/api/shop/buy/undo", async (req, res) => {
    const snap = shopUndos.get(String(req.user.id));
    if (!snap) return res.status(404).json({ message: "Nothing to undo." });
    const slot = await collectionKitchen(req.user, "items");
    slot.kitchen.items = snap.items;
    slot.kitchen.shop = snap.shop;
    await slot.save();
    shopUndos.delete(String(req.user.id));
    res.json({ ok: true });
  });

  app.post("/api/items/:id/discard", async (req, res) => {
    const reason = req.body?.reason;
    if (!["used", "threw", "other"].includes(reason)) return res.status(400).json({ message: "Pick why this food is leaving." });
    const slot = await collectionKitchen(req.user, "items");
    const item = slot.kitchen.items.find((row) => row.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Not found." });
    const price = moneyAmount(item.price);
    slot.kitchen.history.push({
      id: randomUUID(),
      item: item.name,
      qty: Number(item.qty) || 0,
      unit: item.unit || "",
      reason,
      date: new Date().toISOString().slice(0, 10),
      ...(price > 0 ? { price } : {}),
    });
    slot.kitchen.items = slot.kitchen.items.filter((row) => row.id !== item.id);
    await slot.save();
    res.json({ ok: true });
  });

  app.get("/api/stats", async (req, res) => {
    const range = ["week", "month", "all"].includes(req.query.range) ? req.query.range : "week";
    const slot = await collectionKitchen(req.user, "items");
    const personal = slot.shared ? await readKitchen(req.user.id) : slot.kitchen;
    const takeout = Number(personal.prefs?.takeout);
    res.json(statsSummary(slot.kitchen.history, personal.log, range, new Date(), Number.isFinite(takeout) && takeout >= 0 ? takeout : 15));
  });

  app.post("/api/:col", async (req, res) => {
    const { col } = req.params;
    if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
    if (!isPlainObject(req.body)) return res.status(400).json({ error: "Send a JSON object." });
    const slot = await collectionKitchen(req.user, col);
    const doc = { ...req.body, id: safeId(req.body.id) || randomUUID() };
    if (col === "items") {
      const prepared = prepareStoredItem(null, doc);
      if (prepared.error) return res.status(400).json({ message: prepared.error });
      Object.assign(doc, prepared.item, { id: doc.id });
      if (slot.shared) doc.addedBy = req.user.fName;
    }
    if (col === "shop") Object.assign(doc, prepareShopLine(doc), { id: doc.id });
    slot.kitchen[col] = slot.kitchen[col].filter((d) => d.id !== doc.id);
    slot.kitchen[col].push(doc);
    await slot.save();
    res.status(201).json(doc);
  });

  app.patch("/api/:col/:id", async (req, res) => {
    const { col, id } = req.params;
    if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
    if (!isPlainObject(req.body)) return res.status(400).json({ error: "Send a JSON object." });
    const slot = await collectionKitchen(req.user, col);
    const doc = slot.kitchen[col].find((d) => d.id === id);
    if (!doc) return res.status(404).json({ error: "Not found." });
    const { id: _ignored, addedBy: _by, ...changes } = req.body;
    if (col === "items") {
      const prepared = prepareStoredItem(doc, { ...doc, ...changes });
      if (prepared.error) return res.status(400).json({ message: prepared.error });
      const keepId = doc.id;
      for (const key of Object.keys(doc)) if (key !== "id") delete doc[key];
      Object.assign(doc, prepared.item, { id: keepId });
    } else Object.assign(doc, changes);
    await slot.save();
    res.json(doc);
  });

  app.delete("/api/:col/:id", async (req, res) => {
    const { col, id } = req.params;
    if (!COLLECTIONS.has(col)) return res.status(404).json({ error: "Unknown list." });
    const slot = await collectionKitchen(req.user, col);
    const before = slot.kitchen[col].length;
    slot.kitchen[col] = slot.kitchen[col].filter((d) => d.id !== id);
    if (slot.kitchen[col].length === before) return res.status(404).json({ error: "Not found." });
    await slot.save();
    res.status(204).end();
  });

  return app;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
const self = fileURLToPath(import.meta.url);
const isDirect = entry && path.normalize(entry).toLowerCase() === path.normalize(self).toLowerCase();
if (isDirect) {
  const app = await createApp();
  app.listen(PORT, HOST, () => {
    console.log(`Larder is running at http://${HOST}:${PORT}`);
    if (!process.env.ANTHROPIC_API_KEY) console.log("Chef Claude is off until you add ANTHROPIC_API_KEY to .env.");
  });
}
