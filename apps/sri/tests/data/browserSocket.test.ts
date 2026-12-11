import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserSocket } from "../../src/data/browserSocket.ts";

class FakeWS {
  static last: FakeWS;
  onopen: any; onmessage: any; onerror: any; onclose: any;
  closed = false;
  url: string;
  constructor(url: string) { this.url = url; FakeWS.last = this; }
  close() { this.closed = true; }
}

test("browser events reach .on() listeners with the same names the Node ws package uses", () => {
  const s = new BrowserSocket("wss://x.test/stream", FakeWS as any);
  const seen: string[] = [];
  s.on("open", () => seen.push("open"));
  s.on("message", (d: unknown) => seen.push(`message:${d}`));
  s.on("error", () => seen.push("error"));
  s.on("close", () => seen.push("close"));
  const ws = FakeWS.last;
  assert.equal(ws.url, "wss://x.test/stream");
  ws.onopen();
  ws.onmessage({ data: '{"s":"BTCUSDT"}' });
  ws.onmessage({ data: 42 }); // non-string frames are turned into text
  ws.onerror(new Event("error"));
  ws.onclose();
  assert.deepEqual(seen, ["open", 'message:{"s":"BTCUSDT"}', "message:42", "error", "close"]);
});

test("several listeners per event all fire, and a throwing listener does not stop the others", () => {
  const s = new BrowserSocket("wss://x.test", FakeWS as any);
  const seen: string[] = [];
  s.on("message", () => { throw new Error("bad listener"); });
  s.on("message", () => seen.push("second"));
  FakeWS.last.onmessage({ data: "x" });
  assert.deepEqual(seen, ["second"]);
});

test("close() closes the socket and never throws", () => {
  const s = new BrowserSocket("wss://x.test", FakeWS as any);
  s.close();
  assert.equal(FakeWS.last.closed, true);
  const broken = new BrowserSocket("wss://x.test", class { onopen: any; close() { throw new Error("already closed"); } } as any);
  assert.doesNotThrow(() => broken.close());
});
