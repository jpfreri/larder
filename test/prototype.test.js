import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp } from "../server.js";

test("the prototype serves an installable app shell", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "larder-prototype-"));
  const app = await createApp(dir);
  try {
    const manifest = await request(app).get("/manifest.webmanifest");
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers["content-type"], /manifest/);
    assert.equal(manifest.body.display, "standalone");
    assert.equal(manifest.body.start_url, "/");
    const icon = await request(app).get("/icons/icon-192.png");
    assert.equal(icon.status, 200);
    assert.match(icon.headers["content-type"], /image\/png/);
    const worker = await request(app).get("/sw.js");
    assert.equal(worker.status, 200);
    assert.match(worker.text, /larder-shell/);
    const page = await request(app).get("/");
    assert.match(page.text, /rel="manifest"/);
    assert.match(page.text, /width=device-width/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
