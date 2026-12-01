import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encodeAbiParameters,
  getAddress,
  toEventSelector,
  toFunctionSelector,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AUTHORIZATION_USED_EVENT_TOPIC,
  CHAIN_ID,
  TRANSFER_EVENT_TOPIC,
  TRANSFER_WITH_AUTHORIZATION_SELECTOR,
  USDG_ABI,
  USDG_ADDRESS,
} from "../src/constants.mjs";
import {
  authorizationArguments,
  signPaymentPlan,
  signatureParts,
  validateReceipt,
} from "../src/payment.mjs";
import { createPaymentPlan } from "../src/terms.mjs";
import { expectDjehutyError, makeContext } from "../fixtures/context.mjs";

const payer = "0x1111111111111111111111111111111111111111";
const nowSeconds = 1796117834;
const token = "0x13E6993417616De724F2b337D65063f229e96718";

async function buildPlan() {
  const context = await makeContext();
  return createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
}

function eventTopicFromAbi(name) {
  const event = USDG_ABI.find((item) => item.type === "event" && item.name === name);
  if (!event) throw new Error(`missing event ${name}`);
  return toEventSelector(`${event.name}(${event.inputs.map((input) => input.type).join(",")})`);
}

function functionSelectorFromAbi(name) {
  const fn = USDG_ABI.find((item) => item.type === "function" && item.name === name);
  if (!fn) throw new Error(`missing function ${name}`);
  return toFunctionSelector(`${fn.name}(${fn.inputs.map((input) => input.type).join(",")})`);
}

function addressTopic(address) {
  return `0x${address.toLowerCase().slice(2).padStart(64, "0")}`;
}

function integerData(value) {
  return encodeAbiParameters([{ type: "uint256" }], [value]);
}

function authorizationLog(address) {
  const message = {
    from: payer,
    to: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
  };
  return {
    address,
    topics: [AUTHORIZATION_USED_EVENT_TOPIC, addressTopic(message.from), "0xb527cc03270a1036f7ee1fc2b00956450b9da9ce17545a9ef132946e1d528396"],
    data: "0x",
  };
}

function transferLog(address, value) {
  const from = payer;
  const to = "0x198c5C93259BEacd55862B8bEA0474a78441f995";
  return {
    address,
    topics: [TRANSFER_EVENT_TOPIC, addressTopic(from), addressTopic(to)],
    data: integerData(value),
  };
}

function receipt(options) {
  return {
    status: "success",
    chainId: options.chainId ?? CHAIN_ID,
    to: options.to ?? USDG_ADDRESS,
    transactionHash: options.transactionHash ?? `0x${"AB".repeat(32)}`,
    blockHash: `0x${"CD".repeat(32)}`,
    blockNumber: options.blockNumber ?? 127314900n,
    gasUsed: 70000n,
    logs: options.logs,
  };
}

describe("USDG ABI guards", () => {
  it("locks the on-chain event and function selectors to the published hash constants", () => {
    assert.equal(eventTopicFromAbi("Transfer"), TRANSFER_EVENT_TOPIC);
    assert.equal(eventTopicFromAbi("AuthorizationUsed"), AUTHORIZATION_USED_EVENT_TOPIC);
    assert.equal(functionSelectorFromAbi("transferWithAuthorization"), TRANSFER_WITH_AUTHORIZATION_SELECTOR);
    assert.equal(TRANSFER_WITH_AUTHORIZATION_SELECTOR, "0xe3ee160e");
  });
});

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
    const parts = signatureParts(signature);
    assert.ok(parts.v === 27 || parts.v === 28);
    const args = authorizationArguments(localPlan, signature);
    assert.equal(args[0], account.address);
    assert.equal(args[1], getAddress("0x198c5C93259BEacd55862B8bEA0474a78441f995"));
    assert.equal(args[2], 10000n);
    assert.equal(args[5], localPlan.typedData.message.nonce);
  });

  it("rejects a payer key that does not match the signed from address", async () => {
    const plan = await buildPlan();
    await expectDjehutyError(signPaymentPlan(plan, generatePrivateKey()), "PAYER_MISMATCH");
  });
});

describe("receipt proof", () => {
  it("requires AuthorizationUsed and an exact Transfer emitted by USDG", async () => {
    const plan = await buildPlan();
    const signature = `0x${"11".repeat(32)}${"22".repeat(32)}${"1b"}`;
    const args = authorizationArguments(plan, signature);
    assert.equal(args[2], 10000n);

    const proof = validateReceipt(
      receipt({
        logs: [authorizationLog(USDG_ADDRESS), transferLog(USDG_ADDRESS, 10000n)],
        transactionHash: `0x${"AB".repeat(32)}`,
      }),
      plan,
    );

    assert.equal(proof.txHash.toLowerCase(), `0x${"ab".repeat(32)}`);
    assert.equal(proof.blockNumber, 127314900n);
    assert.equal(proof.payer, getAddress(payer));
    assert.equal(proof.recipient, "0x198c5C93259BEacd55862B8bEA0474a78441f995");
    assert.equal(proof.amountRaw, 10000n);
    assert.equal(proof.transferVerified, true);
    assert.equal(proof.authorizationUsed, true);
  });

  it("rejects events from a different contract address", async () => {
    const plan = await buildPlan();
    const foreignAddress = "0x000000000000000000000000000000000000dEaD";
    await expectDjehutyError(
      Promise.resolve().then(() =>
        validateReceipt(
          receipt({ logs: [authorizationLog(foreignAddress), transferLog(foreignAddress, 10000n)] }),
          plan,
        ),
      ),
      "PAYMENT_PROOF_MISSING",
    );
  });

  it("rejects a transfer for more than the signed amount", async () => {
    const plan = await buildPlan();
    await expectDjehutyError(
      Promise.resolve().then(() =>
        validateReceipt(
          receipt({ logs: [authorizationLog(USDG_ADDRESS), transferLog(USDG_ADDRESS, 10001n)] }),
          plan,
        ),
      ),
      "PAYMENT_PROOF_MISSING",
    );
  });

  it("rejects a payment mined before the requested payment block", async () => {
    const plan = await buildPlan();
    await expectDjehutyError(
      Promise.resolve().then(() =>
        validateReceipt(
          receipt({
            logs: [authorizationLog(USDG_ADDRESS), transferLog(USDG_ADDRESS, 10000n)],
            blockNumber: 127314883n,
          }),
          plan,
        ),
      ),
      "PAYMENT_BLOCK_TOO_LOW",
    );
  });

  it("rejects a receipt from a different chain", async () => {
    const plan = await buildPlan();
    await expectDjehutyError(
      Promise.resolve().then(() =>
        validateReceipt(
          receipt({
            logs: [authorizationLog(USDG_ADDRESS), transferLog(USDG_ADDRESS, 10000n)],
            chainId: 1,
          }),
          plan,
        ),
      ),
      "WRONG_CHAIN",
    );
  });
});