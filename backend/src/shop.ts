// A small service on the local network that sells data over x402, so that the agent's purse has something to pay for.
// Payments go through the x402 project's own facilitator code (@x402/stellar), which runs in here.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Address, Keypair, TransactionBuilder, hash } from "@stellar/stellar-sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import * as chain from "./chain.ts";
import { chainOf } from "./chains.ts";
import { config } from "./config.ts";
import { circleRemote } from "./remote.ts";
import { USDC, exact } from "./treasury.ts";

const text = (s: string) => new TextEncoder().encode(s);
/** Accounts that stay the same as long as the sponsor does. */
const account = (sponsor: Keypair, name: string) => Keypair.fromRawEd25519Seed(hash(text(`local ${name} of ${sponsor.secret()}`)));
/** Who gets the money, and who sends the payments and pays the network's fee for them. */
const shopKeys = (sponsor: Keypair) => ({ seller: account(sponsor, "seller"), facilitator: account(sponsor, "facilitator") });

/** The package's own code, checks and highest fee. Only the network's name, address and passphrase are ours: see config. */
function facilitator(key: Keypair) {
  const scheme = new ExactStellarScheme([{
    address: key.publicKey(),
    async signAuthEntry() {
      throw new Error("a facilitator signs for nobody");
    },
    async signTransaction(envelope: string) {
      const tx = TransactionBuilder.fromXdr(envelope, config.passphrase);
      tx.sign(key);
      return { signedTxXdr: tx.toXdr(), signerAddress: key.publicKey() };
    },
  }], { rpcConfig: config.x402.rpc });
  type Args = Parameters<ExactStellarScheme["settle"]>;
  return async (payload: Args[0], offer: Args[1]) => {
    if (payload?.accepted?.network !== offer.network) throw new Error("a payment for another network");
    const { as } = config.x402;
    const result = await scheme.settle({ ...payload, accepted: { ...payload.accepted, network: as } }, { ...offer, network: as });
    return { ...result, network: offer.network };
  };
}

/** Makes its two accounts, and lets the seller hold this USDC. */
export async function openAccounts(sponsor: Keypair, usdc: string) {
  const { seller, facilitator } = shopKeys(sponsor);
  // Fails harmlessly for an account that is there already.
  for (const key of [seller, facilitator]) await chain.fund(key.publicKey()).catch(() => {});
  await chain.submit(seller, { contract: usdc, fn: "trust", args: [new Address(seller.publicKey()).toScVal()] });
}

/** Starts the service and returns what it sells. */
export async function startShop(sponsor: Keypair, usdc: () => Promise<string>) {
  const { seller, facilitator: payer } = shopKeys(sponsor);
  const settle = facilitator(payer);
  const goods: Record<string, { price: bigint; payTo: string; about: string }> = {
    "/bridge-fee": { price: USDC / 100n, payTo: seller.publicKey(), about: "Today's fee to move USDC to Base" },
    "/too-expensive": { price: 5n * USDC, payTo: seller.publicKey(), about: "The same, for more than the purse may pay at once" },
    "/stranger": { price: USDC / 100n, payTo: sponsor.publicKey(), about: "The same, sold by someone the owner did not approve" },
  };
  const server = createServer(async (req, res) => {
    const reply = (code: number, body: unknown, headers = {}) =>
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(body));
    try {
      const path = req.url ?? "";
      if (!Object.hasOwn(goods, path)) return reply(404, {});
      const { price, payTo, about } = goods[path];
      const offer = {
        scheme: "exact", network: config.x402.network, amount: String(price), asset: await usdc(), payTo, maxTimeoutSeconds: 60,
        extra: { areFeesSponsored: true },
      };
      const ask = (error: string, headers = {}) => reply(402, { error }, {
        ...headers,
        "PAYMENT-REQUIRED": encodePaymentRequiredHeader({
          x402Version: 2, error, resource: { url: `${origin}${path}`, description: about, mimeType: "application/json" }, accepts: [offer],
        }),
      });
      const header = req.headers["payment-signature"];
      if (typeof header !== "string") return ask("Payment required");
      let payload;
      try {
        payload = decodePaymentSignatureHeader(header);
      } catch {
        return reply(400, { error: "PAYMENT-SIGNATURE is not readable" });
      }
      // The goods first, so that nobody pays for an error.
      const fee = await circleRemote.fee(chainOf(6), 100n * USDC);
      const result = await settle(payload, offer);
      const paid = { "PAYMENT-RESPONSE": encodePaymentResponseHeader(result) };
      if (!result.success) {
        console.error("shop refused a payment: %o", result.errorMessage ?? result.errorReason);
        return ask(result.errorReason ?? "The payment failed", paid);
      }
      reply(200, { service: about, for: "100 USDC", fee: `${exact(fee)} USDC`, at: new Date().toISOString() }, paid);
    } catch (error) {
      console.error("shop: %o", (error as Error).message);
      reply(500, {});
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, payTo: seller.publicKey(), urls: Object.keys(goods).map((path) => origin + path) };
}
