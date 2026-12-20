# Blanket Run

Blanket Run is a donation-management website that connects donated items at collection points, the needs posted by shelters, and the volunteers who deliver them. It tracks each delivery through clear checkpoints and confirms receipt with a 6-digit code from the shelter.

- Live app: https://main.d2djn7fofpnemq.amplifyapp.com
- API: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com
- Region: `us-east-1`

## Problem statement

During winter and other emergencies, people donate blankets, jackets, food, medicines, soap, and other essentials. Shelters need these items at different times and in different quantities. Donations, shelter requests, and volunteer trips are often recorded separately, so it is hard to know:

- which donated items are still available at each collection point,
- which shelter needs are urgent or have stayed uncovered for a long time,
- which volunteer has reserved a delivery, and whether two volunteers claimed the same stock,
- where a delivery is now: reserved, picked up, in transit, arrived, or received,
- whether the shelter actually received the items,
- what should happen when a shelter lowers its need after items are already reserved or on the way.

Without one shared record, items can be promised twice, urgent needs can wait, and deliveries can be marked complete without proof from the shelter.

## Solution

Blanket Run gives coordinators, shelters, and volunteers one shared board backed by DynamoDB.

Coordinators log donated items of any kind at collection points. Shelters post needs for those items and can mark a need urgent. The matching algorithm suggests volunteer runs from available stock to shelter needs for the same item, using road distances and giving priority to red needs.

A volunteer claims a suggested run, which reserves the quantity so another volunteer cannot claim it. The delivery then moves through pickup, transit, and arrival. At the shelter, the volunteer enters the shelter’s 6-digit drop code. Only the correct code marks the items as received.

If a shelter lowers a need, Blanket Run releases items that have not been picked up and tells volunteers carrying items to return the unneeded quantity to the collection point. Reserved claims can be cancelled, and claims that miss the 2-hour pickup window expire so the stock becomes available again. Needs are shown as red, amber, or green so people can see which ones need attention first.

## Solution architecture

```mermaid
flowchart LR
    Users["Coordinators, shelters, volunteers"] --> Web["React + Vite web app<br/>AWS Amplify Hosting"]
    Web -->|"/api requests"| API["Amazon API Gateway<br/>HTTP API"]
    API --> Lambda["AWS Lambda<br/>blanket-run-api"]
    Schedule["Amazon EventBridge<br/>every minute"] -->|"expiry and aging check"| Lambda
    Lambda --> DDB["Amazon DynamoDB"]
    Lambda -->|"road distances"| OSRM["OpenStreetMap routing<br/>OSRM"]
    DDB --> Points["Collection points and stock"]
    DDB --> Needs["Shelter needs"]
    DDB --> Claims["Volunteer claims and checkpoints"]
    DDB --> Activity["Activity log"]
    DDB --> Distances["Road-distance cache"]
    CFN["AWS CloudFormation"] -. provisions .-> API
    CFN -. provisions .-> Lambda
    CFN -. provisions .-> DDB
    CFN -. provisions .-> Schedule
```

1. The browser loads the React application from AWS Amplify Hosting. Requests under `/api` are forwarded to the API Gateway endpoint.
2. API Gateway sends each request to the Lambda function `blanket-run-api`.
3. Lambda reads and writes collection points, shelter needs, claims, activity, and cached distances in DynamoDB. Claims, stock changes, and need updates use DynamoDB transactions with conditions, so competing updates cannot reserve the same stock twice.
4. Matching asks OSRM for OpenStreetMap road distances and caches them in DynamoDB. If OSRM does not respond within 2 seconds, matching uses straight-line Haversine distance and labels it as straight-line distance.
5. EventBridge invokes the Lambda every minute to expire reserved claims past their pickup deadline and to record needs that turned red after staying uncovered.
6. CloudFormation defines the tables, Lambda function, IAM role, API Gateway API, and EventBridge rule in `infra/template.yaml`.
7. Drop codes are derived with HMAC. DynamoDB stores a hash of each code, and the plain code is returned only to the shelter desk.

### Project layout

- `apps/web`: React board, volunteer view, My Run, coordinator desk, and shelter desk
- `apps/api`: Lambda API, DynamoDB access, delivery lifecycle, and local server
- `packages/core`: item quantities, matching, checkpoints, drop-code rules, reconciliation, and need colors
- `infra`: CloudFormation template for DynamoDB, Lambda, API Gateway, IAM, and EventBridge
- `amplify.yml`: Amplify build configuration for the web app

## Features

### Shared donation board

- Coordinators log donated items of any kind at collection points, including blankets, jackets, rice, soap bars, and medicines.
- Shelters post needs for any item, change the required quantity, and mark needs urgent.
- Collection points show available, reserved, and in-transit quantities separately for each item.
- The board lists outstanding needs, claimed runs, checkpoint labels, and an activity log of quantity changes.
- Different items stay separate, so stock of one item cannot fill a need for another item.

### Matching and suggested runs

- Suggested runs connect collection-point stock with shelter needs for the same item.
- A minimum-cost flow algorithm chooses the allocation with the lowest quantity-weighted distance while serving higher-priority needs first.
- Distances use OpenStreetMap roads through OSRM, with straight-line distance as a fallback.
- Each suggestion shows the pickup point, shelter, item, quantity, distance, and reason.
- Suggestions do not reserve stock.
- Needs that matching stock cannot cover are listed with the uncovered quantity.

### Claims and volunteer runs

- A volunteer can claim a suggested run. The claim reserves that quantity in one DynamoDB transaction and sets a pickup deadline 2 hours later.
- Repeating the same claim with its idempotency key returns the original claim.
- A competing claim for a run that is no longer available receives a conflict, and the volunteer is asked to refresh.
- My Run shows each volunteer’s claimed runs and the next action for each one.
- A volunteer can cancel a claim that is still reserved for pickup, which returns its quantity to available stock.

### Checkpoints and delivery proof

- Each run records its checkpoint: Reserved for pickup, Picked up, In transit, Arrived at shelter, and Received by shelter.
- Volunteers and coordinators confirm pickup. Volunteers start the trip and mark arrival.
- Pickup creates a 6-digit drop code. The shelter desk shows the code for each incoming delivery.
- The volunteer enters that code after arrival to confirm delivery. The shelter’s received quantity then increases.
- Checkpoints must happen in order, and repeated actions are rejected.
- After 5 wrong attempts, the drop code locks. The shelter can issue a new code.
- Drop codes stay out of the shared board, coordinator desk, and volunteer responses.

### Need changes, returns, and expiry

- A shelter can lower a required quantity down to the quantity already received, including 0.
- Active claims are adjusted oldest claim first.
- Unneeded quantity on a claim that has not been picked up returns to available stock. If the whole claim is unneeded, it is marked “Cancelled because the shelter need changed”.
- For items already picked up, the volunteer sees how much to deliver and how much to return, for example “Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar”.
- If nothing remains to deliver, the run is marked “Return to collection point”.
- The coordinator confirms the return, and the returned quantity becomes available at the collection point again.
- A reserved claim that passes its pickup deadline is marked “Pickup window expired”, and its stock is released.

### Need priority

- **Red:** an urgent need with quantity still outstanding, or a need left uncovered longer than its cover window. The cover window is 3 hours for urgent needs and 6 hours for other needs.
- **Amber:** a need with quantity still outstanding that is within its cover window.
- **Green:** a need that is covered.
- Red needs are listed first and matched first.
- The activity log records when a need turns red after being uncovered, for example “Shelter B jacket need turned red after being uncovered for 7 hours.”

## AWS services used

| Service | Use in Blanket Run |
|---|---|
| AWS Amplify Hosting | Hosts the React and Vite web application and forwards `/api` requests to API Gateway. |
| Amazon API Gateway | Provides the HTTP API that receives requests from the web app. |
| AWS Lambda | Runs the Node.js API: board data, matching, claims, checkpoints, drop codes, need changes, returns, expiry, and aging. |
| Amazon DynamoDB | Stores collection-point stock, shelter needs, claims, activity, and cached road distances. Transactions and conditional writes keep claims and quantity updates consistent. |
| Amazon EventBridge | Invokes the Lambda every minute to expire overdue claims and record needs that turned red. |
| AWS CloudFormation | Defines and deploys the tables, Lambda function, API, permissions, and schedule as the stack `blanket-run-phase1`. |
| AWS IAM | Gives the Lambda permission to access only the Blanket Run tables and allows API Gateway and EventBridge to invoke it. |
| Amazon CloudWatch Logs | Records Lambda execution through the Lambda basic execution role. |

OpenStreetMap and the public OSRM routing service provide road distances. They are external services and are not AWS services.

## AI features

The current release allocates donations with a deterministic matching algorithm. It uses minimum-cost flow to assign available stock of each item to shelter needs of the same item. Red needs are allocated before amber needs, and within a priority level the allocation minimizes the total quantity-weighted distance. The same stock and needs always produce the same suggestions, and each suggestion includes a written reason. Unit tests check priority, distance, split supply, and item matching.

This allocation does not call a generative AI model, so its results can be checked against the stock, needs, and distances used to produce them.

Planned AI feature: Grok API copy for shareable alerts about urgent and long-uncovered needs, with a template message used when the Grok response is unavailable. Alert text will describe needs and will not reserve stock. This feature is planned for the next phase and is not part of the current release.

## Run locally against DynamoDB

```powershell
npm install
npm run deploy:infra
npm run seed
npm run dev:api
npm run dev:web
```

Open http://localhost:5173.

The local API uses the DynamoDB tables in `us-east-1`.

## Tests

```powershell
npm test
```

## Deployed resources

- Web app on Amplify: https://main.d2djn7fofpnemq.amplifyapp.com
- API: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com
- Suggestions: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/suggestions
- Claims: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/claims
- Health: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/health
- Tables: `blanket-run-points`, `blanket-run-needs`, `blanket-run-activity`, `blanket-run-distances`, `blanket-run-claims`
- EventBridge rule: `blanket-run-expiry-and-aging`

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
