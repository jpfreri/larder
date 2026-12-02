import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";

function waitFor(fn, ms = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let done = false;
      try { done = fn(); }
      catch (err) { reject(err); return; }
      if (done) { resolve(); return; }
      if (Date.now() - start > ms) { reject(new Error("timed out")); return; }
      setTimeout(tick, 20);
    };
    tick();
  });
}

test("sign out clears the login form and the previous kitchen", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(String(err.message || err)));
  const dom = new JSDOM(html, {
    url: "http://localhost:3000/",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.addEventListener("error", (event) => errors.push(event.message));
      window.fetch = async (url) => {
        const path = String(url);
        const json = (status, body) => ({
          ok: status >= 200 && status < 300,
          status,
          json: async () => body,
          clone() { return { ok: status >= 200 && status < 300, status, json: async () => body }; },
        });
        if (path.includes("api/health")) return json(200, { app: "larder", chef: false });
        if (path.includes("api/auth/login")) {
          return json(200, {
            userId: 9, username: "ada", email: "ada@example.com", fName: "Ada", lName: "Lovelace", role: "user", token: "tok-ada",
          });
        }
        if (path.includes("api/state")) {
          return json(200, {
            items: [{ id: "secret", name: "Secret Eggs", qty: 2, fullQty: 2, unit: "pc", location: "fridge", kcal100: 143, piece: 50, expires: "2026-12-20" }],
            log: [], saved: [], water: [], shop: [], prefs: {},
          });
        }
        if (path.includes("api/auth/logout")) return json(204, {});
        return json(404, { message: "not found" });
      };
    },
  });

  const doc = dom.window.document;
  try {
    await waitFor(() => !doc.querySelector("#view-login").hidden);
    const user = doc.querySelector("#loginUser");
    const pass = doc.querySelector("#loginPass");
    const err = doc.querySelector("#loginError");
    user.value = "ada";
    pass.value = "pantry-key";
    err.hidden = false;
    err.textContent = "old error";
    doc.querySelector("#loginForm").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => doc.querySelector("#shelves").textContent.includes("Secret Eggs"));
    doc.querySelector("#signOut").click();
    await waitFor(() => user.value === "" && !doc.querySelector("#shelves").textContent.includes("Secret Eggs"));
    assert.equal(user.value, "");
    assert.equal(pass.value, "");
    assert.equal(err.textContent, "");
    assert.equal(err.hidden, true);
    assert.equal(doc.querySelector("#loginBtn").disabled, false);
    assert.equal(doc.querySelector("#loginBtn").textContent, "Sign in");
    assert.equal(doc.querySelector("#regUser").value, "");
    assert.equal(doc.querySelector("#regPass").value, "");
    assert.equal(doc.body.textContent.includes("Secret Eggs"), false);
    assert.equal(dom.window.localStorage.getItem("larder.user"), null);
    assert.equal(doc.activeElement, user);
  } catch (err) {
    throw new Error((err && err.message) + (errors.length ? "\n" + errors.join("\n") : ""));
  } finally {
    dom.window.close();
  }
});
