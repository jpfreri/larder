import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import request from "supertest";
import { createApp } from "../server.js";

const rulesContext = vm.createContext({ console });
vm.runInContext(readFileSync(new URL("../storage-rules.js", import.meta.url), "utf8"), rulesContext, { filename: "storage-rules.js" });
const rules = rulesContext.StorageRules;

test("classification picks the category, default area, and unknown flag", () => {
  const milk = rules.describe("milk");
  assert.equal(milk.category, "dairy");
  assert.equal(milk.location, "fridge");
  const rice = rules.describe("rice");
  assert.equal(rice.category, "dry");
  assert.equal(rice.location, "pantry");
  const peas = rules.describe("frozen peas");
  assert.equal(peas.category, "frozen");
  assert.equal(peas.location, "freezer");
  const chicken = rules.describe("chicken breast");
  assert.equal(chicken.category, "meat");
  assert.equal(chicken.location, "fridge");
  assert.equal(chicken.areas.includes("freezer"), true);
  const unknown = rules.describe("mystery crunch");
  assert.equal(unknown.category, "other");
  assert.equal(unknown.location, "pantry");
  assert.equal(unknown.flag, "check storage");
  assert.equal(rules.describe("ketchup", { opened: true }).areas.join(","), "fridge");
  assert.equal(rules.describe("Whole milk", { tags: ["en:cheeses"] }).category, "dairy");
});

test("the use-by hint and the filled-in date count the same days", () => {
  const now = new Date(2026, 11, 2);
  const plan = rules.useByPlan("Greek yogurt", {}, now);
  assert.equal(plan.days, 7);
  assert.equal(plan.date, "2026-12-09");
  const mentioned = Number((plan.hint.match(/(\d+) day/) || [])[1]);
  assert.equal(mentioned, plan.days);
  assert.equal(plan.date, rules.addDays(null, plan.days, now));
});

test("storage API rejects milk in the pantry and ice cream in the fridge", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-storage-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    const milk = await request(app).post("/api/items").set(auth).send({ name: "Milk", qty: 1, unit: "gal", location: "pantry" });
    assert.equal(milk.status, 400);
    assert.equal(milk.body.message, "Milk can't be stored in the Pantry.");
    const ice = await request(app).post("/api/items").set(auth).send({ name: "Ice cream", qty: 1, unit: "pc", location: "fridge" });
    assert.equal(ice.status, 400);
    assert.equal(ice.body.message, "Ice cream can't be stored in the Fridge.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buying shopping list items sends each to its area and merges duplicates", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-buy-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    await request(app).post("/api/items").set(auth).send({ name: "Milk", qty: 1, unit: "gal", location: "fridge" });
    const milk = await request(app).post("/api/shop").set(auth).send({ name: "Milk", qty: 1, unit: "gal" });
    const rice = await request(app).post("/api/shop").set(auth).send({ name: "Rice", qty: 2, unit: "cup" });
    const peas = await request(app).post("/api/shop").set(auth).send({ name: "Frozen peas", qty: 1, unit: "lb" });
    const bought = await request(app).post("/api/shop/buy").set(auth).send({ ids: [milk.body.id, rice.body.id, peas.body.id] });
    assert.equal(bought.status, 200);
    assert.equal(bought.body.message, "Added 1 to Fridge, 1 to Pantry, 1 to Freezer.");
    const state = await request(app).get("/api/state").set(auth);
    const byName = Object.fromEntries(state.body.items.map((item) => [item.name, item]));
    assert.equal(byName.Milk.location, "fridge");
    assert.equal(byName.Milk.qty, 2);
    assert.equal(byName.Rice.location, "pantry");
    assert.equal(byName["Frozen peas"].location, "freezer");
    assert.equal(state.body.shop.length, 0);
    const undone = await request(app).post("/api/shop/buy/undo").set(auth).send({});
    assert.equal(undone.status, 200);
    const restored = await request(app).get("/api/state").set(auth);
    const milkAgain = restored.body.items.find((item) => item.name === "Milk");
    assert.equal(milkAgain.qty, 1);
    assert.equal(restored.body.shop.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("moving meat to the freezer extends the use-by date and opened ketchup must be in the fridge", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-freeze-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    const chicken = await request(app).post("/api/items").set(auth).send({
      name: "Chicken breast", qty: 1, unit: "lb", location: "fridge", expires: "2026-12-10",
    });
    const moved = await request(app).patch("/api/items/" + chicken.body.id).set(auth).send({ location: "freezer" });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.expires, "2027-03-10");
    assert.match(moved.body.storageTag, /^frozen on \d{4}-\d{2}-\d{2}$/);
    const ketchup = await request(app).post("/api/items").set(auth).send({ name: "Ketchup", qty: 1, unit: "pc", location: "pantry" });
    assert.equal(ketchup.status, 201);
    const opened = await request(app).patch("/api/items/" + ketchup.body.id).set(auth).send({ opened: true });
    assert.equal(opened.status, 400);
    assert.equal(opened.body.message, "Ketchup can't be stored in the Pantry.");
    const cold = await request(app).patch("/api/items/" + ketchup.body.id).set(auth).send({ opened: true, location: "fridge" });
    assert.equal(cold.status, 200);
    assert.equal(cold.body.location, "fridge");
    assert.equal(cold.body.opened, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
