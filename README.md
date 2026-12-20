# Blanket Run

Phase 5 manages donations of any item and follows each volunteer delivery from pickup to receipt confirmed by the shelter’s 6-digit drop code. A shelter can lower a need while items are reserved or on the way, and the unneeded items return to the collection point. Reserved claims can be cancelled, claims that miss the pickup window expire, and needs left uncovered past their cover window turn red.

- Coordinators log donated items of any kind at collection points.
- Shelters post needs for any item and mark them urgent.
- Collection points show available, reserved, and in-transit quantities for each item. Different items stay separate.
- Volunteers and coordinators confirm pickup. Volunteers start the trip, mark arrival, and enter the shelter’s drop code to confirm delivery.
- The shelter desk shows the drop code for each incoming delivery and can issue a new code if it is locked after 5 wrong attempts.
- The board shows available stock, outstanding needs, and that logged material is at the collection point.
- Suggested runs match collection-point stock to shelter needs of the same item type. Urgent needs are served first. Distances use OpenStreetMap roads through OSRM, with straight-line distance as a fallback.
- Suggestions do not reserve stock.
- A volunteer can claim a suggested run. The claim reserves that quantity in one DynamoDB transaction and sets a pickup deadline 2 hours later.
- My Run shows the volunteer's claimed runs. A competing claim for a run that is no longer available receives a conflict.

Rules: [RULES.md](RULES.md). Progress: [PROGRESS.md](PROGRESS.md).

## Layout

- `apps/web`: React board, coordinator desk, shelter desk
- `apps/api`: Lambda API and local server
- `packages/core`: stock and need math
- `infra`: DynamoDB tables, Lambda, API Gateway

## Run locally against DynamoDB

```powershell
npm install
npm run deploy:infra
npm run seed
npm run dev:api
npm run dev:web
```

Open http://localhost:5173.

The local API uses the DynamoDB tables `blanket-run-points`, `blanket-run-needs`, and `blanket-run-activity` in `us-east-1`.

## Tests

```powershell
npm test
```

## Deployed app

- Web app on Amplify: https://main.d2djn7fofpnemq.amplifyapp.com
- API: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com
- Suggestions: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/suggestions
- Region: `us-east-1`
- Claims: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/claims
- Tables: `blanket-run-points`, `blanket-run-needs`, `blanket-run-activity`, `blanket-run-distances`, `blanket-run-claims`

Reset the board to the seed data with:

```powershell
$env:SEED_RESET = "1"
npm run seed
Remove-Item Env:SEED_RESET
```

Rebuild and upload the Lambda bundle after API changes:

```powershell
npm run build -w @blanket-run/api
# zip apps/api/dist/handler.js as handler.js at the archive root
aws lambda update-function-code --function-name blanket-run-api --zip-file fileb://lambda.zip --region us-east-1
```
