import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);
const findings = [];

for (const file of files) {
  if (file === ".env" || (/^\.env\./.test(file) && file !== ".env.example")) {
    findings.push(`${file}: environment files must not be committed`);
    continue;
  }
  let source;
  try {
    source = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const patterns = [
    [/(?:PRIVATE_KEY|SECRET_KEY)\s*=\s*0x[0-9a-fA-F]{64}/g, "private key value"],
    [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "PEM private key"],
  ];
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
