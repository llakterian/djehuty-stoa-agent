import { formatUnits, getAddress, isAddress, parseUnits } from "viem";
import {
  CHAIN_ID,
  DEFAULT_MAX_USDG,
  DEFAULT_TTL_SECONDS,
  DjehutyError,
  MAX_TTL_SECONDS,
  NETWORK,
  STOA_API_BASE,
  TRANSFER_WITH_AUTHORIZATION_TYPES,
  USDG_ADDRESS,
} from "./constants.mjs";

const sameAddress = (left, right) => left.toLowerCase() === right.toLowerCase();

function checkedAddress(value, label) {
  if (typeof value !== "string" || !isAddress(value)) {
    throw new DjehutyError("INVALID_TERMS", `${label} is not a valid address`);
  }
  return getAddress(value);
}

function checkedInteger(value, label) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new DjehutyError("INVALID_TERMS", `${label} must be a base 10 unsigned integer string`);
  }
  try {
    const parsed = BigInt(value);
    if (parsed < 0n) throw new Error("negative");
    return parsed;
  } catch (cause) {
    throw new DjehutyError("INVALID_TERMS", `${label} is not an unsigned integer`, { cause });
  }
}

function checkedService(service) {
  if (typeof service?.id !== "string" || !/^[a-z0-9]+$/i.test(service.id)) {
    throw new DjehutyError("INVALID_SERVICE", "Service listing id is invalid");
  }
  if (typeof service.price !== "string" || !/^\d+(?:\.\d+)?$/.test(service.price)) {
    throw new DjehutyError("INVALID_SERVICE", "Service listing price must be a decimal string");
  }
  try {
    const amount = parseUnits(service.price, 6);
    if (amount <= 0n) throw new Error("zero");
  } catch (cause) {
    throw new DjehutyError("INVALID_SERVICE", "Service listing price is not a positive decimal USDG amount", { cause });
  }
  checkedAddress(service.wallet, "Service wallet");
  getServiceUrl(service);
  return service;
}

export async function readResponseBody(response) {
  const text = await response.text();
  if (!text) return { text, data: null };
  try {
    return { text, data: JSON.parse(text) };
  } catch {
    return { text, data: null };
  }
}

async function fetchJson(url, fetchImpl, expectedStatus = 200) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (cause) {
    throw new DjehutyError("HTTP_REQUEST_FAILED", `Could not fetch ${url}`, { cause });
  }
  const { text, data } = await readResponseBody(response);
  if (response.status !== expectedStatus || data === null) {
    throw new DjehutyError(
      "UNEXPECTED_RESPONSE",
      `Expected HTTP ${expectedStatus} JSON from ${url}, received HTTP ${response.status}`,
      { details: { status: response.status, body: text.slice(0, 1000) } },
    );
  }
  return data;
}

export async function getService(serviceId, options = {}) {
  if (!/^[a-z0-9]+$/i.test(serviceId)) {
    throw new DjehutyError("INVALID_SERVICE", "Service id must contain only letters and numbers");
  }
  const apiBase = options.apiBase ?? STOA_API_BASE;
  const data = await fetchJson(`${apiBase}/services`, options.fetchImpl ?? fetch);
  if (!Array.isArray(data.services)) {
    throw new DjehutyError("INVALID_SERVICE", "Service listing response has no services array");
  }
  const service = data.services.find((item) => item.id === serviceId);
  if (!service) throw new DjehutyError("SERVICE_NOT_FOUND", `Service ${serviceId} is not listed`);
  if (!service.active) throw new DjehutyError("SERVICE_PAUSED", `Service ${serviceId} is not active`);
  checkedService(service);
  return service;
}

export function getServiceUrl(service, token) {
  const url = new URL(service.endpoint);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new DjehutyError("INVALID_SERVICE", "Service endpoint must be a clean HTTPS URL");
  }
  if (token) url.searchParams.set("token", checkedAddress(token, "Token"));
  return url.toString();
}

export async function getPaymentContext(options) {
  const service = await getService(options.serviceId, options);
  const serviceUrl = getServiceUrl(service, options.token);
  let response;
  try {
    response = await (options.fetchImpl ?? fetch)(serviceUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (cause) {
    throw new DjehutyError("HTTP_REQUEST_FAILED", `Could not call ${serviceUrl}`, { cause });
  }
  const { text, data } = await readResponseBody(response);
  if (response.status !== 402 || data === null) {
    throw new DjehutyError(
      "PAYMENT_TERMS_MISSING",
      `Expected HTTP 402 payment terms, received HTTP ${response.status}. No payment was made.`,
      { details: { status: response.status, body: text.slice(0, 1000) } },
    );
  }
  return { service, serviceUrl, payload: data };
}

export function selectPaymentRequirement({ service, serviceUrl, payload, maxUsdg = DEFAULT_MAX_USDG }) {
  const accepts = Array.isArray(payload.accepts)
    ? payload.accepts
    : payload.x402
      ? [payload.x402]
      : [];
  const candidates = accepts.filter(
    (item) =>
      item?.scheme === "exact" &&
      item?.network === NETWORK &&
      typeof item?.asset === "string" &&
      sameAddress(item.asset, USDG_ADDRESS),
  );
  if (candidates.length === 0) {
    throw new DjehutyError("UNSUPPORTED_TERMS", "No exact USDG payment option for Robinhood Chain was offered");
  }

  const expectedAmount = parseUnits(service.price, 6);
  if (typeof maxUsdg !== "string" || !/^\d+(?:\.\d+)?$/.test(maxUsdg)) {
    throw new DjehutyError("INVALID_CONFIG", "Maximum allowed amount must be a decimal USDG string");
  }
  const maximumAmount = parseUnits(maxUsdg, 6);
  if (expectedAmount > maximumAmount) {
    throw new DjehutyError(
      "PRICE_CAP_EXCEEDED",
      `Service costs ${formatUnits(expectedAmount, 6)} USDG, above the ${maxUsdg} USDG cap`,
    );
  }

  const requirement = candidates.find((item) => {
    try {
      return (
        typeof item.payTo === "string" &&
        sameAddress(item.payTo, service.wallet) &&
        checkedInteger(item.maxAmountRequired, "Price") === expectedAmount
      );
    } catch {
      return false;
    }
  });
  if (!requirement) {
    throw new DjehutyError(
      "TERMS_MISMATCH",
      "The 402 response does not match the listed seller wallet and price. No payment was signed.",
    );
  }

  if (requirement.resource) {
    let resource;
    try {
      resource = new URL(requirement.resource);
    } catch {
      throw new DjehutyError("TERMS_MISMATCH", "Payment resource is not a valid URL");
    }
    if (resource.protocol !== "https:") {
      throw new DjehutyError("TERMS_MISMATCH", "Payment resource must use HTTPS");
    }
    const endpoint = new URL(serviceUrl);
    if (resource.origin !== endpoint.origin || resource.pathname !== endpoint.pathname) {
      throw new DjehutyError("TERMS_MISMATCH", "Payment resource does not match the service endpoint");
    }
  }

  const domain = requirement.sign?.domain;
  const message = requirement.sign?.message;
  if (
    requirement.sign?.primaryType !== "TransferWithAuthorization" ||
    domain?.name !== "Global Dollar" ||
    domain?.version !== "1" ||
    Number(domain?.chainId) !== CHAIN_ID ||
    typeof domain?.verifyingContract !== "string" ||
    !sameAddress(domain.verifyingContract, USDG_ADDRESS)
  ) {
    throw new DjehutyError("INVALID_TERMS", "The EIP-712 domain is not the expected USDG domain");
  }
  if (
    typeof message?.to !== "string" ||
    !sameAddress(message.to, requirement.payTo) ||
    checkedInteger(message.value, "Message value") !== expectedAmount ||
    message.nonce !== requirement.nonce ||
    !/^0x[0-9a-fA-F]{64}$/.test(requirement.nonce)
  ) {
    throw new DjehutyError("INVALID_TERMS", "The EIP-712 message does not match the payment terms");
  }

  const advertisedTimeout = Number(requirement.maxTimeoutSeconds ?? MAX_TTL_SECONDS);
  if (!Number.isFinite(advertisedTimeout) || advertisedTimeout <= 0) {
    throw new DjehutyError("INVALID_TERMS", "Payment timeout is invalid");
  }

  return {
    requirement,
    amountRaw: expectedAmount,
    amountUsdg: formatUnits(expectedAmount, 6),
    maxTimeoutSeconds: Math.min(advertisedTimeout, MAX_TTL_SECONDS),
  };
}

export function createPaymentPlan(context) {
  const payer = checkedAddress(context.payer, "Payer");
  const selected = selectPaymentRequirement(context);
  const { requirement } = selected;
  const nowSeconds = context.nowSeconds ?? Math.floor(Date.now() / 1000);
  const requestedTtl = context.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(nowSeconds) || !Number.isInteger(requestedTtl) || requestedTtl <= 0) {
    throw new DjehutyError("INVALID_CONFIG", "Current time and authorization lifetime must be positive integers");
  }
  const ttlSeconds = Math.min(requestedTtl, selected.maxTimeoutSeconds);
  const validBefore = BigInt(nowSeconds + ttlSeconds);
  const message = {
    from: payer,
    to: getAddress(requirement.payTo),
    value: selected.amountRaw,
    validAfter: 0n,
    validBefore,
    nonce: requirement.nonce,
  };
  const headerTemplate = requirement.header?.["X-Stoa-Pay"];
  if (typeof headerTemplate !== "string") {
    throw new DjehutyError("INVALID_TERMS", "The X-Stoa-Pay header template is missing");
  }
  const paymentHeader = headerTemplate
    .replaceAll("<payer address>", payer)
    .replaceAll("<payer>", payer);
  if (paymentHeader.includes("<") || paymentHeader.includes(">")) {
    throw new DjehutyError("INVALID_TERMS", "The payment header still contains placeholders");
  }
  const parts = paymentHeader.split(":");
  if (
    parts.length !== 5 ||
    parts[0] !== "stoa3009" ||
    parts[1] !== context.service.id ||
    !/^[a-z0-9]+$/i.test(parts[2]) ||
    !/^\d+$/.test(parts[3]) ||
    !sameAddress(parts[4], payer)
  ) {
    throw new DjehutyError("INVALID_TERMS", "The X-Stoa-Pay proof format is invalid");
  }

  return {
    version: 1,
    service: context.service,
    serviceUrl: context.serviceUrl,
    payer,
    paymentId: parts[2],
    paymentBlock: BigInt(parts[3]),
    paymentHeader,
    amountRaw: selected.amountRaw,
    amountUsdg: selected.amountUsdg,
    terms: requirement,
    typedData: {
      domain: {
        name: "Global Dollar",
        version: "1",
        chainId: CHAIN_ID,
        verifyingContract: USDG_ADDRESS,
      },
      types: TRANSFER_WITH_AUTHORIZATION_TYPES,
      primaryType: "TransferWithAuthorization",
      message,
    },
  };
}
