import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPaymentPlan, getService } from "../src/terms.mjs";
import { expectDjehutyError, makeContext } from "../fixtures/context.mjs";

const payer = "0x1111111111111111111111111111111111111111";
const nowSeconds = 1796117834;
const token = "0x13E6993417616De724F2b337D65063f229e96718";

describe("402 payment terms", () => {
  it("builds a checked EIP-3009 plan for the listed service", async () => {
    const context = await makeContext();
    const plan = createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
    assert.equal(plan.amountUsdg, "0.01");
    assert.equal(plan.amountRaw, 10000n);
    assert.equal(plan.typedData.message.from, payer);
    assert.equal(plan.typedData.message.to, "0x198c5C93259BEacd55862B8bEA0474a78441f995");
    assert.equal(plan.typedData.message.value, 10000n);
    assert.equal(plan.typedData.message.validAfter, 0n);
    assert.equal(plan.typedData.message.validBefore, BigInt(nowSeconds + 900));
    assert.equal(plan.typedData.message.validBefore, 1796118734n);
    assert.equal(plan.paymentId, "6d8cfaa91a54beb3");
    assert.equal(plan.paymentBlock, 127314884n);
    assert.equal(
      plan.paymentHeader,
      `stoa3009:ed1bd215:6d8cfaa91a54beb3:127314884:${payer}`,
    );
  });

  it("never signs more than the configured cap", async () => {
    const context = await makeContext();
    await expectDjehutyError(
      Promise.resolve().then(() =>
        createPaymentPlan({ ...context, payer, token, maxUsdg: "0.005", nowSeconds }),
      ),
      "PRICE_CAP_EXCEEDED",
    );
  });

  it("refuses terms that change the seller wallet or price", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].payTo = "0x2222222222222222222222222222222222222222";
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "TERMS_MISMATCH",
    );
  });

  it("refuses the wrong asset or network", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].asset = "0x2222222222222222222222222222222222222222";
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "UNSUPPORTED_TERMS",
    );
  });

  it("refuses a foreign EIP-712 domain", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].sign.domain.chainId = 1;
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "INVALID_TERMS",
    );
  });

  it("refuses a payment link that points at a different endpoint", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].resource = "https://stoadex.com/other-service";
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "TERMS_MISMATCH",
    );
  });

  it("stops when a service answers without asking for payment", async () => {
    await expectDjehutyError(makeContext({ serviceStatus: 200 }), "PAYMENT_TERMS_MISSING");
  });

  it("reads the object form of an x402 payment requirement", async () => {
    const context = await makeContext({
      mutate: (payload) => {
        payload.x402 = payload.accepts[0];
        delete payload.accepts;
      },
    });
    const plan = createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 900 });
    assert.equal(plan.amountRaw, 10000n);
    assert.equal(plan.paymentHeader, `stoa3009:ed1bd215:6d8cfaa91a54beb3:127314884:${payer}`);
  });

  it("clamps the authorization lifetime to the service maximum", async () => {
    const context = await makeContext();
    const plan = createPaymentPlan({ ...context, payer, token, nowSeconds, ttlSeconds: 99999 });
    assert.equal(plan.typedData.message.validBefore, BigInt(nowSeconds + 3600));
  });

  it("refuses a malformed payment resource URL", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].resource = "not a url";
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "TERMS_MISMATCH",
    );
  });

  it("refuses a hexadecimal amount instead of a quoted base 10 amount", async () => {
    await expectDjehutyError(
      makeContext({
        mutate: (payload) => {
          payload.accepts[0].maxAmountRequired = "0x2710";
        },
      }).then((context) => createPaymentPlan({ ...context, payer, token, nowSeconds })),
      "TERMS_MISMATCH",
    );
  });

  it("refuses an invalid spending cap string", async () => {
    const context = await makeContext();
    await expectDjehutyError(
      Promise.resolve().then(() =>
        createPaymentPlan({ ...context, payer, token, maxUsdg: "not-a-number", nowSeconds }),
      ),
      "INVALID_CONFIG",
    );
  });

  it("refuses a service listing with a bad services shape or price", async () => {
    function fetchWith(services) {
      return async () => new Response(JSON.stringify({ services }), { status: 200 });
    }
    await expectDjehutyError(getService("ed1bd215", { fetchImpl: fetchWith({ error: "rate limit" }) }), "INVALID_SERVICE");
    await expectDjehutyError(
      getService("ed1bd215", {
        fetchImpl: fetchWith([
          { id: "ed1bd215", active: true, price: 0.01, endpoint: "https://example.test/service" },
        ]),
      }),
      "INVALID_SERVICE",
    );
  });
});