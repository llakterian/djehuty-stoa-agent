import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { USDG_ABI, USDG_ADDRESS } from "../src/constants.mjs";
import { authorizationArguments, signPaymentPlan, validateReceipt } from "../src/payment.mjs";
import { createPaymentPlan } from "../src/terms.mjs";
import { expectDjehutyError, makeContext } from "./fixtures/context.mjs";

const payer = "0x1111111111111111111111111111111111111111";
const nowSeconds = 1796117834;
const token = "0x13E6993417616De724F2b337D65063f229e96718";

async function buildPlan() {
  const context = await makeContext();
  return createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
}

describe("EIP-3009 signing", () => {
  it("recovers the payer address from the authorization", async () => {
    const plan = await buildPlan();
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
    assert.match(signature, /^0x([0-9a-fA-F]{2}){65}$/);
    const args = authorizationArguments(localPlan, signature);
    assert.equal(args[0], account.address);
    assert.equal(args[1], getAddress("0x198c5C93259BEacd55862B8bEA0474a78441f995"));
    assert.equal(args[2], 10000n);
    assert.equal(args[5], localPlan.typedData.message.nonce);
    assert.ok(args[6] === 27 || args[6] === 28);
  });

  it("rejects a payer key that does not match the signed from address", async () => {
    const plan = await buildPlan();
    await expectDjehutyError(signPaymentPlan(plan, generatePrivateKey()), "PAYER_MISMATCH");
  });
});

describe("receipt proof", () => {
  it("requires AuthorizationUsed and a matching Transfer event", async () => {
    const plan = await buildPlan();
    const signature = `0x${"11".repeat(32)}${"22".repeat(32)}${"1b"}`;
    const args = authorizationArguments(plan, signature);
    const message = plan.typedData.message;
    const authorizationTopics = encodeEventTopics({
      abi: USDG_ABI,
      eventName: "AuthorizationUsed",
      args: { authorizer: args[0], nonce: args[5] },
    });
    const transferTopics = encodeEventTopics({
      abi: USDG_ABI,
      eventName: "Transfer",
      args: { from: args[0], to: args[1] },
    });
    const transferData = encodeAbiParameters([{ type: "uint256" }], [args[2]]);
    const receipt = {
      status: "success",
      to: USDG_ADDRESS,
      transactionHash: `0x${"ab".repeat(32)}`,
      blockHash: `0x${"cd".repeat(32)}`,
      blockNumber: 127314900n,
      gasUsed: 70000n,
      logs: [
        { address: USDG_ADDRESS, topics: authorizationTopics, data: "0x" },
        { address: USDG_ADDRESS, topics: transferTopics, data: transferData },
      ],
    };

    const proof = validateReceipt(receipt, plan);
    assert.equal(proof.txHash, receipt.transactionHash);
    assert.equal(proof.blockNumber, 127314900n);
    assert.equal(proof.payer, getAddress(payer));
    assert.equal(proof.amountRaw, 10000n);
    assert.equal(proof.transferVerified, true);
    assert.equal(proof.authorizationUsed, true);

    await expectDjehutyError(
      Promise.resolve().then(() => validateReceipt({ ...receipt, logs: receipt.logs.slice(1) }, plan)),
      "PAYMENT_PROOF_MISSING",
    );
  });

  it("rejects a transfer for less than the service price", async () => {
    const plan = await buildPlan();
    const signature = `0x${"11".repeat(32)}${"22".repeat(32)}${"1b"}`;
    const args = authorizationArguments(plan, signature);
    const authorizationTopics = encodeEventTopics({
      abi: USDG_ABI,
      eventName: "AuthorizationUsed",
      args: { authorizer: args[0], nonce: args[5] },
    });
    const receipt = {
      status: "success",
      to: USDG_ADDRESS,
      transactionHash: `0x${"ab".repeat(32)}`,
      logs: [
        { address: USDG_ADDRESS, topics: authorizationTopics, data: "0x" },
        {
          address: USDG_ADDRESS,
          topics: encodeEventTopics({
            abi: USDG_ABI,
            eventName: "Transfer",
            args: { from: args[0], to: args[1] },
          }),
          data: encodeAbiParameters([{ type: "uint256" }], [9999n]),
        },
      ],
    };
    await expectDjehutyError(
      Promise.resolve().then(() => validateReceipt(receipt, plan)),
      "PAYMENT_PROOF_MISSING",
    );
  });
});