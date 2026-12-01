import { loadRun } from "../src/runs.mjs";
import { evidenceFromRun } from "../src/evidence.mjs";

const file = process.argv[2];
if (!file) {
  process.stderr.write("Usage: npm run evidence -- runs/<run-file>.json\n");
  process.exitCode = 1;
} else {
  process.stdout.write(
    `${JSON.stringify(evidenceFromRun(await loadRun(file)), replacer, 2)}\n`,
  );
}

function replacer(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}