import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function trackedFiles() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
}

function collectRunFiles(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectRunFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const files = [...new Set([...trackedFiles(), ...collectRunFiles("runs")])];
const findings = [];
const patterns = [
  [
    /[A-Za-z0-9_-]*(?:PRIVATE[_-]?KEY|SECRET[_-]?KEY|MNEMONIC|SEED[_-]?PHRASE)[A-Za-z0-9_-]*\s*[:=]\s*["']?(?:0x)?[0-9a-fA-F]{64}["']?/g,
    "assigned key value",
  ],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "PEM private key"],
];

const binaryExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".gz", ".zip", ".woff", ".woff2"]);

for (const file of files) {
  if (file === ".env" || (/^\.env\./.test(file) && file !== ".env.example")) {
    findings.push(`${file}: environment files must not be committed`);
    continue;
  }
  if (existsSync(file) && statSync(file).isDirectory()) continue;
  if (binaryExtensions.has(file.slice(file.lastIndexOf(".")).toLowerCase())) continue;

  let source;
  try {
    const buffer = readFileSync(file);
    if (buffer.subarray(0, 4096).includes(0)) continue;
    source = buffer.toString("utf8");
  } catch {
    continue;
  }
  for (const [pattern, label] of patterns) {
    if (pattern.test(source)) findings.push(`${file}: possible ${label}`);
  }
}

if (findings.length) {
  console.error(findings.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Secret check passed for ${files.length} files.`);
}