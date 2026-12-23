# Smart contract

Source: `smart-contract/`

## Purpose

TODO

## Functions

| Function | Arguments | Returns | Who must authorize |
|---|---|---|---|
| TODO | TODO | TODO | TODO |

## Storage

| Key | Type | Durability (instance / persistent / temporary) | TTL plan |
|---|---|---|---|
| TODO | TODO | TODO | TODO |

## Events and errors

| Name | Kind | When |
|---|---|---|
| TODO | TODO | TODO |

## Security checklist

- [ ] Every state change or transfer calls `require_auth` on the right address
- [ ] The contract cannot be initialized twice
- [ ] Amounts are validated: zero, negative, overflow
- [ ] Oracle prices are checked for age and deviation, if used
- [ ] Upgrade and admin powers are documented, or absent
- [ ] Tests cover unauthorized callers and failure paths
