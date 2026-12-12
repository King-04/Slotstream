# Submissions API, the contract the frontend codes against

This is the minimal off-chain service from the PRD. The client is in `src/services/api/submissionsApi.ts`. Base URL: `VITE_SUBMISSIONS_API_URL`. All bodies are JSON. **Nothing here can move funds:** the frontend recomputes every payout from `views × rate` (capped), and the attestor's wallet signs the allocation transaction.

`campaignId` is the campaign's state token unit (hex, 56–120 chars). Amounts are decimal **strings** in base units.

| Method & path | Auth | Body | Response |
|---|---|---|---|
| `GET /campaigns/:id` | — | — | `{ campaignId, title, description, rateUnit: "per_1000_views" \| "per_post" }` or 404 |
| `PUT /campaigns/:id` | owner | `{ title, description, rateUnit, auth }` | 204 |
| `GET /campaigns/:id/submissions` | — | — | `{ items: Submission[] }` |
| `POST /campaigns/:id/submissions` | — | `{ link, payoutAddress }` | `Submission` (201) |
| `POST /campaigns/:id/submissions/views` | attestor | `{ entries: [{ id, views }], auth }` | 204 |
| `POST /campaigns/:id/submissions/reject` | attestor | `{ ids: string[], auth }` | 204 |
| `POST /campaigns/:id/submissions/paid` | attestor | `{ txHash, paid: [{ id, amount }], auth }` | 204 |

```ts
Submission = {
  id: string /* [A-Za-z0-9_-]{1,64} */, campaignId: string, link: string, payoutAddress: string,
  submittedAt: number /* ms */, views: number | null,
  status: "pending" | "verified" | "approved" | "rejected",
  allocation?: { amount: string, txHash: string }
}
```

Errors use `{ "error": "message" }` with a 4xx or 5xx status. The frontend shows at most 200 characters of it.

## Owner authentication (CIP-8)

Write calls carry `auth: { address, payload, signature, key }`. Here `payload` is the exact UTF-8 string the wallet signed:

```json
{"domain":"slotstream","network":"preprod","action":"setViews","campaignId":"…","body":{…},"nonce":"<32 hex>","issuedAt":1765500000000}
```

The server **must**:
1. Verify the signature with `checkSignature(payload, { signature, key }, address)` from `@meshsdk/core`.
2. Check that `domain`, `network`, `action` and `campaignId` match the route, and that `body` deep-equals the request body.
3. Reject an `issuedAt` older than 5 minutes, and reject any reused `nonce` (store nonces until they expire).
4. Check that the signer's payment key hash equals the campaign's attestor key. Read it from the on-chain datum, never from the request. For `PUT /campaigns/:id`, compare against the owner instead.

## Server-side checks the frontend relies on

- **Validate `link`:** `https:` only, at most 2048 characters, no userinfo, no IP-literal hosts. Store the normalised URL and reject duplicates per campaign (409).
- **Validate `payoutAddress`:** a bech32 address for the configured network with a key-hash payment credential.
- **Rate-limit `POST /submissions`** per IP and per payout address. The local demo store allows at most 10 pending per address; return 429 beyond your limit.
- **Return `views` only as set by the attestor.** Never accept views from the submitter.
- **CORS:** allow only the frontend's origin, with no credentials. The client sends `credentials: "omit"`.
- **Payload limits:** keep list responses under 2 MB; the client drops larger ones and caps lists at 500 items.

The client also re-validates every submission it receives, so a compromised API can't inject a `javascript:` link or a wrong-network address.
