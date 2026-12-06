const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  cloudChatToChat,
  planCloudAdoption,
} = require("../dist-chat/cloudChats.js");

test("a restored cloud transcript closes a step a dead app left running", () => {
  const chat = cloudChatToChat({
    id: "lava",
    title: "Lava fix",
    updatedAt: 10,
    messages: [
      { role: "user", content: "fix the lava", imageName: "lava.png" },
      {
        role: "assistant",
        content: "Checking the script",
        tools: [{ id: "t1", name: "write_script", status: "running", startedAt: 2 }],
      },
    ],
  }, 500);

  assert.equal(chat.messages[0].image.name, "lava.png");
  assert.equal(chat.messages[0].image.dataUrl, "");
  assert.equal(chat.messages[1].stopped, true);
  assert.equal(chat.messages[1].endedAt, 500);
  assert.equal(chat.messages[1].tools[0].status, "failed");
  assert.equal(chat.messages[1].tools[0].endedAt, 500);
  assert.match(chat.messages[1].tools[0].detail, /app closed/i);
});

test("a completed cloud transcript is restored without being marked interrupted", () => {
  const chat = cloudChatToChat({
    id: "done",
    title: "Done",
    updatedAt: 10,
    messages: [
      { role: "user", content: "check it" },
      {
        role: "assistant",
        content: "All good",
        endedAt: 9,
        tools: [{ id: "t1", name: "read_script", status: "ok", endedAt: 9 }],
      },
    ],
  }, 500);

  assert.equal(chat.messages[1].stopped, undefined);
  assert.equal(chat.messages[1].endedAt, 9);
  assert.equal(chat.messages[1].tools[0].status, "ok");
});

test("a fresh PC adopts the newest cloud chat and loads its transcript", () => {
  const plan = planCloudAdoption({
    localChats: [],
    mergedChats: [{ id: "new", updatedAt: 20 }, { id: "old", updatedAt: 10 }],
    currentActive: null,
    requestRunning: false,
    editing: false,
  });

  assert.equal(plan.nextActive, "new");
  assert.equal(plan.adoptMessages, true);
  assert.equal(plan.switchConversation, true);
  assert.equal(plan.activeDeleted, false);
});

test("a PC already sitting in a new chat stays in that new chat", () => {
  const plan = planCloudAdoption({
    localChats: [{ id: "existing", updatedAt: 20 }],
    mergedChats: [{ id: "existing", updatedAt: 20 }],
    currentActive: null,
    requestRunning: false,
    editing: false,
  });

  assert.equal(plan.nextActive, null);
  assert.equal(plan.adoptMessages, false);
  assert.equal(plan.switchConversation, false);
});

test("a chat deleted on another PC is replaced, and its work is stopped", () => {
  const plan = planCloudAdoption({
    localChats: [{ id: "gone", updatedAt: 30 }, { id: "kept", updatedAt: 20 }],
    mergedChats: [{ id: "kept", updatedAt: 20 }],
    currentActive: "gone",
    requestRunning: true,
    editing: false,
  });

  assert.equal(plan.nextActive, "kept");
  assert.equal(plan.activeDeleted, true);
  assert.equal(plan.adoptMessages, true);
  assert.equal(plan.switchConversation, true);
  assert.equal(plan.remoteAhead, false);

  const nothingLeft = planCloudAdoption({
    localChats: [{ id: "gone", updatedAt: 30 }],
    mergedChats: [],
    currentActive: "gone",
    requestRunning: false,
    editing: false,
  });
  assert.equal(nothingLeft.nextActive, null);
  assert.equal(nothingLeft.adoptMessages, true);
  assert.equal(nothingLeft.activeDeleted, true);
});

test("a newer cloud copy of the open chat refreshes it only while idle", () => {
  const base = {
    localChats: [{ id: "open", updatedAt: 10 }],
    mergedChats: [{ id: "open", updatedAt: 20 }],
    currentActive: "open",
    requestRunning: false,
    editing: false,
  };

  const idle = planCloudAdoption(base);
  assert.equal(idle.nextActive, "open");
  assert.equal(idle.remoteAhead, true);
  assert.equal(idle.adoptMessages, true);
  assert.equal(idle.switchConversation, false);

  const running = planCloudAdoption({ ...base, requestRunning: true });
  assert.equal(running.remoteAhead, false);
  assert.equal(running.adoptMessages, false);

  const editing = planCloudAdoption({ ...base, editing: true });
  assert.equal(editing.remoteAhead, false);
  assert.equal(editing.adoptMessages, false);
});

test("a locally current open chat keeps its live transcript", () => {
  const plan = planCloudAdoption({
    localChats: [{ id: "open", updatedAt: 20 }],
    mergedChats: [{ id: "open", updatedAt: 20 }],
    currentActive: "open",
    requestRunning: false,
    editing: false,
  });

  assert.equal(plan.nextActive, "open");
  assert.equal(plan.remoteAhead, false);
  assert.equal(plan.adoptMessages, false);
  assert.equal(plan.switchConversation, false);
});
