#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = path.resolve(process.env.ENGLISH_WORKSPACE || path.join(ROOT, ".."));
const DAILY_READING_ROOT = path.resolve(
  process.env.DAILY_READING_ROOT || path.join(WORKSPACE, "_daily_reading")
);
const JOBS_ROOT = path.join(ROOT, "pipeline", "jobs");
const PROMPT_FILE = path.join(ROOT, "pipeline", "prompts", "generate-pack.md");

function option(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1]
    ? process.argv[index + 1]
    : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function now() {
  return new Date().toISOString();
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.rename(temporary, file);
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function safeId(value) {
  return String(value || "")
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function dateValue(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return value;
  return new Date().toISOString().slice(0, 10);
}

function countInputWords(raw, extension) {
  const text = raw.replace(/^\uFEFF/, "");
  if (extension === ".json") {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.length;
      if (Array.isArray(parsed.words)) return parsed.words.length;
    } catch {
      return 0;
    }
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (extension === ".tsv" || extension === ".csv") {
    return Math.max(0, lines.length - 1);
  }
  return lines.length;
}

function jobPaths(jobId) {
  const dir = path.join(JOBS_ROOT, jobId);
  return {
    dir,
    job: path.join(dir, "job.json"),
    status: path.join(dir, "status.json"),
    log: path.join(dir, "agent.log"),
  };
}

async function saveJob(job) {
  const paths = jobPaths(job.id);
  await writeJson(paths.job, job);
  await writeJson(paths.status, {
    schema: job.schema,
    id: job.id,
    status: job.status,
    stage: job.stage,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error,
    result: job.result,
  });
}

async function updateStage(job, stage, status = "RUNNING") {
  job.stage = stage;
  job.status = status;
  job.updatedAt = now();
  job.steps.push({ stage, status, at: job.updatedAt });
  if (status === "RUNNING" && !job.startedAt) job.startedAt = job.updatedAt;
  if (["SUCCEEDED", "FAILED"].includes(status)) job.finishedAt = job.updatedAt;
  await saveJob(job);
}

function pythonCommand() {
  if (process.env.PYTHON) return [process.env.PYTHON];
  if (process.platform === "win32") return ["py", "-3.13"];
  return ["python3"];
}

function childEnvironment() {
  return {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONIOENCODING: "utf-8",
  };
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT,
      env: childEnvironment(),
      shell: process.platform === "win32",
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    if (options.logStream) {
      child.stdout.pipe(options.logStream, { end: false });
      child.stderr.pipe(options.logStream, { end: false });
    } else {
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ stdout, stderr, code, signal });
      } else {
        const detail = (stderr || stdout || `exit ${code} signal ${signal}`).trim();
        reject(new Error(`${command} failed (${code}): ${detail.slice(-4000)}`));
      }
    });
    if (options.stdin) child.stdin.end(options.stdin);
  });
}

async function commandWordList(sourceFile, extension) {
  const bytes = await fs.readFile(sourceFile);
  return {
    bytes: bytes.length,
    sha256: sha256(bytes),
    words: countInputWords(bytes.toString("utf8"), extension),
  };
}

async function createJob() {
  const wordsPath = option("--words");
  if (!wordsPath) throw new Error("缺少 --words");
  const sourceFile = path.resolve(wordsPath);
  if (!(await exists(sourceFile))) throw new Error(`词表不存在：${sourceFile}`);
  const stat = await fs.stat(sourceFile);
  if (!stat.isFile()) throw new Error(`词表不是文件：${sourceFile}`);
  if (stat.size > 50 * 1024 * 1024) throw new Error("词表超过 50 MiB");

  const date = dateValue(option("--date"));
  const extension = path.extname(sourceFile).toLowerCase();
  const baseline = await commandWordList(sourceFile, extension);
  const count = Number(option("--count", baseline.words || 0)) || baseline.words;
  const id = safeId(
    option("--id") || `${date}-${count || "words"}-${baseline.sha256.slice(0, 8)}`
  );
  if (!id) throw new Error("job id 无效");
  const paths = jobPaths(id);
  if (await exists(paths.dir)) {
    if (!hasFlag("--force")) throw new Error(`job 已存在：${id}`);
    await fs.rm(paths.dir, { recursive: true, force: true });
  }
  await fs.mkdir(path.join(paths.dir, "source"), { recursive: true });
  const copied = path.join(paths.dir, "source", path.basename(sourceFile));
  await fs.copyFile(sourceFile, copied);
  const copiedBytes = await fs.readFile(copied);

  const job = {
    schema: 1,
    id,
    date,
    status: "QUEUED",
    stage: "intake",
    createdAt: now(),
    updatedAt: now(),
    startedAt: "",
    finishedAt: "",
    source: {
      originalPath: sourceFile,
      frozenPath: copied,
      filename: path.basename(sourceFile),
      bytes: copiedBytes.length,
      sha256: sha256(copiedBytes),
      estimatedWords: count,
      format: extension.replace(/^\./, "") || "txt",
    },
    workspace: WORKSPACE,
    dailyReadingRoot: DAILY_READING_ROOT,
    steps: [{ stage: "intake", status: "PASS", at: now() }],
    error: "",
    result: null,
  };
  await saveJob(job);
  return job;
}

async function findPack(date) {
  const entries = await fs.readdir(WORKSPACE, { withFileTypes: true });
  const candidates = entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith(`00_学习包_${date.replaceAll("-", "")}_`) &&
        entry.name.endsWith("词")
    )
    .map((entry) => path.join(WORKSPACE, entry.name));
  const valid = [];
  for (const candidate of candidates) {
    const report = await readJson(path.join(candidate, "08_校验报告.json"), null);
    if (report?.status === "PASS") valid.push(candidate);
  }
  valid.sort();
  return valid.at(-1) || "";
}

async function runGeneration(job, paths) {
  const promptTemplate = await fs.readFile(PROMPT_FILE, "utf8");
  const batchId = `_vocab_${job.date.replaceAll("-", "")}_${job.source.estimatedWords || "words"}_auto`;
  const prompt = promptTemplate
    .replaceAll("{{JOB_ID}}", job.id)
    .replaceAll("{{DATE}}", job.date)
    .replaceAll("{{WORD_FILE}}", job.source.frozenPath)
    .replaceAll("{{EXPECTED_WORDS}}", String(job.source.estimatedWords || "unknown"))
    .replaceAll("{{BATCH_ID}}", batchId)
    .replaceAll("{{DAILY_READING_ROOT}}", DAILY_READING_ROOT)
    .replaceAll("{{WORKSPACE}}", WORKSPACE)
    .replaceAll("{{JOB_DIR}}", paths.dir);

  const codex = process.env.CODEX_BIN || "codex";
  const args = [
    "exec",
    "--dangerously-bypass-approvals-and-sandbox",
    "--skip-git-repo-check",
    "-C",
    WORKSPACE,
    "--json",
    "-",
  ];
  if (process.env.CODEX_MODEL) args.splice(args.length - 1, 0, "-m", process.env.CODEX_MODEL);
  const logStream = (await import("node:fs")).createWriteStream(paths.log, {
    flags: "a",
  });
  try {
    await runCommand(codex, args, { cwd: WORKSPACE, stdin: prompt, logStream });
  } finally {
    logStream.end();
  }
  const resultFile = path.join(paths.dir, "result.json");
  const result = await readJson(resultFile, null);
  if (result?.packPath) {
    const pack = path.resolve(result.packPath);
    if (!(await exists(pack))) throw new Error(`agent packPath 不存在：${pack}`);
    return pack;
  }
  const discovered = await findPack(job.date);
  if (!discovered) throw new Error("生成完成但找不到 PASS 学习包");
  return discovered;
}

async function runPipeline(jobId) {
  const paths = jobPaths(jobId);
  const job = await readJson(paths.job);
  if (!job) throw new Error(`job 不存在：${jobId}`);
  let pack = option("--pack");
  try {
    if (pack) {
      pack = path.resolve(pack);
      if (!(await exists(pack))) throw new Error(`学习包不存在：${pack}`);
      await updateStage(job, "pack");
    } else {
      if (!(await exists(path.join(DAILY_READING_ROOT, "specs", "daily_300_v3", "SPEC.md")))) {
        throw new Error(`找不到现有生成器：${DAILY_READING_ROOT}`);
      }
      await updateStage(job, "generate");
      pack = await runGeneration(job, paths);
    }

    const report = await readJson(path.join(pack, "08_校验报告.json"));
    if (report?.status !== "PASS") throw new Error("学习包校验报告不是 PASS");
    if (!(await exists(path.join(pack, "10_全部文章_交互阅读.html")))) {
      throw new Error("学习包缺少交互阅读器");
    }

    await updateStage(job, "ingest");
    await runCommand(
      process.execPath,
      [
        path.join(ROOT, "tools", "ingest-pack.mjs"),
        "--pack",
        pack,
        "--date",
        job.date,
      ],
      { cwd: ROOT }
    );

    await updateStage(job, "release");
    const version = option("--version", "");
    await runCommand(
      process.execPath,
      [
        path.join(ROOT, "tools", "release.mjs"),
        ...(version ? ["--version", version] : []),
      ],
      { cwd: ROOT }
    );

    await updateStage(job, "verify");
    await runCommand(process.execPath, [path.join(ROOT, "tools", "verify.mjs")], {
      cwd: ROOT,
    });

    const contentRoot = path.join(ROOT, "content");
    const manifest = await readJson(path.join(contentRoot, "manifest.json"));
    const latest = manifest.packs?.[0];
    job.result = {
      packPath: pack,
      contentId: latest?.id || "",
      readerSha256: latest?.readerSha256 || "",
      manifestSha256: sha256(
        await fs.readFile(path.join(contentRoot, "manifest.json"))
      ),
      verifiedAt: now(),
    };
    await updateStage(job, "complete", "SUCCEEDED");
    return job;
  } catch (error) {
    job.error = error?.stack || error?.message || String(error);
    await updateStage(job, job.stage || "unknown", "FAILED");
    throw error;
  }
}

async function showStatus(jobId) {
  const status = await readJson(jobPaths(jobId).status);
  if (!status) throw new Error(`job 不存在：${jobId}`);
  console.log(JSON.stringify(status, null, 2));
}

function usage() {
  console.log(`词篇 daily pipeline

  node tools/pipeline.mjs new --words <file> [--date YYYY-MM-DD] [--count N]
  node tools/pipeline.mjs run --job <job-id> [--pack <study-pack>] [--version X.Y.Z]
  node tools/pipeline.mjs submit --words <file> [--date YYYY-MM-DD] [--count N]
      [--pack <study-pack>] [--version X.Y.Z]
  node tools/pipeline.mjs status --job <job-id>

Environment:
  ENGLISH_WORKSPACE      default: parent of 词篇
  DAILY_READING_ROOT     default: <workspace>/_daily_reading
  CODEX_BIN              default: codex
  CODEX_MODEL            optional model override
  PYTHON                 optional Python executable
`);
}

async function main() {
  const command = process.argv[2] || "";
  if (!command || hasFlag("--help") || command === "help") {
    usage();
    return;
  }
  if (command === "new") {
    const job = await createJob();
    console.log(JSON.stringify({ status: "QUEUED", job: job.id, path: jobPaths(job.id).job }, null, 2));
    return;
  }
  if (command === "run") {
    const jobId = option("--job");
    if (!jobId) throw new Error("缺少 --job");
    const job = await runPipeline(jobId);
    console.log(JSON.stringify({ status: job.status, job: job.id, result: job.result }, null, 2));
    return;
  }
  if (command === "submit") {
    const queued = await createJob();
    const job = await runPipeline(queued.id);
    console.log(JSON.stringify({
      status: job.status,
      job: job.id,
      result: job.result,
      statusFile: jobPaths(job.id).status,
    }, null, 2));
    return;
  }
  if (command === "status") {
    const jobId = option("--job");
    if (!jobId) throw new Error("缺少 --job");
    await showStatus(jobId);
    return;
  }
  throw new Error(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(`[词篇] ${error?.stack || error?.message || String(error)}`);
  process.exit(1);
});
