import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcrypt";
import request from "supertest";
import { createApp } from "../server.js";

const person = {
  fName: "Ada",
  lName: "Lovelace",
  email: "ada@example.com",
  username: "Ada",
  password: "pantry-key",
  confirmPassword: "pantry-key",
};

async function freshApp(extra) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-auth-"));
  if (extra) await extra(dir);
  const app = await createApp(dir);
  return { app, dir, close: () => rm(dir, { recursive: true, force: true }) };
}

function auth(token) {
  return { Authorization: "Bearer " + token };
}

test("register with valid info returns a token and stores a bcrypt hash", async () => {
  const { app, dir, close } = await freshApp();
  try {
    const res = await request(app).post("/api/auth/register").send({ ...person, role: "admin" });
    assert.equal(res.status, 201);
    assert.equal(res.body.username, "ada");
    assert.equal(res.body.email, "ada@example.com");
    assert.equal(res.body.fName, "Ada");
    assert.equal(res.body.lName, "Lovelace");
    assert.equal(res.body.role, "user");
    assert.equal(typeof res.body.userId, "number");
    assert.equal(typeof res.body.token, "string");
    assert.equal(res.body.password, undefined);
    assert.equal(res.body.passwordHash, undefined);
    const accounts = JSON.parse(await readFile(path.join(dir, "accounts.json"), "utf8"));
    const saved = accounts.find((u) => u.username === "ada");
    assert.ok(saved.passwordHash.startsWith("$2"));
    assert.equal(await bcrypt.compare("pantry-key", saved.passwordHash), true);
    const kitchen = await request(app).get("/api/state").set(auth(res.body.token));
    assert.deepEqual(kitchen.body.items, []);
    assert.deepEqual(kitchen.body.log, []);
    assert.deepEqual(kitchen.body.saved, []);
    assert.deepEqual(kitchen.body.water, []);
    assert.deepEqual(kitchen.body.shop, []);
  } finally { await close(); }
});

test("register rejects missing, invalid, and short fields", async () => {
  const { app, close } = await freshApp();
  try {
    const cases = [
      [{ ...person, email: "" }, "Email is required."],
      [{ ...person, email: "not-an-email" }, "Enter a valid email address."],
      [{ ...person, password: "short", confirmPassword: "short" }, "Password must be at least 8 characters."],
      [{ ...person, username: "   " }, "Username is required."],
      [{ ...person, fName: "  " }, "First name is required."],
      [{ ...person, lName: "" }, "Last name is required."],
      [{ ...person, password: "   ", confirmPassword: "   " }, "Password is required."],
      [{ ...person, confirmPassword: "different1" }, "Passwords do not match."],
    ];
    for (const [body, message] of cases) {
      const res = await request(app).post("/api/auth/register").send(body);
      assert.equal(res.status, 400, message);
      assert.equal(res.body.message, message);
    }
  } finally { await close(); }
});

test("duplicate username and duplicate email are rejected", async () => {
  const { app, close } = await freshApp();
  try {
    const first = await request(app).post("/api/auth/register").send(person);
    assert.equal(first.status, 201);
    const sameName = await request(app).post("/api/auth/register").send({ ...person, email: "other@example.com", username: "ADA" });
    assert.equal(sameName.status, 400);
    assert.equal(sameName.body.message, "Username is already taken.");
    const sameEmail = await request(app).post("/api/auth/register").send({ ...person, email: "Ada@Example.com", username: "ada2" });
    assert.equal(sameEmail.status, 400);
    assert.equal(sameEmail.body.message, "Email is already registered.");
  } finally { await close(); }
});

test("login accepts the right password and rejects the wrong one", async () => {
  const { app, close } = await freshApp();
  try {
    await request(app).post("/api/auth/register").send(person);
    const bad = await request(app).post("/api/auth/login").send({ username: "ada", password: "wrong-password" });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.message, "Invalid username or password.");
    const missing = await request(app).post("/api/auth/login").send({ username: "nobody", password: "pantry-key" });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.message, "Invalid username or password.");
    const ok = await request(app).post("/api/auth/login").send({ username: "Ada", password: "pantry-key" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.username, "ada");
    assert.equal(typeof ok.body.token, "string");
    assert.equal(ok.body.passwordHash, undefined);
  } finally { await close(); }
});

test("a second login reuses the same non-expired session", async () => {
  const { app, dir, close } = await freshApp();
  try {
    await request(app).post("/api/auth/register").send(person);
    const first = await request(app).post("/api/auth/login").send({ username: "ada", password: "pantry-key" });
    const second = await request(app).post("/api/auth/login").send({ username: "ada", password: "pantry-key" });
    assert.equal(second.status, 200);
    assert.equal(second.body.token, first.body.token);
    const sessions = JSON.parse(await readFile(path.join(dir, "sessions.json"), "utf8"));
    const mine = sessions.filter((s) => s.token === first.body.token);
    assert.equal(mine.length, 1);
    assert.ok(new Date(mine[0].expirationDate).getTime() > Date.now());
  } finally { await close(); }
});

test("state rejects a missing token and an expired token", async () => {
  const { app, dir, close } = await freshApp();
  try {
    const health = await request(app).get("/api/health");
    assert.equal(health.status, 200);
    const none = await request(app).get("/api/state");
    assert.equal(none.status, 401);
    assert.equal(none.body.message, "Please sign in again.");
    const created = await request(app).post("/api/auth/register").send(person);
    const sessionsFile = path.join(dir, "sessions.json");
    const sessions = JSON.parse(await readFile(sessionsFile, "utf8"));
    sessions[0].expirationDate = new Date(Date.now() - 1000).toISOString();
    await writeFile(sessionsFile, JSON.stringify(sessions));
    const expired = await request(app).get("/api/state").set(auth(created.body.token));
    assert.equal(expired.status, 401);
    assert.equal(expired.body.message, "Please sign in again.");
  } finally { await close(); }
});

test("logout deletes the session", async () => {
  const { app, close } = await freshApp();
  try {
    const created = await request(app).post("/api/auth/register").send(person);
    const open = await request(app).get("/api/state").set(auth(created.body.token));
    assert.equal(open.status, 200);
    const bye = await request(app).post("/api/auth/logout").set(auth(created.body.token));
    assert.equal(bye.status, 204);
    const closed = await request(app).get("/api/state").set(auth(created.body.token));
    assert.equal(closed.status, 401);
    assert.equal(closed.body.message, "Please sign in again.");
  } finally { await close(); }
});

test("one user cannot read or change another user's kitchen", async () => {
  const { app, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    const grace = await request(app).post("/api/auth/register").send({
      ...person, fName: "Grace", lName: "Hopper", email: "grace@example.com", username: "grace",
    });
    const added = await request(app).post("/api/items").set(auth(ada.body.token)).send({ name: "Eggs", qty: 12 });
    assert.equal(added.status, 201);
    await request(app).post("/api/saved").set(auth(ada.body.token)).send({ title: "Omelette" });
    await request(app).post("/api/shop").set(auth(ada.body.token)).send({ name: "Butter" });
    await request(app).put("/api/prefs").set(auth(ada.body.token)).send({ diet: "vegetarian" });
    const other = await request(app).get("/api/state").set(auth(grace.body.token));
    assert.deepEqual(other.body.items, []);
    assert.deepEqual(other.body.saved, []);
    assert.deepEqual(other.body.shop, []);
    assert.deepEqual(other.body.prefs, {});
    const patch = await request(app).patch("/api/items/" + added.body.id).set(auth(grace.body.token)).send({ qty: 1 });
    assert.equal(patch.status, 404);
    const del = await request(app).delete("/api/items/" + added.body.id).set(auth(grace.body.token));
    assert.equal(del.status, 404);
    const still = await request(app).get("/api/state").set(auth(ada.body.token));
    assert.equal(still.body.items.length, 1);
    assert.equal(still.body.items[0].name, "Eggs");
    assert.equal(still.body.prefs.diet, "vegetarian");
  } finally { await close(); }
});

test("the built-in admin can sign in and receives the old kitchen", async () => {
  const { app, dir, close } = await freshApp(async (folder) => {
    await writeFile(path.join(folder, "larder.json"), JSON.stringify({
      items: [{ id: "milk", name: "Milk", qty: 1 }], log: [], saved: [], water: [], prefs: { servings: 2 },
    }));
  });
  try {
    const admin = await request(app).post("/api/auth/login").send({ username: "LarderA", password: "LarderAdmin!1" });
    assert.equal(admin.status, 200);
    assert.equal(admin.body.role, "admin");
    assert.equal(admin.body.username, "lardera");
    assert.equal(admin.body.fName, "Larder");
    assert.equal(admin.body.lName, "Admin");
    assert.equal(admin.body.email, "admin@larder.local");
    const kitchen = await request(app).get("/api/state").set(auth(admin.body.token));
    assert.equal(kitchen.body.items[0].name, "Milk");
    assert.equal(kitchen.body.prefs.servings, 2);
    const copy = JSON.parse(await readFile(path.join(dir, "larder.pre-users.json"), "utf8"));
    assert.equal(copy.items[0].name, "Milk");
    await assert.rejects(access(path.join(dir, "larder.json")));
  } finally { await close(); }
});

const SAMPLE_NAMES = ["eggs", "milk", "cheddar cheese", "spinach", "bell pepper", "chicken breast", "onion", "garlic", "pasta", "rice", "canned tomatoes", "olive oil", "black beans", "tortillas", "frozen peas"];

test("TestU can sign in to the sample kitchen and a restart does not change it", async () => {
  const { app, dir, close } = await freshApp();
  try {
    const login = await request(app).post("/api/auth/login").send({ username: "TestU", password: "TestUser1!" });
    assert.equal(login.status, 200);
    assert.equal(login.body.username, "testu");
    assert.equal(login.body.role, "user");
    assert.equal(login.body.fName, "Test");
    assert.equal(login.body.lName, "User");
    assert.equal(login.body.email, "test@larder.local");
    const first = await request(app).get("/api/state").set(auth(login.body.token));
    assert.deepEqual(first.body.items.map((i) => i.name), SAMPLE_NAMES);
    const eggs = first.body.items[0];
    const patched = await request(app).patch("/api/items/" + eggs.id).set(auth(login.body.token)).send({ qty: 3 });
    assert.equal(patched.status, 200);
    const restarted = await createApp(dir);
    const again = await request(restarted).post("/api/auth/login").send({ username: "testu", password: "TestUser1!" });
    const second = await request(restarted).get("/api/state").set(auth(again.body.token));
    assert.deepEqual(second.body.items.map((i) => i.name), SAMPLE_NAMES);
    assert.equal(second.body.items.find((i) => i.id === eggs.id).qty, 3);
  } finally { await close(); }
});

test("only an admin can list users", async () => {
  const { app, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    await request(app).post("/api/items").set(auth(ada.body.token)).send({ name: "Eggs", qty: 6 });
    const admin = await request(app).post("/api/auth/login").send({ username: "LarderA", password: "LarderAdmin!1" });
    const list = await request(app).get("/api/admin/users").set(auth(admin.body.token));
    assert.equal(list.status, 200);
    const row = list.body.find((u) => u.username === "ada");
    assert.equal(row.fName, "Ada");
    assert.equal(row.lName, "Lovelace");
    assert.equal(row.email, "ada@example.com");
    assert.equal(row.role, "user");
    assert.equal(row.itemCount, 1);
    assert.equal(typeof row.createdAt, "string");
    assert.ok(row.lastSignIn);
    assert.equal(JSON.stringify(list.body).includes("password"), false);
    assert.equal(JSON.stringify(list.body).includes("token"), false);
    const blocked = await request(app).get("/api/admin/users").set(auth(ada.body.token));
    assert.equal(blocked.status, 403);
    const hidden = await request(app).get("/api/admin/users");
    assert.equal(hidden.status, 401);
    assert.equal(hidden.body.message, "Please sign in again.");
  } finally { await close(); }
});
