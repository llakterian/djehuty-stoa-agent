import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DjehutyError } from "../../src/constants.mjs";
import { getPaymentContext } from "../../src/terms.mjs";

let cached;

export async function fixture() {
  if (!cached) cached = JSON.parse(await readFile(new URL("./agent-service.json", import.meta.url), "utf8"));
  return cached;
}

export async function makeContext(options = {}) {
  const data = await fixture();
  const payload = structuredClone(data.payload);
  if (options.mutate) options.mutate(payload);
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/services")) {
      return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify(payload), { status: options.serviceStatus ?? 402, headers: { "content-type": "application/json" } });
  };
  return getPaymentContext({ serviceId: "ed1bd215", fetchImpl });
}

export async function expectDjehutyError(promise, code) {
  await assert.rejects(promise, (error) => {
    if (!(error instanceof DjehutyError)) return false;
    assert.equal(error.code, code, `${error.code}: ${error.message}`);
    return true;
  });
}