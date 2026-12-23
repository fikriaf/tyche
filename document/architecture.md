# Architecture

## Components

| Part | Folder | Responsibility | Stack |
|---|---|---|---|
| Frontend | `frontend/` | TODO | TODO |
| Backend | `backend/` | TODO | TODO |
| Smart contract | `smart-contract/` | TODO | Rust, soroban-sdk |

## Main flow

TODO: adjust to the real flow.

```mermaid
sequenceDiagram
    actor User
    participant Frontend
    participant Backend
    participant Contract as Smart contract (Stellar)
    User->>Frontend: TODO action
    Frontend->>Backend: TODO request
    Backend->>Contract: TODO call
    Contract-->>Frontend: TODO result
```

## Trust boundaries

- Who holds the signing keys: TODO
- What the backend can do without the user's approval: TODO
- External services and what happens when they fail: TODO

## Decisions

| Date | Decision | Why | Alternatives rejected |
|---|---|---|---|
| TODO | TODO | TODO | TODO |
