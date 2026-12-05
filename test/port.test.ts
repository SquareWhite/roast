import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { candidatePorts, derivePort, findRunningServer, listenForFile, parseEnvPort, PORT_TRIES } from "../src/server/port.ts";

test("derived port is stable, in 40000-49999, and differs by path", () => {
  const a = derivePort("/tmp/example/spec.md");
  assert.equal(derivePort("/tmp/example/spec.md"), a);
  assert.ok(a >= 40000 && a < 50000);
  const many = new Set(Array.from({ length: 50 }, (_, i) => derivePort(`/tmp/example/f${i}.md`)));
  assert.ok(many.size > 40);
});

test("candidate ports: the derived one and the next few, or ROAST_PORT alone", () => {
  const ports = candidatePorts("/tmp/example/spec.md", undefined);
  assert.equal(ports.length, PORT_TRIES);
  assert.equal(ports[0], derivePort("/tmp/example/spec.md"));
  assert.equal(ports[1], ports[0]! + 1);
  assert.deepEqual(candidatePorts("/tmp/example/spec.md", "0"), [0]);
  assert.deepEqual(candidatePorts("/tmp/example/spec.md", "4321"), [4321]);
  assert.throws(() => parseEnvPort("http"));
  assert.equal(parseEnvPort(""), undefined);
});

function healthServer(path: string): http.Server {
  return http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ session: "s", rev: 1, path }));
  });
}

test("listenForFile: any free port with 0; busy when the same file answers; next port otherwise", async (t) => {
  const first = http.createServer();
  const r1 = await listenForFile(first, "/tmp/example/a.md", "0");
  t.after(() => first.close());
  assert.equal(r1.kind, "listening");
  assert.ok(r1.port > 0);
  first.close();

  const holder = healthServer("/tmp/example/a.md");
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  t.after(() => holder.close());
  const port = (holder.address() as { port: number }).port;

  const second = http.createServer();
  const r2 = await listenForFile(second, "/tmp/example/a.md", String(port));
  assert.deepEqual(r2, { kind: "busy", port });

  await assert.rejects(listenForFile(http.createServer(), "/tmp/example/other.md", String(port)), /no free port/);

  assert.equal(await findRunningServer("/tmp/example/a.md", String(port)), port);
  assert.equal(await findRunningServer("/tmp/example/other.md", String(port)), null);
  assert.equal(await findRunningServer("/tmp/example/a.md", "0"), null);
});
