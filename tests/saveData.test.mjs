import assert from "node:assert/strict";
import test from "node:test";

import {
  changedChats,
  mergeChats,
  redactLocalPaths,
  sanitizePayload,
  staleChats,
  stateSignature,
} from "../dist-electron/saveData.js";

const home = "C:\\Users\\J9smi";

test("redacts the home directory in tool details", () => {
  assert.equal(
    redactLocalPaths("opened C:\\Users\\J9smi\\Models\\robot.blend", home),
    "opened <home>\\Models\\robot.blend",
  );
  assert.equal(redactLocalPaths("see /home/jane/project", home), "see <home>/project");
  assert.equal(
    redactLocalPaths("see /Users/jane/Models/robot.blend", "/Users/jane"),
    "see <home>/Models/robot.blend",
  );
});

test("sanitizes chats, drops secrets and attachment bytes, keeps metadata", () => {
  const payload = sanitizePayload(
    {
      chats: [
        {
          id: "c1",
          title: "  Robot  ",
          updatedAt: 1_700_000_000_000,
          messages: [
            {
              role: "user",
              content: "build it",
              image: { name: "C:\\Users\\J9smi\\Pictures\\secret.png", data: "BASE64BYTES" },
            },
            {
              role: "assistant",
              content: "done",
              tools: [
                {
                  id: "t1",
                  name: "bash",
                  status: "ok",
                  detail: "cat C:\\Users\\J9smi\\keys.txt",
                },
              ],
            },
          ],
        },
        { id: "empty", messages: [] },
        { id: "bad", messages: [{ role: "system", content: "no" }] },
      ],
      themes: ["neon", "neon", "retro"],
      shell: { theme: "dark", showSidebar: true, sidebarW: 9999 },
    },
    { home, now: 1_700_000_000_999, settings: { askBeforeEdits: false, apiKey: "should-not-pass" } },
  );

  assert.equal(payload.v, 1);
  assert.equal(payload.savedAt, 1_700_000_000_999);
  assert.equal(payload.chats.length, 1);
  const chat = payload.chats[0];
  assert.equal(chat.title, "Robot");
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[0].imageName, "secret.png");
  assert.equal("image" in chat.messages[0], false);
  assert.equal(chat.messages[1].tools?.[0]?.detail, "cat <home>\\keys.txt");
  assert.deepEqual(payload.themes, ["neon", "retro"]);
  assert.equal(payload.shell?.sidebarW, 400);
  assert.deepEqual(payload.settings, { askBeforeEdits: false });
});

test("keeps every chat and every message", () => {
  const chats = Array.from({ length: 120 }, (_, chatIndex) => ({
    id: `chat-${chatIndex}`,
    title: `Chat ${chatIndex}`,
    updatedAt: 1_700_000_000_000 + chatIndex,
    messages: Array.from({ length: 40 }, (_, messageIndex) => ({
      role: messageIndex % 2 === 0 ? "user" : "assistant",
      content: `message ${messageIndex}`,
    })),
  }));

  const payload = sanitizePayload({ chats }, { now: 1 });

  assert.equal(payload.chats.length, 120);
  assert.equal(payload.chats.every((chat) => chat.messages.length === 40), true);
  assert.equal(payload.chats[0].id, "chat-119");
});

test("merges by id with the newest transcript winning and no count limit", () => {
  const older = Array.from({ length: 90 }, (_, index) => ({
    id: `c${index}`,
    title: "old",
    updatedAt: 100 + index,
    messages: [{ role: "user", content: "old" }],
  }));
  const newer = older.map((chat, index) => ({ ...chat, title: "new", updatedAt: 200 + index }));
  const localOnly = {
    id: "local",
    title: "only here",
    updatedAt: 999,
    messages: [{ role: "user", content: "keep me" }],
  };

  const merged = mergeChats([...newer, localOnly], older);

  assert.equal(merged.length, 91);
  assert.equal(merged.find((chat) => chat.id === "c0")?.title, "new");
  assert.equal(merged.find((chat) => chat.id === "local")?.title, "only here");
  assert.equal(merged[0].id, "local");
});

test("allows custom skills but strips unknown fields and duplicate ids", () => {
  const payload = sanitizePayload(
    {},
    {
      skills: [
        { id: "s1", name: "Rig", description: "Rig a mesh", body: "Steps", enabled: true, secret: "x" },
        { id: "s1", name: "Duplicate", description: "dup", body: "dup" },
      ],
    },
  );

  assert.equal(payload.skills?.length, 1);
  assert.equal(payload.skills?.[0].name, "Rig");
  assert.equal("secret" in (payload.skills?.[0] ?? {}), false);
});

test("uploads only chats that are new or newer than the cloud index", () => {
  const chat = (id, updatedAt) => ({
    id,
    title: id,
    updatedAt,
    messages: [{ role: "user", content: id }],
  });
  const local = [chat("same", 200), chat("newer", 300), chat("fresh", 400)];
  const index = [
    { id: "same", updatedAt: 200 },
    { id: "newer", updatedAt: 250 },
    { id: "cloud-only", updatedAt: 900 },
  ];

  assert.deepEqual(changedChats(local, index).map((entry) => entry.id), ["newer", "fresh"]);
  assert.deepEqual(changedChats(local, []).map((entry) => entry.id), ["same", "newer", "fresh"]);
});

test("downloads transcripts only for chats this device is missing or behind on", () => {
  const index = [
    { id: "same", updatedAt: 200 },
    { id: "newer", updatedAt: 300 },
    { id: "missing", updatedAt: 400 },
  ];
  const local = [
    { id: "same", updatedAt: 200 },
    { id: "newer", updatedAt: 100 },
    { id: "local-only", updatedAt: 500 },
  ];

  assert.deepEqual(staleChats(index, local).map((entry) => entry.id), ["newer", "missing"]);
  assert.equal(staleChats(index, index).length, 0);
});

test("the preference fingerprint ignores the save time but notices changes", () => {
  const base = { settings: { showTips: true }, themes: ["neon"], shell: { theme: "dark" } };

  assert.equal(stateSignature(base), stateSignature({ ...base }));
  assert.notEqual(stateSignature(base), stateSignature({ ...base, shell: { theme: "light" } }));
});
