import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

async function freshApp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-admin-"));
  const app = await createApp(dir);
  return { app, dir, close: () => rm(dir, { recursive: true, force: true }) };
}

function auth(token) {
  return { Authorization: "Bearer " + token };
}

async function adminToken(app) {
  const res = await request(app).post("/api/auth/login").send({ username: "LarderA", password: "LarderAdmin!1" });
  assert.equal(res.status, 200);
  return res.body;
}

test("an admin can promote a user and the next request sees the new role", async () => {
  const { app, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    assert.equal(ada.status, 201);
    const before = await request(app).get("/api/admin/users").set(auth(ada.body.token));
    assert.equal(before.status, 403);
    const admin = await adminToken(app);
    const promoted = await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(admin.token)).send({ role: "admin" });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.body.role, "admin");
    assert.equal(promoted.body.password, undefined);
    assert.equal(promoted.body.passwordHash, undefined);
    assert.equal(promoted.body.token, undefined);
    const after = await request(app).get("/api/admin/users").set(auth(ada.body.token));
    assert.equal(after.status, 200);
  } finally { await close(); }
});

test("demoting an admin makes the admin list return 403", async () => {
  const { app, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    const admin = await adminToken(app);
    await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(admin.token)).send({ role: "admin" });
    const demoted = await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(admin.token)).send({ role: "user" });
    assert.equal(demoted.status, 200);
    assert.equal(demoted.body.role, "user");
    const blocked = await request(app).get("/api/admin/users").set(auth(ada.body.token));
    assert.equal(blocked.status, 403);
  } finally { await close(); }
});

test("only an admin can change roles or delete accounts", async () => {
  const { app, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    const admin = await adminToken(app);
    const patch = await request(app).patch("/api/admin/users/" + admin.userId + "/role").set(auth(ada.body.token)).send({ role: "user" });
    assert.equal(patch.status, 403);
    const del = await request(app).delete("/api/admin/users/" + admin.userId).set(auth(ada.body.token));
    assert.equal(del.status, 403);
    const noToken = await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").send({ role: "admin" });
    assert.equal(noToken.status, 401);
    const noTokenDelete = await request(app).delete("/api/admin/users/" + ada.body.userId);
    assert.equal(noTokenDelete.status, 401);
    const missing = await request(app).patch("/api/admin/users/9999/role").set(auth(admin.token)).send({ role: "admin" });
    assert.equal(missing.status, 404);
  } finally { await close(); }
});

test("an admin cannot change themselves, LarderA, or the last admin", async () => {
  const { app, dir, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send({
      ...person, fName: "Grace", lName: "Hopper", email: "grace@example.com", username: "grace",
    });
    const admin = await adminToken(app);
    await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(admin.token)).send({ role: "admin" });
    const self = await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(ada.body.token)).send({ role: "user" });
    assert.equal(self.status, 400);
    assert.equal(self.body.message, "You can't change your own account here.");
    const selfDelete = await request(app).delete("/api/admin/users/" + ada.body.userId).set(auth(ada.body.token));
    assert.equal(selfDelete.status, 400);
    assert.equal(selfDelete.body.message, "You can't change your own account here.");
    const main = await request(app).patch("/api/admin/users/" + admin.userId + "/role").set(auth(ada.body.token)).send({ role: "user" });
    assert.equal(main.status, 400);
    assert.equal(main.body.message, "The main admin account can't be changed.");
    const mainDelete = await request(app).delete("/api/admin/users/" + admin.userId).set(auth(ada.body.token));
    assert.equal(mainDelete.status, 400);
    assert.equal(mainDelete.body.message, "The main admin account can't be changed.");

    const accountsFile = path.join(dir, "accounts.json");
    const accounts = JSON.parse(await readFile(accountsFile, "utf8"));
    accounts.find((u) => u.username === "lardera").role = "user";
    await writeFile(accountsFile, JSON.stringify(accounts));
    const last = await request(app).patch("/api/admin/users/" + ada.body.userId + "/role").set(auth(ada.body.token)).send({ role: "user" });
    assert.equal(last.status, 400);
    assert.equal(last.body.message, "Larder needs at least one admin.");
    const lastDelete = await request(app).delete("/api/admin/users/" + ada.body.userId).set(auth(ada.body.token));
    assert.equal(lastDelete.status, 400);
    assert.equal(lastDelete.body.message, "Larder needs at least one admin.");
  } finally { await close(); }
});

test("delete removes the account, sessions, and kitchen, and keeps a backup", async () => {
  const { app, dir, close } = await freshApp();
  try {
    const ada = await request(app).post("/api/auth/register").send(person);
    await request(app).post("/api/items").set(auth(ada.body.token)).send({ name: "Secret Eggs", qty: 6 });
    const grace = await request(app).post("/api/auth/register").send({
      ...person, fName: "Grace", lName: "Hopper", email: "grace@example.com", username: "grace",
    });
    const accounts = JSON.parse(await readFile(path.join(dir, "accounts.json"), "utf8"));
    const graceRow = accounts.find((u) => u.username === "grace");
    graceRow.createdAt = "2020-01-01T00:00:00.000Z";
    const adaRow = accounts.find((u) => u.username === "ada");
    adaRow.createdAt = "2024-01-01T00:00:00.000Z";
    await writeFile(path.join(dir, "accounts.json"), JSON.stringify(accounts));
    await mkdir(path.join(dir, "households"), { recursive: true });
    await writeFile(path.join(dir, "households.json"), JSON.stringify([{
      id: "home",
      name: "Home",
      ownerId: ada.body.userId,
      memberIds: [ada.body.userId, grace.body.userId],
      invites: [{ username: "ada" }, { username: "grace" }],
    }]));
    await writeFile(path.join(dir, "households", "home.json"), JSON.stringify({ items: [{ name: "Shared" }] }));

    const admin = await adminToken(app);
    const gone = await request(app).delete("/api/admin/users/" + ada.body.userId).set(auth(admin.token));
    assert.equal(gone.status, 204);
    const login = await request(app).post("/api/auth/login").send({ username: "ada", password: "pantry-key" });
    assert.equal(login.status, 401);
    const state = await request(app).get("/api/state").set(auth(ada.body.token));
    assert.equal(state.status, 401);
    await assert.rejects(access(path.join(dir, "users", ada.body.userId + ".json")));
    const backups = await readdir(path.join(dir, "deleted"));
    assert.equal(backups.some((name) => name.startsWith(ada.body.userId + "-") && name.endsWith(".json")), true);
    const house = JSON.parse(await readFile(path.join(dir, "households.json"), "utf8"));
    assert.equal(house.length, 1);
    assert.equal(house[0].ownerId, grace.body.userId);
    assert.deepEqual(house[0].memberIds, [grace.body.userId]);
    const log = JSON.parse(await readFile(path.join(dir, "admin-log.json"), "utf8"));
    assert.equal(log.at(-1).action, "delete");
    assert.equal(log.at(-1).targetUserId, ada.body.userId);
    assert.equal(log.at(-1).adminId, admin.userId);

    const last = await request(app).delete("/api/admin/users/" + grace.body.userId).set(auth(admin.token));
    assert.equal(last.status, 204);
    const left = JSON.parse(await readFile(path.join(dir, "households.json"), "utf8"));
    assert.deepEqual(left, []);
    await assert.rejects(access(path.join(dir, "households", "home.json")));
  } finally { await close(); }
});
