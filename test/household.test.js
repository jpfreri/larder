import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

function person(username, email) {
  return {
    fName: username[0].toUpperCase() + username.slice(1),
    lName: "Cook",
    email,
    username,
    password: "pantry-key",
    confirmPassword: "pantry-key",
  };
}

test("household invite and accept shares inventory, outsiders get 404, and leaving empties the kitchen", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-house-"));
  const app = await createApp(dir);
  const auth = (token) => ({ Authorization: "Bearer " + token });
  try {
    const ada = await request(app).post("/api/auth/register").send(person("ada", "ada@example.com"));
    const grace = await request(app).post("/api/auth/register").send(person("grace", "grace@example.com"));
    const bob = await request(app).post("/api/auth/register").send(person("bob", "bob@example.com"));
    assert.equal(ada.status, 201);
    const house = await request(app).post("/api/household").set(auth(ada.body.token)).send({ name: "Home" });
    assert.equal(house.status, 201);
    const milk = await request(app).post("/api/items").set(auth(ada.body.token)).send({ name: "Milk", qty: 1, unit: "gal", location: "fridge" });
    assert.equal(milk.status, 201);
    assert.equal(milk.body.addedBy, "Ada");
    const invite = await request(app).post("/api/household/invite").set(auth(ada.body.token)).send({ username: "grace" });
    assert.equal(invite.status, 201);
    const pending = await request(app).get("/api/state").set(auth(grace.body.token));
    assert.equal(pending.body.invites.length, 1);
    assert.equal(pending.body.invites[0].name, "Home");
    assert.equal(pending.body.items.length, 0);
    const joined = await request(app).post("/api/household/accept").set(auth(grace.body.token)).send({ id: pending.body.invites[0].id });
    assert.equal(joined.status, 200);
    const shared = await request(app).get("/api/state").set(auth(grace.body.token));
    assert.equal(shared.body.items.some((item) => item.name === "Milk" && item.addedBy === "Ada"), true);
    const outsider = await request(app).post("/api/household/invite").set(auth(bob.body.token)).send({ username: "ada" });
    assert.equal(outsider.status, 404);
    const left = await request(app).post("/api/household/leave").set(auth(grace.body.token));
    assert.equal(left.status, 204);
    const alone = await request(app).get("/api/state").set(auth(grace.body.token));
    assert.deepEqual(alone.body.items, []);
    assert.deepEqual(alone.body.shop, []);
    assert.equal(alone.body.household, null);
    const still = await request(app).get("/api/state").set(auth(ada.body.token));
    assert.equal(still.body.items.some((item) => item.name === "Milk"), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
