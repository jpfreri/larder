import { test } from "node:test";
import assert from "node:assert/strict";
import { expiryFlag, flaggedItems } from "../server.js";

const now = new Date(2026, 11, 2);

test("items within expiryDays are flagged", () => {
  assert.equal(expiryFlag("2026-12-01", 3, now), "expired");
  assert.equal(expiryFlag("2026-12-02", 3, now), "soon");
  assert.equal(expiryFlag("2026-12-05", 3, now), "soon");
  assert.equal(expiryFlag("2026-12-06", 3, now), null);
  assert.equal(expiryFlag("2026-12-04", 1, now), null);
  assert.equal(expiryFlag("", 3, now), null);
  const flagged = flaggedItems([
    { name: "milk", qty: 1, expires: "2026-12-04" },
    { name: "rice", qty: 2, expires: "2026-12-20" },
    { name: "old spinach", qty: 0, expires: "2026-12-01" },
    { name: "yogurt", qty: 1, expires: "2026-11-30" },
  ], 3, now);
  assert.deepEqual(flagged, [
    { name: "milk", flag: "soon" },
    { name: "yogurt", flag: "expired" },
  ]);
});
