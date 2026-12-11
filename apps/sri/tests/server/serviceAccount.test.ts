import test from "node:test";
import assert from "node:assert/strict";
import { parseServiceAccount } from "../../src/server/serviceAccount.ts";
const sa = { client_email: "a@b.iam.gserviceaccount.com", private_key: "k" };
test("service account parsing: json, base64, junk", () => {
  assert.equal(parseServiceAccount(undefined), null);
  assert.equal(parseServiceAccount("nope"), null);
  assert.equal(parseServiceAccount('{"a":1}'), null);
  assert.equal(parseServiceAccount(JSON.stringify(sa))?.client_email, sa.client_email);
  assert.equal(parseServiceAccount(Buffer.from(JSON.stringify(sa)).toString("base64"))?.client_email, sa.client_email);
});
