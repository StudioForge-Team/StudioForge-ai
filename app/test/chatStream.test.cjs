const test = require("node:test");
const assert = require("node:assert/strict");

const { readChatCompletion, readChatStream } = require("../dist-electron/chatStream");

function sseBody(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
}

test("trailing text after an early finish marker keeps restarting the drain", async () => {
  const body = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (content) =>
        controller.enqueue(encoder.encode(`data: {"choices":[{"index":0,"delta":{"content":"${content}"},"finish_reason":null}]}\n\n`));
      controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\n'));
      // Each piece arrives inside the 50 ms drain but the whole answer spans it.
      setTimeout(() => send(" world"), 30);
      setTimeout(() => send(" again"), 60);
      setTimeout(() => {
        send("!");
        controller.close();
      }, 90);
    },
  });
  const result = await readChatStream(body, () => undefined, undefined, 1_000, 1_000, 50);
  assert.equal(result.text, "Hello world again!");
});

test("a streamed reply carries the model the provider actually served", async () => {
  const events = [];
  const result = await readChatStream(
    sseBody([
      'data: {"model":"nvidia/nemotron-3-nano-omni-30b-a3b-reasoning","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n',
      'data: {"model":"nvidia/nemotron-3-nano-omni-30b-a3b-reasoning","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ]),
    (event) => events.push(event),
    undefined,
    5_000,
    5_000,
    50,
  );
  assert.equal(result.text, "Hi");
  assert.equal(result.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "the substitute is not hidden");
});

test("a non-streamed completion carries the served model too", () => {
  const result = readChatCompletion(
    {
      model: "stepfun/step-5-preview",
      choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
    },
    () => undefined,
  );
  assert.equal(result.model, "stepfun/step-5-preview");
});
