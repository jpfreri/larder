import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

test("cook deducts quantities, converts units, removes empty items, logs calories, and undo restores", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-cook-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    const flour = await request(app).post("/api/items").set(auth).send({ name: "Flour", qty: 1, unit: "lb", location: "pantry" });
    const milk = await request(app).post("/api/items").set(auth).send({ name: "Milk", qty: 1, unit: "cup", location: "fridge" });
    const butter = await request(app).post("/api/items").set(auth).send({ name: "Butter", qty: 2, unit: "oz", location: "fridge" });
    const eggs = await request(app).post("/api/items").set(auth).send({ name: "Eggs", qty: 6, unit: "pc", location: "fridge" });
    const blocked = await request(app).post("/api/cook").set(auth).send({
      title: "Omelet", kcal: 200,
      lines: [{ itemId: eggs.body.id, qty: 1, unit: "oz" }],
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.ask[0].haveUnit, "pc");
    const cooked = await request(app).post("/api/cook").set(auth).send({
      title: "Biscuits", kcal: 480, servings: 2,
      lines: [
        { itemId: flour.body.id, qty: 8, unit: "oz" },
        { itemId: milk.body.id, qty: 4, unit: "tbsp" },
        { itemId: butter.body.id, qty: 2, unit: "oz" },
      ],
    });
    assert.equal(cooked.status, 200);
    assert.equal(cooked.body.log.kcal, 480);
    assert.deepEqual(cooked.body.removed.map((item) => item.name), ["Butter"]);
    const state = await request(app).get("/api/state").set(auth);
    const left = Object.fromEntries(state.body.items.map((item) => [item.name, item.qty]));
    assert.equal(left.Flour, 0.5);
    assert.equal(left.Milk, 0.75);
    assert.equal(left.Butter, undefined);
    assert.equal(left.Eggs, 6);
    assert.equal(state.body.log.some((entry) => entry.name === "Biscuits" && entry.kcal === 480), true);
    const undo = await request(app).post("/api/cook/undo").set(auth).send({});
    assert.equal(undo.status, 200);
    const restored = await request(app).get("/api/state").set(auth);
    const back = Object.fromEntries(restored.body.items.map((item) => [item.name, item.qty]));
    assert.equal(back.Flour, 1);
    assert.equal(back.Milk, 1);
    assert.equal(back.Butter, 2);
    assert.equal(restored.body.log.some((entry) => entry.name === "Biscuits"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
