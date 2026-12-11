import { test } from "node:test";
import assert from "node:assert/strict";
import { joinBase, socketUrlFor, forecastUrl } from "../../src/data/runtime.ts";

test("socket address: the website uses its own host, the app uses the server it was built for", () => {
  assert.equal(socketUrlFor({ native: false, base: "", location: { protocol: "https:", host: "sri.example.com" } }), "wss://sri.example.com");
  assert.equal(socketUrlFor({ native: false, base: "", location: { protocol: "http:", host: "localhost:3000" } }), "ws://localhost:3000");
  assert.equal(socketUrlFor({ native: true, base: "https://sri-quant-ai.onrender.com", location: { protocol: "https:", host: "localhost" } }), "wss://sri-quant-ai.onrender.com");
  assert.equal(socketUrlFor({ native: true, base: "http://192.168.1.5:3000" }), "ws://192.168.1.5:3000");
});

test("socket address: no server in the build (or no window) means no socket", () => {
  assert.equal(socketUrlFor({ native: true, base: "" }), null);
  assert.equal(socketUrlFor({ native: false, base: "" }), null);
});

test("joinBase puts API paths on the server and leaves full addresses alone", () => {
  assert.equal(joinBase("https://s.test", "/api/prices"), "https://s.test/api/prices");
  assert.equal(joinBase("https://s.test", "/api/ohlc?asset=XAUUSD&tf=1h"), "https://s.test/api/ohlc?asset=XAUUSD&tf=1h");
  assert.equal(joinBase("https://s.test", "https://other.test/x"), "https://other.test/x");
});

test("forecast file address: none without a build setting (so the server-free app shows no forecast instead of guessing)", () => {
  assert.equal(forecastUrl(), "");
});
