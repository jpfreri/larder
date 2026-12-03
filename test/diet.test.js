import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

test("dietary profile is included in the chef prompt", async () => {
  let prompt = "";
  const chef = { beta: { messages: { parse: async (body) => { prompt = body.messages[0].content; return { parsed_output: { recipes: [] } }; } } } };
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-diet-"));
  const app = await createApp(dir, { chef });
  const auth = (token) => ({ Authorization: "Bearer " + token });
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com", username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const grace = await request(app).post("/api/auth/register").send({
      fName: "Grace", lName: "Hopper", email: "grace@example.com", username: "grace", password: "pantry-key", confirmPassword: "pantry-key",
    });
    await request(app).put("/api/prefs").set(auth(ada.body.token)).send({ allergies: ["peanuts"], diet: "vegan", goal: 1800 });
    const alone = await request(app).post("/api/chef").set(auth(ada.body.token)).send({ prompt: "Make dinner" });
    assert.equal(alone.status, 200);
    assert.match(prompt, /never include peanuts/);
    const house = await request(app).post("/api/household").set(auth(ada.body.token)).send({ name: "Home" });
    assert.equal(house.status, 201);
    await request(app).post("/api/household/invite").set(auth(ada.body.token)).send({ username: "grace" });
    const pending = await request(app).get("/api/state").set(auth(grace.body.token));
    await request(app).post("/api/household/accept").set(auth(grace.body.token)).send({ id: pending.body.invites[0].id });
    await request(app).put("/api/prefs").set(auth(grace.body.token)).send({ allergies: ["shellfish"] });
    prompt = "";
    const shared = await request(app).post("/api/chef").set(auth(ada.body.token)).send({ prompt: "Make dinner" });
    assert.equal(shared.status, 200);
    assert.match(prompt, /never include peanuts, shellfish|never include shellfish, peanuts/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("chef streams each finished dish", async () => {
  const dish = { title: "Rice soup", ingredients: [{ name: "Rice", grams_per_serving: 100 }] };
  const chef = { beta: { messages: { parse: async () => ({ parsed_output: { recipes: [dish] } }) } } };
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-chef-"));
  const app = await createApp(dir, { chef });
  try {
    const ada = await request(app).post("/api/auth/register").send({
      fName: "Ada", lName: "Lovelace", email: "ada@example.com", username: "ada", password: "pantry-key", confirmPassword: "pantry-key",
    });
    const res = await request(app).post("/api/chef").set({ Authorization: "Bearer " + ada.body.token }).send({ prompt: "Make dinner" });
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /text\/event-stream/);
    assert.match(res.text, /event: dish/);
    assert.match(res.text, /Rice soup/);
    assert.match(res.text, /event: done/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
