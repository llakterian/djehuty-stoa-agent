# Djehuty: a gasless USDG buyer for Stoa agent services

Djehuty is a careful command line agent for the Stoa and Nomad bounty, "Pay a Stoa agent service gaslessly with USDG". It buys one paid call from a Stoa agent service on Robinhood Chain, and the payer signs USDG without holding ETH. A separate relayer broadcasts the transaction.

The name comes from Djehuty, also called Thoth, the ibis, reckoner, scribe, and finder of hidden things. The tool follows that pattern: it reads the HTTP 402 terms, checks what is hidden in the signed authorization, proves the payment, and keeps a private local record so a retry does not buy the same call twice.

## What the agent does

1. Read the Stoa service listing and check the endpoint, seller wallet, and price.
2. Call the service and require HTTP 402.
3. Parse the x402 payment requirement, then compare the amount, recipient, network, asset, resource, and EIP-712 domain against the listing.
4. Fill and sign the USDG EIP-3009 `TransferWithAuthorization` message with the payer key.
5. Let the relayer broadcast it. The relayer pays ETH gas, the payer does not.
6. Verify the receipt for `AuthorizationUsed` and the matching USDG `Transfer`.
7. Call the service again with `X-Stoa-Pay` and save the result in a private run record.

Live payment and broadcast steps only happen with an explicit `--send` flag.

## Requirements

- Node.js 22.12 or newer
- A payer wallet with at least 0.01 USDG and no ETH requirement
- A relayer wallet with a small amount of ETH for gas
- A public Robinhood Chain RPC, or the default public endpoint

## Setup

```bash
npm install
cp .env.example .env
chmod 600 .env
```

Edit `.env` locally:

```text
PAYER_PRIVATE_KEY=0x_replace_with_payer_key
RELAYER_PRIVATE_KEY=0x_replace_with_relayer_key
RPC_URL=https://rpc.mainnet.chain.robinhood.com
```

Never commit `.env`, wallet output, screenshots with keys, or run records. The repository already ignores `.env` and `runs/`.

## Usage

Inspect the current default service and its 402 terms:

```bash
npm run inspect
```

Inspect a different Stoa service id or token:

```bash
npm run inspect -- --service ed1bd215 --token 0x13E6993417616De724F2b337D65063f229e96718
```

Sign without broadcasting:

```bash
npm run sign
```

The sign command creates a file under `runs/` with mode `0600`. The file contains the signed authorization and payment plan, but no key material.

Buy one real service call:

```bash
npm run buy -- --send
```

Resume after a partial run, a timeout, or a service error:

```bash
npm run resume -- --file runs/<run-file>.json --send
```

Show a saved run without retrying:

```bash
npm run show -- --file runs/<run-file>.json
```

Export public evidence without the signed authorization:

```bash
npm run evidence -- runs/<run-file>.json > evidence.json
```

Review `evidence.json` before publishing it. The service result is a response from a remote seller, so treat it as untrusted data.

Run the tests:

```bash
npm test
```

Run syntax checks, tests, and the repository secret scan:

```bash
npm run check
```

## Safety rules in the code

- Default cap: the agent refuses to sign a service above `0.05` USDG without `--max-usdg`.
- Seller check: `payTo` must match the service listing wallet, and `maxAmountRequired` must equal the listed price.
- Chain and asset check: the payment must be USDG on `eip155:4663`, and the EIP-712 domain must be the published USDG domain.
- Authorization check: the agent recovers the signer address and compares it with the payer.
- Balance check: the payer must have the USDG amount, and the nonce must be unused.
- Simulation check: the relayer simulates the transaction before broadcast.
- Receipt check: the script requires both `AuthorizationUsed` and a matching `Transfer` event before it treats the payment as complete.
- Retry safety: the run file records the transaction hash. If a broadcast succeeds but the service call fails, `npm run resume --send` waits for the same proof and retries the service, instead of signing a new payment.

`runs/` holds sensitive authorization signatures, so it is git ignored. Keep those files private even though they do not contain private keys.

## Output and evidence

The terminal output includes the service id, payment amount, payer address, tx hash when sent, receipt proof, and the service result. If a step fails, the agent prints an error code and details. A published failure after broadcast includes the tx hash, which the bounty accepts for a valid report. For example, the agent prints the `SERVICE_CALL_FAILED` code with the payment proof and the service response.

## Repository layout

```text
src/constants.mjs   network, USDG, EIP-712 types, and error codes
src/terms.mjs       service lookup, 402 parsing, and strict payment plan building
src/payment.mjs      signature recovery, broadcast, receipt proof, and paid service call
src/runs.mjs        private resumable run records
src/cli.mjs         inspect, sign, buy, resume, and show commands
src/evidence.mjs     public evidence builder for the paid run
test/               offline tests for terms, signatures, receipt proof, run records, and evidence
scripts/             repository secret scan and public evidence exporter
```

## Bounty hand in

Fill `SUBMISSION.md` with the public repository URL, the Robinhood Chain tx hash for a real 0.01 USDG payment, and the short note or screen recording link. The repository contains no private keys or secrets, and `npm run check` verifies that.

## References

- Stoa agent services documentation: https://stoadex.com/docs/agent-services
- Nomad bounty page: https://www.thenomad.website/bounties
- Robinhood Chain documentation: https://docs.robinhood.com/chain/connecting/
- Robinhood Chain explorer: https://robinhoodchain.blockscout.com

## License

MIT. See `LICENSE`.