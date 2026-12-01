import { parseArgs } from "node:util";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import {
  DEFAULT_MAX_USDG,
  DEFAULT_SERVICE_ID,
  DEFAULT_TTL_SECONDS,
  DEFAULT_TOKEN,
  DjehutyError,
  EXPLORER_URL,
} from "./constants.mjs";
import { createPaymentPlan, getPaymentContext, selectPaymentRequirement } from "./terms.mjs";
import { callPaidService, signPaymentPlan, submitPayment } from "./payment.mjs";
import { createRun, loadRun, publicRun, saveRun } from "./runs.mjs";

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const options = {
  service: { type: "string", short: "s" },
  token: { type: "string", short: "t" },
  "max-usdg": { type: "string" },
  ttl: { type: "string" },
  rpc: { type: "string" },
  send: { type: "boolean" },
  file: { type: "string", short: "f" },
  help: { type: "boolean", short: "h" },
};

const usage = `Djehuty: a gasless USDG buyer for Stoa agent services

Usage:
  npm run inspect -- [--service <id>] [--token <address>] [--max-usdg <amount>]
  npm run sign -- [--service <id>] [--token <address>] [--max-usdg <amount>] [--ttl <seconds>]
  npm run buy -- --send [--rpc <url>]
  npm run resume -- --file runs/<run>.json --send [--rpc <url>]
  npm run show -- --file runs/<run>.json

Environment:
  PAYER_PRIVATE_KEY        signs USDG, needs no ETH
  RELAYER_PRIVATE_KEY      broadcasts the transaction, pays gas
  RPC_URL                  optional Robinhood Chain RPC
`;

function outputJson(value) {
  process.stdout.write(`${JSON.stringify(value, replacer, 2)}\n`);
}

function replacer(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function getEnv(name, required) {
  const value = process.env[name];
  if ((!value || !value.trim()) && required) {
    throw new DjehutyError("CONFIG_MISSING", `${name} is not set in .env`);
  }
  return value?.trim() ?? null;
}

function integerOption(value, label) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new DjehutyError("INVALID_CONFIG", `${label} must be a positive integer`);
  }
  return parsed;
}

async function commandInspect(values) {
  const context = await getPaymentContext({
    serviceId: values.service ?? DEFAULT_SERVICE_ID,
    token: values.token ?? DEFAULT_TOKEN,
  });
  const selected = selectPaymentRequirement({ ...context, maxUsdg: values["max-usdg"] });
  outputJson({
    service: {
      id: context.service.id,
      name: context.service.name,
      endpoint: context.serviceUrl,
      wallet: context.service.wallet,
      price: `${context.service.price} USDG`,
      active: context.service.active,
    },
    paymentTerms: {
      scheme: selected.requirement.scheme,
      network: selected.requirement.network,
      asset: selected.requirement.asset,
      payTo: selected.requirement.payTo,
      amount: `${selected.amountUsdg} USDG`,
      nonce: selected.requirement.nonce,
      maxTimeoutSeconds: selected.maxTimeoutSeconds,
      submit: selected.requirement.submit,
      headerName: "X-Stoa-Pay",
    },
  });
}

async function commandSign(values) {
  const payerKey = getEnv("PAYER_PRIVATE_KEY", true);
  const payerAccount = privateKeyToAccount(payerKey);
  const context = await getPaymentContext({
    serviceId: values.service ?? DEFAULT_SERVICE_ID,
    token: values.token ?? DEFAULT_TOKEN,
  });
  const plan = createPaymentPlan({
    ...context,
    payer: payerAccount.address,
    maxUsdg: values["max-usdg"] ?? DEFAULT_MAX_USDG,
    ttlSeconds: integerOption(values.ttl, "ttl") ?? DEFAULT_TTL_SECONDS,
  });
  const signature = await signPaymentPlan(plan, payerKey);
  const run = await saveRun(createRun(plan, signature));
  const runFile = relative(process.cwd(), run.filePath);
  outputJson({
    status: run.status,
    runFile,
    service: plan.service.name,
    amount: `${plan.amountUsdg} USDG`,
    payer: plan.payer,
    validBefore: Number(plan.typedData.message.validBefore),
    submitted: false,
    nextStep: `npm run buy -- --send --rpc ${values.rpc ?? "default"} or npm run resume -- --file "${run.filePath}" --send`,
  });
}

async function continueRun(run, values) {
  if (run.status === "complete") return run;
  try {
    if (!run.proof) {
      run.proof = await submitPayment({
        plan: run.plan,
        signature: run.signature,
        existingTxHash: run.txHash,
        relayerPrivateKey: getEnv("RELAYER_PRIVATE_KEY", true),
        rpcUrl: values.rpc ?? getEnv("RPC_URL", false),
        onTransaction: async (txHash) => {
          run.txHash = txHash;
          run.status = "submitted";
          await saveRun(run);
        },
      });
      run.status = "paid";
      await saveRun(run);
    }

    const result = await callPaidService(run.plan, {
      onRetry: (attempt, serviceResponse) => {
        process.stderr.write(
          `Service asked again after ${attempt} retries. Waiting for payment visibility.\n`,
        );
        if (serviceResponse?.body) process.stderr.write(`${serviceResponse.body}\n`);
      },
    });
    run.serviceResult = result.body;
    run.status = "complete";
    run.error = null;
    await saveRun(run);
    return run;
  } catch (error) {
    if (error instanceof DjehutyError && run.txHash && !(error.details && error.details.txHash)) {
      error.details = { ...error.details, txHash: run.txHash, explorer: `${EXPLORER_URL}/tx/${run.txHash}` };
    }
    run.error = error instanceof DjehutyError ? { code: error.code, message: error.message, details: error.details } : { code: "RUNTIME_FAILURE", message: error.message };
    await saveRun(run);
    throw error;
  }
}

async function commandBuy(values) {
  const run = await commandSign(values);
  if (!values.send) {
    process.stdout.write("Dry run complete. No transaction was broadcast.\n");
    return;
  }
  await continueRun(run, values);
  outputJson({ ...publicRun(run), runFile: relative(process.cwd(), run.filePath) });
}

async function commandResume(values) {
  if (!values.file) throw new DjehutyError("CONFIG_MISSING", "--file is required");
  const run = await loadRun(values.file);
  if (!values.send) {
    outputJson(publicRun(run));
    return;
  }
  const updated = await continueRun(run, values);
  outputJson({ ...publicRun(updated), runFile: relative(process.cwd(), updated.filePath) });
}

async function commandShow(values) {
  if (!values.file) throw new DjehutyError("CONFIG_MISSING", "--file is required");
  outputJson(publicRun(await loadRun(values.file)));
}

function reportError(error) {
  if (error instanceof DjehutyError) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
    if (error.details) process.stderr.write(`${JSON.stringify(error.details, replacer, 2)}\n`);
  } else {
    process.stderr.write(`${error.name ?? "Error"}: ${error.message}\n`);
  }
  if (process.env.DEBUG === "1" && error.stack) process.stderr.write(`${error.stack}\n`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || rest.includes("--help")) {
    process.stdout.write(usage);
    return;
  }
  const { values } = parseArgs({ options, args: rest, allowPositionals: true, strict: true });
  switch (command) {
    case "inspect":
      await commandInspect(values);
      break;
    case "sign":
      await commandSign(values);
      break;
    case "buy":
      await commandBuy(values);
      break;
    case "resume":
      await commandResume(values);
      break;
    case "show":
      await commandShow(values);
      break;
    default:
      throw new DjehutyError("UNKNOWN_COMMAND", `Unknown command: ${command}`);
  }
}

main().catch((error) => {
  reportError(error);
  process.exitCode = 1;
});