import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  parseEventLogs,
  parseSignature,
  recoverTypedDataAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CHAIN_ID,
  DEFAULT_RPC_URL,
  DjehutyError,
  EXPLORER_URL,
  robinhoodChain,
  USDG_ABI,
  USDG_ADDRESS,
} from "./constants.mjs";
import { readResponseBody } from "./terms.mjs";

const sameAddress = (left, right) => left.toLowerCase() === right.toLowerCase();

function checkPrivateKey(value, label) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value ?? "")) {
    throw new DjehutyError("INVALID_CONFIG", `${label} must be a 32-byte hex private key in .env`);
  }
  return value;
}

export async function signPaymentPlan(plan, payerPrivateKey) {
  const account = privateKeyToAccount(checkPrivateKey(payerPrivateKey, "PAYER_PRIVATE_KEY"));
  if (!sameAddress(account.address, plan.payer)) {
    throw new DjehutyError("PAYER_MISMATCH", "PAYER_PRIVATE_KEY does not belong to the payment plan payer");
  }
  const signature = await account.signTypedData(plan.typedData);
  const recovered = await recoverTypedDataAddress({ ...plan.typedData, signature });
  if (!sameAddress(recovered, account.address)) {
    throw new DjehutyError("SIGNATURE_INVALID", "Recovered signer does not match the payer");
  }
  return signature;
}

export function signatureParts(signature) {
  const parsed = parseSignature(signature);
  const v = Number(parsed.v ?? parsed.yParity + 27n);
  if (v !== 27 && v !== 28) throw new DjehutyError("SIGNATURE_INVALID", "Signature v value is invalid");
  return { v, r: parsed.r, s: parsed.s };
}

export function authorizationArguments(plan, signature) {
  const message = plan.typedData.message;
  const { v, r, s } = signatureParts(signature);
  return [
    message.from,
    message.to,
    message.value,
    message.validAfter,
    message.validBefore,
    message.nonce,
    v,
    r,
    s,
  ];
}

function clients(relayerPrivateKey, rpcUrl) {
  const relayer = privateKeyToAccount(checkPrivateKey(relayerPrivateKey, "RELAYER_PRIVATE_KEY"));
  const transport = http(rpcUrl ?? DEFAULT_RPC_URL, { timeout: 30_000 });
  return {
    relayer,
    publicClient: createPublicClient({ chain: robinhoodChain, transport }),
    walletClient: createWalletClient({ account: relayer, chain: robinhoodChain, transport }),
  };
}

export function validateReceipt(receipt, plan) {
  if (receipt.status !== "success") {
    throw new DjehutyError("TRANSACTION_REVERTED", "USDG payment transaction reverted", {
      details: { txHash: receipt.transactionHash },
    });
  }
  if (!receipt.to || !sameAddress(receipt.to, USDG_ADDRESS)) {
    throw new DjehutyError("RECEIPT_MISMATCH", "Transaction was not sent to the USDG contract", {
      details: { txHash: receipt.transactionHash },
    });
  }
  const events = parseEventLogs({ abi: USDG_ABI, logs: receipt.logs });
  const message = plan.typedData.message;
  const authorization = events.find(
    (event) =>
      event.eventName === "AuthorizationUsed" &&
      sameAddress(event.args.authorizer, message.from) &&
      event.args.nonce.toLowerCase() === message.nonce.toLowerCase(),
  );
  const transfer = events.find(
    (event) =>
      event.eventName === "Transfer" &&
      sameAddress(event.args.from, message.from) &&
      sameAddress(event.args.to, message.to) &&
      event.args.value >= message.value,
  );
  if (!authorization || !transfer) {
    throw new DjehutyError(
      "PAYMENT_PROOF_MISSING",
      "Receipt lacks the expected AuthorizationUsed and Transfer events",
      { details: { txHash: receipt.transactionHash } },
    );
  }
  return {
    txHash: receipt.transactionHash,
    blockNumber: receipt.blockNumber,
    blockHash: receipt.blockHash,
    gasUsed: receipt.gasUsed,
    payer: getAddress(message.from),
    recipient: getAddress(message.to),
    amountRaw: message.value,
    authorizationUsed: true,
    transferVerified: true,
    explorer: `${EXPLORER_URL}/tx/${receipt.transactionHash}`,
  };
}

export async function submitPayment(options) {
  const { plan, signature, existingTxHash, onTransaction } = options;
  const { relayer, publicClient, walletClient } = clients(options.relayerPrivateKey, options.rpcUrl);
  let chainId;
  try {
    chainId = await publicClient.getChainId();
  } catch (cause) {
    throw new DjehutyError("RPC_UNAVAILABLE", "Could not reach the Robinhood Chain RPC", { cause });
  }
  if (chainId !== CHAIN_ID) {
    throw new DjehutyError("WRONG_CHAIN", `RPC returned chain ${chainId}, expected ${CHAIN_ID}`);
  }

  let txHash = existingTxHash;
  if (!txHash) {
    const message = plan.typedData.message;
    const [balance, authorizationUsed, relayerBalance] = await Promise.all([
      publicClient.readContract({
        address: USDG_ADDRESS,
        abi: USDG_ABI,
        functionName: "balanceOf",
        args: [message.from],
      }),
      publicClient.readContract({
        address: USDG_ADDRESS,
        abi: USDG_ABI,
        functionName: "authorizationState",
        args: [message.from, message.nonce],
      }),
      publicClient.getBalance({ address: relayer.address }),
    ]);
    if (balance < message.value) {
      throw new DjehutyError(
        "INSUFFICIENT_USDG",
        `Payer has ${balance} base units but the service requires ${message.value}`,
      );
    }
    if (authorizationUsed) {
      throw new DjehutyError("AUTHORIZATION_USED", "This EIP-3009 authorization nonce was already used");
    }
    if (relayerBalance === 0n) {
      throw new DjehutyError("RELAYER_NEEDS_GAS", `Relayer ${relayer.address} has no ETH for gas`);
    }

    const call = {
      address: USDG_ADDRESS,
      abi: USDG_ABI,
      functionName: "transferWithAuthorization",
      args: authorizationArguments(plan, signature),
      account: relayer,
    };
    try {
      const { request } = await publicClient.simulateContract(call);
      txHash = await walletClient.writeContract(request);
    } catch (cause) {
      throw new DjehutyError("SUBMISSION_FAILED", "USDG authorization simulation or submission failed", {
        cause,
        details: { shortMessage: cause.shortMessage ?? cause.message },
      });
    }
    try {
      await onTransaction?.(txHash);
    } catch (cause) {
      throw new DjehutyError(
        "RUN_SAVE_FAILED",
        `Transaction ${txHash} was submitted, but its local run record could not be saved`,
        { cause, details: { txHash } },
      );
    }
  }

  let receipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
  } catch (cause) {
    throw new DjehutyError("RECEIPT_PENDING", `Transaction ${txHash} has no confirmed receipt yet`, {
      cause,
      details: { txHash },
    });
  }
  return validateReceipt(receipt, plan);
}

export async function callPaidService(plan, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const retries = options.retries ?? 5;
  const retryDelayMs = options.retryDelayMs ?? 4_000;
  let lastResponse;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(plan.serviceUrl, {
        headers: { accept: "application/json", "X-Stoa-Pay": plan.paymentHeader },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (cause) {
      throw new DjehutyError("SERVICE_UNREACHABLE", "The paid service could not be reached", { cause });
    }
    const { text, data } = await readResponseBody(response);
    if (response.ok) {
      return { status: response.status, body: data ?? text };
    }
    lastResponse = { status: response.status, body: text.slice(0, 2000) };
    if (response.status === 402 && attempt < retries) {
      options.onRetry?.(attempt + 1, lastResponse);
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      continue;
    }
    break;
  }
  throw new DjehutyError(
    "SERVICE_CALL_FAILED",
    "Payment is confirmed, but the paid service did not return a successful result",
    { details: { serviceResponse: lastResponse } },
  );
}
