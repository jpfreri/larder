import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

const person = {
  fName: "Ada", lName: "Lovelace", email: "ada@example.com",
  username: "Ada", password: "pantry-key", confirmPassword: "pantry-key",
};
const milk = { name: "Milk", quantity: 1, unit: "gal", storage: "fridge", estimatedUseByDays: 7, calories: 240 };

function chef(parsed) {
  return { beta: { messages: { parse: async () => ({ parsed_output: parsed }) } } };
}

async function signedApp(parsed) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-receipt-"));
  const app = await createApp(dir, { chef: chef(parsed) });
  const ada = await request(app).post("/api/auth/register").send(person);
  return { app, ada, close: () => rm(dir, { recursive: true, force: true }) };
}

test("receipt route returns a validated list and rejects a bad photo reading", async () => {
  const good = await signedApp({ items: [milk, { name: "Tax", quantity: 1, unit: "pc", storage: "pantry", estimatedUseByDays: 0, calories: 0 }] });
  try {
    const missing = await request(good.app).post("/api/receipt").send({ image: "abc", mediaType: "image/jpeg" });
    assert.equal(missing.status, 401);
    const ok = await request(good.app).post("/api/receipt").set({ Authorization: "Bearer " + good.ada.body.token }).send({ image: "abc", mediaType: "image/jpeg" });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.items, [{ ...milk, category: "dairy" }]);
  } finally { await good.close(); }

  const bad = await signedApp({ items: [{ name: "Milk" }] });
  try {
    const res = await request(bad.app).post("/api/receipt").set({ Authorization: "Bearer " + bad.ada.body.token }).send({ image: "abc", mediaType: "image/jpeg" });
    assert.equal(res.status, 502);
    assert.equal(res.body.error, "That photo couldn't be read.");
  } finally { await bad.close(); }
});
