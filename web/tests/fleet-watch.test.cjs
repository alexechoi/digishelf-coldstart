/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS node:test entry point. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { watchEndpoints } = require("../src/app/fleet/watch/access.ts");

test("only explicit viewers receive protected spectator URLs", () => {
  const id = "bx_f7k2q9hd";
  const config = JSON.stringify({[id]: "https://research-6081.on.boat.dev/?_token=sample"});
  assert.equal(watchEndpoints("other", "owner", config).size, 0);
  assert.equal(watchEndpoints("owner", " owner ", config).get(id), "wss://research-6081.on.boat.dev/websockify?_token=sample");
  for (const bad of ["https://research-6081.on.boat.dev", "https://research-6080.on.boat.dev/?_token=x", "https://other.example/?_token=x"]) {
    assert.equal(watchEndpoints("owner", "owner", JSON.stringify({[id]: bad})).size, 0);
  }
});
