import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePollinationsMesh, isGlb, POLLINATIONS_MESH_MODEL } from "../dist-electron/meshGeneratorPollinations.js";

const validGlb = () => {
  const bytes = Buffer.alloc(20);
  bytes.write("glTF", 0, "ascii");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(20, 8);
  return bytes;
};

function glbResponse(bytes = validGlb()) {
  return new Response(bytes, { status: 200, headers: { "content-type": "model/gltf-binary" } });
}

test("builds a mesh without any key and asks the 3D endpoint for a GLB", async () => {
  const calls = [];
  const events = [];
  const glb = await generatePollinationsMesh(
    { prompt: "a low-poly treasure chest" },
    {
      fetchImpl: async (url, init = {}) => {
        calls.push({ url: String(url), init });
        return glbResponse();
      },
      onProgress: (progress) => events.push(progress),
    },
  );

  assert.deepEqual(glb, validGlb());
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, "https://gen.pollinations.ai");
  assert.equal(url.pathname, "/3d/a%20low-poly%20treasure%20chest");
  assert.equal(url.searchParams.get("model"), POLLINATIONS_MESH_MODEL);
  assert.equal(calls[0].init.headers.Authorization, undefined, "no key is sent when none is saved");
  assert.match(calls[0].init.headers.Accept, /model\/gltf-binary/);
  assert.ok(events.some((event) => event.stage === "download"));
  assert.equal(events.at(-1).progress, 100);
  assert.equal(events.at(-1).stage, "done");
});

test("sends a saved key when there is one", async () => {
  let authorization;
  await generatePollinationsMesh(
    { apiKey: " sk_test ", prompt: "a brass telescope" },
    { fetchImpl: async (_url, init) => { authorization = init.headers.Authorization; return glbResponse(); } },
  );
  assert.equal(authorization, "Bearer sk_test");
});

test("explains a rejected key and the free pool separately", async () => {
  await assert.rejects(
    generatePollinationsMesh(
      { apiKey: "bad", prompt: "a chair" },
      { fetchImpl: async () => new Response("nope", { status: 401 }) },
    ),
    /rejected that Pollinations key/,
  );
  await assert.rejects(
    generatePollinationsMesh(
      { prompt: "a chair" },
      { fetchImpl: async () => new Response("nope", { status: 401 }) },
    ),
    /needs a Pollinations API key for new prompts/
  );
});

test("reports exhausted pollen and a busy free pool", async () => {
  await assert.rejects(
    generatePollinationsMesh(
      { apiKey: "sk_test", prompt: "a chair" },
      { fetchImpl: async () => new Response("", { status: 402 }) },
    ),
    /out of pollen/,
  );
  const busy = await generatePollinationsMesh(
    { prompt: "a chair" },
    { fetchImpl: async () => new Response("", { status: 429 }) },
  ).catch((error) => error);
  assert.match(busy.message, /free 3D pool is busy/);
});

test("surfaces a JSON error instead of saving it as a mesh", async () => {
  await assert.rejects(
    generatePollinationsMesh(
      { prompt: "a chair" },
      {
        fetchImpl: async () => Response.json({ error: { message: "prompt was blocked" } }, { status: 200, headers: { "content-type": "application/json" } }),
      },
    ),
    /prompt was blocked/,
  );
});

test("rejects HTML and padded data that is not a GLB", async () => {
  await assert.rejects(
    generatePollinationsMesh(
      { prompt: "a chair" },
      { fetchImpl: async () => new Response(Buffer.from("<html>bad gateway</html>"), { status: 200, headers: { "content-type": "model/gltf-binary" } }) },
    ),
    /not a GLB mesh/,
  );
  assert.equal(isGlb(Buffer.alloc(20)), false);
  assert.equal(isGlb(validGlb()), true);
});

test("rejects an empty prompt before making a request", async () => {
  let called = false;
  await assert.rejects(
    generatePollinationsMesh(
      { prompt: "   " },
      { fetchImpl: async () => { called = true; return glbResponse(); } },
    ),
    /Describe the 3D model/,
  );
  assert.equal(called, false);
});
