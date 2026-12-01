import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evidenceFromRun } from "../src/evidence.mjs";

describe("public evidence", () => {
  it("keeps tx and result details but drops the signed authorization", () => {
    const run = {
      status: "complete",
      plan: {
        service: { id: "ed1bd215", name: "Stoa trade brief (example)" },
        serviceUrl: "https://stoadex.com/api/v1/services/example/brief",
        paymentId: "6d8cfaa91a54beb3",
        amountUsdg: "0.01",
        amountRaw: 10000n,
        payer: "0x1111111111111111111111111111111111111111",
        typedData: {
          message: {
            from: "0x1111111111111111111111111111111111111111",
            to: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
          },
        },
      },
      txHash: "0x1234",
      proof: {
        recipient: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
        blockNumber: 127314900n,
        authorizationUsed: true,
        transferVerified: true,
      },
      serviceResult: { example: true },
      signature: "secret-in-run-only",
    };
    const evidence = evidenceFromRun(run);
    assert.equal(evidence.payment.amount, "0.01 USDG");
    assert.equal(evidence.payment.amountBaseUnits, "10000");
    assert.equal(evidence.payment.txHash, "0x1234");
    assert.equal(evidence.payment.recipient, "0x198c5C93259BEacd55862B8bEA0474a78441f995");
    assert.equal(evidence.payment.blockNumber, "127314900");
    assert.equal(evidence.proof.authorizationUsed, true);
    assert.equal(evidence.proof.transferVerified, true);
    const serialized = JSON.stringify(evidence);
    assert.equal(serialized.includes("signature"), false);
    assert.equal(serialized.includes("secret-in-run-only"), false);
    assert.equal(serialized.includes("0x1234"), true);
  });
});