import { CHAIN_ID, EXPLORER_URL, USDG_ADDRESS } from "./constants.mjs";

function nullableString(value) {
  return value === null || value === undefined ? null : String(value);
}

export function evidenceFromRun(run) {
  const proof = run.proof ?? {};
  return {
    version: 1,
    generator: "Djehuty Stoa gasless buyer",
    generatedAt: new Date().toISOString(),
    status: run.status,
    network: {
      name: "Robinhood Chain",
      chainId: CHAIN_ID,
      usdg: USDG_ADDRESS,
      explorer: EXPLORER_URL,
    },
    service: {
      id: run.plan.service.id,
      name: run.plan.service.name,
      endpoint: run.plan.serviceUrl,
    },
    payment: {
      paymentId: run.plan.paymentId,
      amount: `${run.plan.amountUsdg} USDG`,
      amountBaseUnits: String(run.plan.amountRaw),
      payer: run.plan.payer,
      recipient: proof.recipient ?? run.plan.service.wallet,
      txHash: run.txHash,
      explorer: run.txHash ? `${EXPLORER_URL}/tx/${run.txHash}` : null,
      blockNumber: nullableString(proof.blockNumber),
    },
    proof: {
      authorizationUsed: Boolean(proof.authorizationUsed),
      transferVerified: Boolean(proof.transferVerified),
    },
    serviceResult: run.serviceResult,
    error: run.error,
  };
}