# Backend API

- **Base URL:** where the server runs, `http://127.0.0.1:4000` by default.
- **Authentication:** a session cookie, from a password or from the owner's key. Without one every route answers 401, except those that open a session. No session replaces the signature of the owner's key: changing a treasury needs that too, and the server and then the contract check it.

The full reference, with every field, examples and a button to try each read, is in the app at `/docs`. Its source is [`reference.tsx`](../frontend/src/docs/reference.tsx). This page is the overview. For tools, such as client generators, [`openapi.yaml`](openapi.yaml) describes the same API in OpenAPI 3.1.

## Conventions

- Amounts are strings of digits in units of 0.0000001 USDC: `"10000000"` is 1 USDC.
- Times are milliseconds since 1970, in UTC.
- A `POST` needs `content-type: application/json` and a body of at most 64,000 characters.
- A session ends a day after its last use, a week after it began, or when the server restarts. A read that ends in `?idle` does not count as use: the dashboard adds it when nobody has touched the page for a minute.
- Requests that a browser marks as coming from another site or another port are refused.

## Signing in

| Method | Path | Session | Purpose |
|---|---|---|---|
| GET | `/api/account` | No | `exists`: whether there is an account. With a session also its `name` |
| POST | `/api/account/sign-up` | No | Creates the one account and signs in. Body: `code` from the server's log, `name`, `password` |
| POST | `/api/account/sign-in` | No | Body: `name`, `password` |
| GET | `/api/account/challenge` | No | `challenge`, good for one minute and one use |
| POST | `/api/account/key` | No | Signs in with the owner's key. Body: `challenge`, `key` (public) and `signature`, both in hex |
| POST | `/api/account/password` | Yes | Changes the password and ends every other session. Body: `password`, `next` |
| POST | `/api/account/sign-out` | Yes | Ends this session |

The key signs the `Host` header, a line break and the challenge, with ML-DSA-65 and the context `quantum-safe-treasury-v1/sign-in`. [`examples/session.ts`](../examples/session.ts) does both ways.

## Endpoints

All of them need a session. The one exception is a freeze through `/api/owner`: signed by the owner and not used before, it works without.

| Method | Path | Purpose | Needs |
|---|---|---|---|
| GET | `/api/state` | Balances, limits, usage, the agent's last thought, how its AI model did, its last 20 transfers and older ones that are still open | |
| GET | `/api/money` | USDC that went in or out, the last 1,000 | |
| GET | `/api/report` | The books of a period in figures and words. Query: `period` (`day`, `month` or `last`), `from` and `to` in milliseconds | A treasury |
| GET | `/api/rates` | What one US dollar is worth in other currencies | |
| POST | `/api/setup` | Creates the treasury. Body: `owner`, a public key in hex | That there is no treasury yet |
| POST | `/api/purse` | Creates the agent's purse, empty and without payees | That there is no purse yet |
| POST | `/api/pay` | The agent gets a web address, and pays for it over x402 when it costs money. Body: `url` | A payee the owner approved, and room in the purse's limits |
| POST | `/api/request` | Leaves a call for the signer app. Body: `call` | |
| POST | `/api/owner` | Sends a call that the owner signed. Body: `call` and `auth` | The owner's signature |
| POST | `/api/agent-key` | Prepares a new agent key and returns its hash. It works only after the owner signs `set_agent` | |
| POST | `/api/attack` | For tests: tries an attack against the live contract without sending it. Body: `kind` | |
| POST | `/api/demo/spend` | For demos: a wallet spends money. Body: `amount` in USDC, and `domain`, the chain's number (the first wallet without it) | The local network |

`call` is `InvokeContractArgs` and `auth` is `SorobanAuthorizationEntry`, both as XDR in base64. `/api/owner` accepts only the owner functions of the treasury and its purse, and USDC transfers out of the treasury, but not to the treasury itself or to the USDC contract. A new key for the agent has to be one that this server made, or the answer is 409. `/api/request` has the same rules.

`/api/pay` needs no signature, because it uses the agent's key. So every session can make the agent buy from approved payees, inside the purse's limits. `purse` in `/api/state` holds the purse's address, balance, limits, payees and last 20 payments.

## Errors

Every error is `{ "error": "..." }`.

| Status | Meaning |
|---|---|
| 400 | Something in the body is wrong, or the call is not one that the server passes on |
| 401 | No session, or it has ended |
| 403 | A wrong password, setup code or key, or a request from another site |
| 404 | No such route |
| 409 | No treasury or purse yet, or there already is one. Another payment is running. Also a withdrawal that was sent before: the text says how that ended |
| 413, 415 | The body is too large, or not JSON |
| 421 | The server was opened under a name that is not its own. This stops DNS rebinding |
| 422 | The contract or the network refused the call. The text is the reason, such as `OverDailyLimit`. From `/api/pay`, also why nothing was bought, in words for the person |
| 429 | Too many wrong passwords. The text says how long to wait |
| 500 | A fault in the server or a service it needs. The server's log has the details |
