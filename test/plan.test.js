import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

test("planner shopping list adds only missing ingredients and merges duplicates", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-plan-"));
  const app = await createApp(dir);
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com",
      username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const auth = { Authorization: "Bearer " + ada.body.token };
    await request(app).post("/api/items").set(auth).send({ name: "Milk", qty: 1, unit: "cup", location: "fridge" });
    await request(app).post("/api/items").set(auth).send({ name: "Rice", qty: 1, unit: "cup", location: "pantry" });
    await request(app).post("/api/shop").set(auth).send({ name: "Bread", qty: 1, unit: "pc", recipes: ["Already"] });
    const plan = await request(app).put("/api/plan").set(auth).send({
      week: "2026-11-30",
      weeks: {
        "2026-11-30": {
          "tue-dinner": {
            title: "Soup",
            servings: 1,
            ingredients: [
              { name: "Milk", quantity: 2, unit: "cup" },
              { name: "Eggs", quantity: 2, unit: "pc" },
              { name: "Rice", quantity: 1, unit: "cup" },
            ],
          },
          "wed-breakfast": {
            title: "Oats",
            servings: 2,
            ingredients: [
              { name: "Milk", quantity: 1, unit: "cup" },
              { name: "Bread", quantity: 1, unit: "pc" },
            ],
          },
        },
      },
    });
    assert.equal(plan.status, 200);
    const shop = await request(app).post("/api/plan/shop").set(auth);
    assert.equal(shop.status, 200);
    const milk = shop.body.find((line) => line.name === "Milk");
    const eggs = shop.body.find((line) => line.name === "Eggs");
    const rice = shop.body.find((line) => line.name === "Rice");
    const bread = shop.body.filter((line) => line.name === "Bread");
    assert.equal(milk.qty, 3);
    assert.equal(milk.tag, "for Tue dinner, Wed breakfast");
    assert.equal(eggs.qty, 2);
    assert.equal(eggs.tag, "for Tue dinner");
    assert.equal(rice, undefined);
    assert.equal(bread.length, 1);
    assert.equal(bread[0].qty, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
