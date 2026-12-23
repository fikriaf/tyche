# Backend API

- **Base URL:** where the server runs, `http://127.0.0.1:4000` by default.
- **Authentication:** none. Whoever reaches the server can read everything it shows, so keep it on `127.0.0.1`. Changing a treasury needs a signature from its owner's key, which the server checks and then the contract.

The full reference, with every field, examples and a button to try each read, is in the app at `/docs`. Its source is [`reference.tsx`](../frontend/src/docs/reference.tsx). This page is the overview. For tools, such as client generators, [`openapi.yaml`](openapi.yaml) describes the same API in OpenAPI 3.1.

## Conventions

- Amounts are strings of digits in units of 0.0000001 USDC: `"10000000"` is 1 USDC.
- Times are milliseconds since 1970, in UTC.
- A `POST` needs `content-type: application/json` and a body of at most 64,000 characters.

## Endpoints

| Method | Path | Purpose | Needs |
|---|---|---|---|
| GET | `/api/state` | Balances, limits, usage, the agent's last thought, its last 20 transfers and older ones that are still open | |
| GET | `/api/money` | USDC that went in or out, the last 1,000 | |
| GET | `/api/rates` | What one US dollar is worth in other currencies | |
| POST | `/api/setup` | Creates the treasury. Body: `owner`, a public key in hex | That there is no treasury yet |
| POST | `/api/request` | Leaves a call for the signer app. Body: `call` | |
| POST | `/api/owner` | Sends a call that the owner signed. Body: `call` and `auth` | The owner's signature |
| POST | `/api/agent-key` | Prepares a new agent key and returns its hash. It works only after the owner signs `set_agent` | |
| POST | `/api/attack` | For tests: tries an attack against the live contract without sending it. Body: `kind` | |
| POST | `/api/demo/spend` | For demos: the Base wallet spends money. Body: `amount` in USDC | The local network |

`call` is `InvokeContractArgs` and `auth` is `SorobanAuthorizationEntry`, both as XDR in base64. `/api/owner` accepts only the contract's owner functions and USDC transfers out of the treasury.

## Errors

Every error is `{ "error": "..." }`.

| Status | Meaning |
|---|---|
| 400 | Something in the body is wrong, or the call is not one that the server passes on |
| 404 | No such route |
| 409 | No treasury yet, or there already is one. Also a withdrawal that was sent before: the text says how that ended |
| 413, 415 | The body is too large, or not JSON |
| 421 | The server was opened under a name that is not its own. This stops DNS rebinding |
| 422 | The contract or the network refused the call. The text is the reason, such as `OverDailyLimit` |
| 500 | A fault in the server or a service it needs. The server's log has the details |
