import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DjehutyError } from "./constants.mjs";

function replacer(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

export function createRun(plan, signature, directory = "runs") {
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  return {
    version: 1,
    runId: `${timestamp}-${plan.paymentId}`,
    status: "signed",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    plan,
    signature,
    txHash: null,
    proof: null,
    serviceResult: null,
    error: null,
    filePath: resolve(directory, `${timestamp}-${plan.paymentId}.json`),
  };
}

export async function saveRun(run) {
  run.updatedAt = new Date().toISOString();
  const { filePath, ...record } = run;
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(record, replacer, 2)}\n`, { mode: 0o600 });
  await rename(temporary, filePath);
  return run;
}

export async function loadRun(filePath) {
  let record;
  try {
    record = JSON.parse(await readFile(filePath, "utf8"));
  } catch (cause) {
    throw new DjehutyError("RUN_NOT_READABLE", `Could not read run file ${filePath}`, { cause });
  }
  if (record.version !== 1 || record.plan?.version !== 1 || !record.signature) {
    throw new DjehutyError("RUN_INVALID", "Run file has an unsupported or incomplete format");
  }
  record.plan.amountRaw = BigInt(record.plan.amountRaw);
  record.plan.paymentBlock = BigInt(record.plan.paymentBlock);
  record.plan.typedData.message.value = BigInt(record.plan.typedData.message.value);
  record.plan.typedData.message.validAfter = BigInt(record.plan.typedData.message.validAfter);
  record.plan.typedData.message.validBefore = BigInt(record.plan.typedData.message.validBefore);
  if (record.proof) {
    record.proof.blockNumber = BigInt(record.proof.blockNumber);
    record.proof.gasUsed = BigInt(record.proof.gasUsed);
    record.proof.amountRaw = BigInt(record.proof.amountRaw);
  }
  record.filePath = resolve(filePath);
  return record;
}

export function publicRun(run) {
  return {
    runId: run.runId,
    status: run.status,
    service: {
      id: run.plan.service.id,
      name: run.plan.service.name,
      endpoint: run.plan.serviceUrl,
    },
    payer: run.plan.payer,
    amount: `${run.plan.amountUsdg} USDG`,
    paymentId: run.plan.paymentId,
    txHash: run.txHash,
    proof: run.proof,
    serviceResult: run.serviceResult,
    error: run.error,
  };
}
