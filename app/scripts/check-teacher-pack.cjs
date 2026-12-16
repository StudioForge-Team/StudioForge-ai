#!/usr/bin/env node
/** Fail a package when the AI teacher or zero-base student did not reach the installer. */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const resources = path.join(root, "release", "win-unpacked", "resources");
const teacher = path.join(resources, "trainer", "forge_teacher.py");
const student = path.join(resources, "trainer", "forge_student.py");
const bulkTeacher = path.join(resources, "trainer", "bulk_teacher.py");
const trainStudent = path.join(resources, "trainer", "train_student.py");
const lessonsFile = path.join(resources, "trainer", "lessons.jsonl");
const asar = path.join(resources, "app.asar");
const installer = path.join(root, "release", "StudioForge.Installer.exe");

function text(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function size(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function lessonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "runtime" || entry.name === "__pycache__") return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return lessonFiles(full);
    return /lesson.*\.jsonl$/i.test(entry.name) ? [full] : [];
  });
}

const teacherText = text(teacher);
const studentText = text(student);
const bulkText = text(bulkTeacher);
const trainText = text(trainStudent);
const asarText = fs.existsSync(asar) ? fs.readFileSync(asar).toString("latin1") : "";
const lessonRows = text(lessonsFile).split(/\r?\n/).filter((line) => line.trim());
const packagedLessonFiles = lessonFiles(path.join(resources, "trainer"));
const stageNames = [
  "values", "decisions", "loops", "functions", "tables", "text-and-math",
  "errors-and-nil", "multiple-returns", "scopes", "closures", "iterators",
  "metatables", "string-patterns", "lua-programs",
];
const checks = {
  installer: size(installer) > 300_000_000,
  teacher550b: teacherText.includes("nvidia/nemotron-3-ultra-550b-a55b:free"),
  teacherLocal: teacherText.includes("qwen2.5-coder-1.5b-instruct"),
  studentRandom: studentText.includes('"initialization": "random"') && studentText.includes('"base_model": None'),
  studentReset: studentText.includes("--reset"),
  studentCurriculum: studentText.includes("--curriculum") && studentText.includes("--holdout-every"),
  aiCourseStages: stageNames.every((name) => teacherText.includes(`"name": "${name}"`)),
  aiMakesLessons:
    trainText.includes("bulk_teacher.py") &&
    trainText.includes("add_lessons") &&
    trainText.includes("AI teacher") &&
    trainText.includes('"--target", type=int, default=100') &&
    trainText.includes("def student_home") &&
    trainText.includes("LOCALAPPDATA") &&
    bulkText.includes("def make_topics") &&
    bulkText.includes("def make_lesson") &&
    bulkText.includes("added >= target"),
  fastTrainer:
    studentText.includes('"--steps", type=int, default=1400') &&
    studentText.includes('"--batch", type=int, default=4') &&
    studentText.includes('"--dim", type=int, default=128') &&
    studentText.includes("class Tokenizer") &&
    studentText.includes("def batch_indices"),
  noBuiltInLessons: lessonRows.length === 0 && packagedLessonFiles.length === 0,
  chatTeacherOnly: asarText.includes("setChatTeacherOnly") && asarText.includes("teacherOnly"),
};
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length) {
  console.error(`check-teacher-pack: missing ${failed.join(", ")}`);
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  installerBytes: size(installer),
  teacherBytes: size(teacher),
  studentBytes: size(student),
  lessons: lessonRows.length,
  packagedLessonFiles: packagedLessonFiles.map((file) => path.relative(resources, file)),
  checks,
}, null, 2));
