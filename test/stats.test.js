import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp, statsSummary } from "../server.js";

test("used vs wasted counts and money totals are correct", async () => {
  const now = new Date("2026-12-02T15:00:00Z");
  const history = [
    { item: "Milk", qty: 1, reason: "threw", date: "2026-12-02", price: 4 },
    { item: "Yogurt", qty: 1, reason: "threw", date: "2026-10-01", price: 2 },
    { item: "Bread", qty: 1, reason: "used", date: "2026-12-02", price: 3 },
    { item: "Soup", qty: 1, reason: "other", date: "2026-12-02", price: 9 },
  ];
  const log = [{ date: "2026-12-02", name: "Soup", kcal: 100 }];
  const week = statsSummary(history, log, "week", now, 15);
  assert.equal(week.used, 1);
  assert.equal(week.wasted, 1);
  assert.equal(week.moneyWasted, 4);
  assert.equal(week.moneySaved, 15);
  const all = statsSummary(history, log, "all", now, 15);
  assert.equal(all.used, 1);
  assert.equal(all.wasted, 2);
  assert.equal(all.moneyWasted, 6);
  assert.equal(all.moneySaved, 15);

  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-stats-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    const spinach = await request(app).post("/api/items").set(auth).send({ name: "Spinach", qty: 1, unit: "pc", location: "fridge", price: 3 });
    const milk = await request(app).post("/api/items").set(auth).send({ name: "Milk", qty: 1, unit: "gal", location: "fridge", price: 4.5 });
    const bread = await request(app).post("/api/items").set(auth).send({ name: "Bread", qty: 1, unit: "pc", location: "pantry", price: 2 });
    const rice = await request(app).post("/api/items").set(auth).send({ name: "Rice", qty: 2, unit: "cup", location: "pantry" });
    assert.equal((await request(app).post("/api/items/" + spinach.body.id + "/discard").set(auth).send({ reason: "used" })).status, 200);
    assert.equal((await request(app).post("/api/items/" + milk.body.id + "/discard").set(auth).send({ reason: "threw" })).status, 200);
    assert.equal((await request(app).post("/api/items/" + bread.body.id + "/discard").set(auth).send({ reason: "other" })).status, 200);
    const cooked = await request(app).post("/api/cook").set(auth).send({
      title: "Rice", kcal: 200, servings: 1,
      lines: [{ itemId: rice.body.id, qty: 1, unit: "cup" }],
    });
    assert.equal(cooked.status, 200);
    const stats = await request(app).get("/api/stats?range=all").set(auth);
    assert.equal(stats.status, 200);
    assert.equal(stats.body.used, 1);
    assert.equal(stats.body.wasted, 1);
    assert.equal(stats.body.moneyWasted, 4.5);
    assert.equal(stats.body.moneySaved, 15);
    await request(app).put("/api/prefs").set(auth).send({ takeout: 10 });
    const cheaper = await request(app).get("/api/stats?range=all").set(auth);
    assert.equal(cheaper.body.moneySaved, 10);
    assert.equal(cheaper.body.used, 1);
    assert.equal(cheaper.body.wasted, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
