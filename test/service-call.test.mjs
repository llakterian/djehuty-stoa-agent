import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { callPaidService } from "../src/payment.mjs";
import { DjehutyError } from "../src/constants.mjs";

const plan = {
  serviceUrl: "https://example.test/agent",
  paymentHeader: "stoa3009:service:payment:block:payer",
};

function jsonResponse(value, status) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    if (!(error instanceof DjehutyError)) return false;
    assert.equal(error.code, code);
    return true;
  });
}

describe("paid service retry", () => {
  it("keeps the same payment proof across HTTP 402 retries", async () => {
    const sentHeaders = [];
    let calls = 0;
    const fetchImpl = async (_url, init) => {
      calls += 1;
      sentHeaders.push(init.headers["X-Stoa-Pay"]);
      if (calls < 3) return jsonResponse({ error: "payment not found" }, 402);
      return jsonResponse({ result: "paid call" }, 200);
    };
    const result = await callPaidService(plan, { fetchImpl, retries: 3, retryDelayMs: 1 });
    assert.equal(calls, 3);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { result: "paid call" });
    assert.deepEqual(sentHeaders, [
      plan.paymentHeader,
      plan.paymentHeader,
      plan.paymentHeader,
    ]);
  });

  it("does not retry a non-402 failure", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ error: "internal" }, 500);
    };
    await expectCode(callPaidService(plan, { fetchImpl, retries: 3, retryDelayMs: 1 }), "SERVICE_CALL_FAILED");
    assert.equal(calls, 1);
  });

  it("fails fast when the service is unreachable", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      throw new Error("socket closed");
    };
    await expectCode(callPaidService(plan, { fetchImpl, retries: 3, retryDelayMs: 1 }), "SERVICE_UNREACHABLE");
    assert.equal(calls, 1);
  });
});