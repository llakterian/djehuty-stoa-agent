import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DjehutyError } from "./constants.mjs";

function replacer(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function requiredString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new DjehutyError("RUN_INVALID", `Run file field ${label} must be a nonempty string`);
  }
  return value;
}

function requiredDecimalString(value, label) {
  const text = requiredString(value, label);
  if (!/^\d+$/.test(text)) {
    throw new DjehutyError("RUN_INVALID", `Run file field ${label} must be a base 10 unsigned integer string`);
  }
  return BigInt(text);
}

function requiredObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DjehutyError("RUN_INVALID", `Run file field ${label} must be an object`);
  }
  return value;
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
  requiredObject(record, "root");
  if (record.version !== 1 || record.plan?.version !== 1 || !record.signature) {
    throw new DjehutyError("RUN_INVALID", "Run file has an unsupported or incomplete format");
  }
  requiredObject(record.plan, "plan");
  requiredString(record.signature, "signature");
  record.plan.amountRaw = requiredDecimalString(record.plan.amountRaw, "amountRaw");
  record.plan.paymentBlock = requiredDecimalString(record.plan.paymentBlock, "paymentBlock");
  requiredObject(record.plan.typedData, "typedData");
  const message = requiredObject(record.plan.typedData.message, "typedData.message");
  message.value = requiredDecimalString(message.value, "typedData.message.value");
  message.validAfter = requiredDecimalString(message.validAfter, "typedData.message.validAfter");
  message.validBefore = requiredDecimalString(message.validBefore, "typedData.message.validBefore");
  if (record.proof) {
    requiredObject(record.proof, "proof");
    record.proof.blockNumber = requiredDecimalString(record.proof.blockNumber, "proof.blockNumber");
    record.proof.gasUsed = requiredDecimalString(record.proof.gasUsed, "proof.gasUsed");
    record.proof.amountRaw = requiredDecimalString(record.proof.amountRaw, "proof.amountRaw");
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