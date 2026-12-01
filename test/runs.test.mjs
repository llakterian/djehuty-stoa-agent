import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPaymentPlan } from "../src/terms.mjs";
import { signPaymentPlan } from "../src/payment.mjs";
import { createRun, loadRun, publicRun, saveRun } from "../src/runs.mjs";
import { expectDjehutyError, makeContext } from "../fixtures/context.mjs";

const payer = "0x1111111111111111111111111111111111111111";
const nowSeconds = 1796117834;
const token = "0x13E6993417616De724F2b337D65063f229e96718";

describe("resumable run record", () => {
  it("saves run state with private permissions and restores bigint fields", async () => {
    const directory = await mkdtemp(join(tmpdir(), "djehuty-"));
    const context = await makeContext();
    const plan = createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const localPlan = {
      ...plan,
      payer: account.address,
      typedData: {
        ...plan.typedData,
        message: { ...plan.typedData.message, from: account.address },
      },
    };
    const signature = await signPaymentPlan(localPlan, privateKey);
    const run = createRun(localPlan, signature, directory);
    await saveRun(run);
    const loaded = await loadRun(run.filePath);
    assert.equal(loaded.status, "signed");
    assert.equal(loaded.plan.amountRaw, 10000n);
    assert.equal(loaded.plan.typedData.message.validBefore, BigInt(nowSeconds + 900));
    const publicRecord = publicRun(loaded);
    assert.equal(publicRecord.signature, undefined);
    assert.equal(publicRecord.service.id, "ed1bd215");
    assert.equal(publicRecord.payer, account.address);
    assert.equal(publicRecord.paymentId, loaded.plan.paymentId);
    assert.equal(publicRecord.status, "signed");
  });

  it("rejects a run file without a signed authorization", async () => {
    const directory = await mkdtemp(join(tmpdir(), "djehuty-"));
    const badPath = join(directory, "bad-run.json");
    await writeFile(badPath, JSON.stringify({ version: 1, signature: null, plan: { version: 1 } }), {
      mode: 0o644,
    });
    await chmod(badPath, 0o644);
    await expectDjehutyError(loadRun(badPath), "RUN_INVALID");
  });

  it("rejects corrupt run fields with coded errors", async () => {
    const directory = await mkdtemp(join(tmpdir(), "djehuty-"));
    const context = await makeContext();
    const plan = createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
    const signature = `0x${"11".repeat(32)}${"22".repeat(32)}1b`;
    const run = createRun(plan, signature, directory);
    await saveRun(run);
    const original = JSON.parse(await readFile(run.filePath, "utf8"));
    const mutations = [
      (record) => {
        record.plan.amountRaw = "abc";
      },
      (record) => {
        delete record.plan.typedData.message;
      },
      (record) => {
        record.proof = { blockNumber: "zzz", gasUsed: "1", amountRaw: "1" };
      },
    ];
    for (const [index, mutate] of mutations.entries()) {
      const record = structuredClone(original);
      mutate(record);
      const badPath = join(directory, `bad-${index}.json`);
      await writeFile(badPath, JSON.stringify(record), { mode: 0o600 });
      await expectDjehutyError(loadRun(badPath), "RUN_INVALID");
    }
  });
});