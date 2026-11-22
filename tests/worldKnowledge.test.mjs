import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildMeshBrief } from "../dist-electron/meshUnderstanding.js";
import { imagePrompt } from "../dist-electron/meshGeneratorImage.js";
import { dictionaryCategory, resolveWorldKnowledge } from "../dist-electron/worldKnowledge.js";
import { findCachedReference, readReferenceCache, rememberReference, researchSubject } from "../dist-electron/reference.js";

test("bundled knowledge understands an internet character instead of a generic noun", () => {
  const brief = buildMeshBrief("a skibidi toilet");
  assert.equal(brief.subject, "Skibidi Toilet");
  assert.equal(brief.category, "Character");
  assert.match(brief.identity, /ceramic toilet/i);
  assert.match(brief.identity, /human head/i);
  assert.ok(brief.construction.some((line) => /human head/i.test(line)));
  assert.match(brief.referencePrompt, /ceramic toilet/i);
  const painter = imagePrompt("a skibidi toilet", null, brief);
  assert.match(painter, /human head/i);
  assert.match(painter, /ceramic toilet/i);
  assert.ok(painter.length <= 3_000);
});

test("Italian brainrot and classic memes keep their own silhouettes", () => {
  const sahur = buildMeshBrief("tung tung tung sahur");
  assert.equal(sahur.subject, "Tung Tung Tung Sahur");
  assert.match(sahur.identity, /wooden/i);
  assert.ok(sahur.look.some((line) => /bat/i.test(line)));

  const doge = buildMeshBrief("a doge");
  assert.equal(doge.subject, "Doge");
  assert.equal(doge.category, "Creature");
  assert.match(doge.identity, /Shiba Inu/i);
  assert.ok(doge.avoid.some((line) => /coin/i.test(line)));
});

test("events resolve to a modelable subject and build", () => {
  const titanic = buildMeshBrief("the titanic");
  assert.equal(titanic.subject, "RMS Titanic");
  assert.equal(titanic.category, "Vehicle");
  assert.match(titanic.identity, /ocean liner/i);
  assert.ok(titanic.construction.some((line) => /funnel/i.test(line)));

  const area = buildMeshBrief("storm area 51");
  assert.equal(area.subject, "Grey alien");
  assert.equal(area.category, "Character");
  assert.match(area.identity, /black almond eyes/i);
});

test("long aliases win over shorter ones and ordinary objects are not hijacked", () => {
  assert.equal(resolveWorldKnowledge("a minecraft creeper")?.subject, "Minecraft Creeper");
  assert.equal(resolveWorldKnowledge("a green chair"), null);
  assert.equal(resolveWorldKnowledge("a wooden table"), null);
});

test("the broad dictionary gives ordinary unseen nouns a construction family", () => {
  assert.equal(dictionaryCategory("a quokka wearing a tiny hat"), "Creature");
  assert.equal(dictionaryCategory("a wooden chair"), "Prop");
  // A measuring instrument is classified by its ending even though the word list never named it.
  assert.equal(dictionaryCategory("a brass microscope"), "Prop");

  const quokka = buildMeshBrief("a quokka wearing a tiny hat");
  assert.match(quokka.subject, /quokka/i);
  assert.equal(quokka.category, "Creature");
  assert.match(quokka.referencePrompt, /quokka/i);

  const unknown = buildMeshBrief("a zorblax in a trench coat");
  assert.match(unknown.subject, /zorblax/i);
  assert.equal(unknown.category, "Prop");
  assert.match(unknown.referencePrompt, /zorblax/i);
});

test("researched subjects are remembered locally and reused without a new lookup", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-mesh-knowledge-"));
  const file = path.join(directory, "mesh-knowledge.json");
  const reference = {
    title: "Quokka",
    extract: "A small macropod with a rounded face and brown fur.",
    description: "Species of marsupial",
    url: "https://en.wikipedia.org/wiki/Quokka",
    source: "Wikipedia",
  };
  try {
    rememberReference(file, "quokka", reference);
    assert.equal(findCachedReference(file, "quokka")?.title, "Quokka");
    assert.equal(findCachedReference(file, "quokaa")?.title, "Quokka");
    assert.equal(findCachedReference(file, "red panda"), null);
    assert.equal(readReferenceCache(file).length, 1);

    let networkCalls = 0;
    const remembered = await researchSubject("quokka", {
      cacheFile: file,
      fetchImpl: async () => {
        networkCalls += 1;
        throw new Error("the cached answer should be used");
      },
    });
    assert.equal(remembered?.title, "Quokka");
    assert.equal(networkCalls, 0);

    rememberReference(file, "quokka", { ...reference, extract: "Updated extract." });
    assert.equal(readReferenceCache(file).length, 1);
    assert.equal(findCachedReference(file, "quokka")?.extract, "Updated extract.");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
