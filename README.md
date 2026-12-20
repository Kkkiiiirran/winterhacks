# Donazon

Kindness, delivered.

Donazon is a donation-management website that connects donated items at collection points, the needs posted by shelters, and the volunteers who deliver them. It tracks each delivery through clear checkpoints and confirms receipt with a 6-digit code from the shelter. Donazon was previously called Blanket Run, and the AWS resources still use that name.

Coordinators, shelters, and volunteers sign in with their own accounts. Each account belongs to one role, and the API allows each action only for the role that performs it. The shared board and the public need and appeal pages are open to everyone without an account.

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
- what should happen when a shelter lowers its need after items are already reserved or on the way,
- how to tell people outside the coordination team about an urgent need,
- how people who cannot donate items can help when donated stock cannot cover a need.

Without one shared record, items can be promised twice, urgent needs can wait, and deliveries can be marked complete without proof from the shelter.

## Solution

Blanket Run gives coordinators, shelters, and volunteers one shared board backed by DynamoDB.

Coordinators log donated items of any kind at collection points. Shelters post needs for those items and can mark a need urgent. The matching algorithm suggests volunteer runs from available stock to shelter needs for the same item, using road distances and giving priority to red needs.

A volunteer claims a suggested run, which reserves the quantity so another volunteer cannot claim it. The delivery then moves through pickup, transit, and arrival. At the shelter, the volunteer enters the shelter’s 6-digit drop code. Only the correct code marks the items as received.

If a shelter lowers a need, Blanket Run releases items that have not been picked up and tells volunteers carrying items to return the unneeded quantity to the collection point. Reserved claims can be cancelled, and claims that miss the 2-hour pickup window expire so the stock becomes available again. Needs are shown as red, amber, or green so people can see which ones need attention first.

A Leaflet map with OpenStreetMap tiles shows collection points, shelters, suggested runs, and claimed runs. Each need has a public page that can be shared through WhatsApp, Telegram, SMS, email, or any other app. When donated stock cannot cover a need, the shelter can open a rupee appeal that shows the gap and its cost. Groq can write the alert text and volunteer run briefs, and a template supplies the text when Groq is unavailable.

## Roles

Each role has its own purpose. Coordinator, shelter, and volunteer accounts sign in separately. A signed-in account opens only its own desk, and the API checks the account’s role before it accepts a protected change.

### Shared board visitor

The shared board is for donors, community members, and anyone who wants to see how donations are moving. It does not require an account.

A shared board visitor can:

- view donated stock at each collection point, including available, reserved, and in-transit quantities,
- view shelter needs and whether each need is red, amber, or green,
- view suggested runs, claimed runs, delivery checkpoints, and the activity log,
- explore collection points, shelters, and runs on the map,
- open public need pages and rupee appeal pages,
- share an alert or copy its link.

A shared board visitor cannot change stock, needs, prices, claims, or checkpoints, and cannot see shelter drop codes.

### Shelter

The home page, top bar, and signup offer Shelter and Volunteer. A shelter account can do the work previously assigned to the coordinator, as well as the shelter’s own work. The shelter desk includes both sets of tasks.

A signed-in shelter can:

- add donated items of any kind to a collection point,
- confirm that a volunteer picked up a reserved claim,
- cancel a claim that is still reserved for pickup,
- confirm that unneeded items were returned to a collection point,
- edit the unit prices used to calculate rupee appeals,
- view claimed runs, their checkpoints, and the shared board,
- post a need for Shelter A or Shelter B for any item,
- change the required quantity of a need,
- mark a need urgent or clear the urgent flag,
- see the 6-digit delivery drop code for each incoming delivery and give it to the volunteer when the delivery arrives,
- issue a new drop code, for example after a code is locked,
- open a rupee appeal for a need that donated stock cannot cover,
- view incoming claims and shelter activity.

A shelter cannot claim a run or enter a delivery code.

Demo account: `shelter@donazon.demo`, password `DonazonDemo2026!`

Accounts created earlier as coordinator accounts can sign in on the Shelter page and use the same shelter desk.

### Volunteer

Volunteers carry donated items from collection points to the shelters that need them.

A signed-in volunteer can:

- view suggested runs,
- claim a suggested run, which reserves the items under the volunteer’s account name,
- confirm pickup of their own claim,
- cancel their own claim while it is still reserved for pickup,
- start the trip and mark arrival at the shelter for their own run,
- enter the shelter’s 6-digit delivery drop code to confirm delivery of their own run,
- see instructions to return unneeded items, and view the shared board.

A volunteer cannot change another volunteer’s run, add stock, change shelter needs, edit prices, confirm returns, or see shelter drop codes before the shelter shares them.

Demo account: `volunteer@donazon.demo`, password `DonazonDemo2026!`

## Accounts, sign-in, and email verification codes

Accounts are managed by Amazon Cognito. Email is the sign-in name.

- **Sign up:** On the welcome page, choose Coordinator, Shelter, or Volunteer. Select **Sign up**, enter a name, email, and password, and choose the role for the account. The role is saved on the account when it is created and cannot be changed afterward. One email belongs to one account and one role, so a person who wants a second role uses a different email.
- **Email verification code:** After signup, Cognito emails a 6-digit account verification code to the address entered. Enter the code on the verification screen. **Resend code** sends a new code. The account can sign in only after it is verified.
- **Sign in:** Enter the email and password on the sign-in page for the account’s role. If the account belongs to a different role, the page says which role the account has and does not open the desk.
- **Forgot password:** Cognito emails a password reset code. Enter that code with a new password.
- **Sign out:** Sign out from the top bar, the sidebar, or the welcome page.
- **Demo accounts:** The sign-in page for each role shows its demo account. **Use demo account** fills in the email and password. Demo accounts are already verified.

The account verification code is different from the shelter’s delivery drop code. The verification code confirms an email address during signup. The delivery drop code confirms that a shelter received donated items.

Cognito’s built-in email service sends the verification and password reset codes. Phone codes are not used because SMS sending is not available for this AWS account.

The API verifies the signed-in account with Cognito on every protected request. A request without a valid sign-in receives HTTP 401, and a request from an account with the wrong role receives HTTP 403. The role comes from the account, so a role sent in the request body cannot grant another role’s permissions.

## Solution architecture

```mermaid
flowchart LR
    Users["Coordinators, shelters, volunteers, public helpers"] --> Web["React + Vite web app<br/>AWS Amplify Hosting"]
    Web --> Map["Leaflet map<br/>OpenStreetMap tiles"]
    Users -->|"signup, verification code, sign-in"| Cognito["Amazon Cognito<br/>user pool"]
    Cognito -->|"verification and reset codes"| Mail["User email"]
    Web -->|"/api requests with signed-in token"| API["Amazon API Gateway<br/>HTTP API"]
    Lambda -->|"check signed-in account and role"| Cognito
    API --> Lambda["AWS Lambda<br/>blanket-run-api"]
    Schedule["Amazon EventBridge<br/>every minute"] -->|"expiry and aging check"| Lambda
    Lambda --> DDB["Amazon DynamoDB"]
    Lambda -->|"road distances"| OSRM["OpenStreetMap routing<br/>OSRM"]
    Lambda -->|"alert and brief text"| Groq["Groq API<br/>template fallback"]
    DDB --> Points["Collection points and stock"]
    DDB --> Needs["Shelter needs"]
    DDB --> Claims["Volunteer claims and checkpoints"]
    DDB --> Activity["Activity log"]
    DDB --> Distances["Road-distance cache"]
    DDB --> Alerts["Shareable alerts and run briefs"]
    DDB --> Appeals["Rupee appeals and unit prices"]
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
8. Lambda stores shareable alerts in `blanket-run-alerts` and rupee appeals and unit prices in `blanket-run-appeals`. Public pages at `/needs/{needId}` and `/appeals/{needId}` read current quantities from DynamoDB.
9. Amazon Cognito stores coordinator, shelter, and volunteer accounts in the user pool `donazon-users` and emails account verification and password reset codes. Lambda checks each protected request’s access token with Cognito and allows the action only when the account has the required role.
10. Lambda calls the Groq API for alert text and run briefs when `GROQ_API_KEY` is set. If the key is missing, the request fails, takes longer than 2.5 seconds, or the text contains a number that is not in the supplied facts, Lambda uses template text.

### Project layout

- `apps/web`: React welcome page, role signup and sign-in pages, board, map, volunteer view, My Run, coordinator desk, shelter desk, and public need and appeal pages
- `apps/api`: Lambda API, Cognito account and role checks, DynamoDB access, delivery lifecycle, alerts, appeals, Groq copy, and local server
- `packages/core`: item quantities, matching, checkpoints, drop-code rules, reconciliation, need colors, rupee appeals, and copy templates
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

### Map

- The shared board and volunteer view show a Leaflet map with OpenStreetMap tiles and the attribution “© OpenStreetMap contributors”.
- Collection points and shelters appear at their stored coordinates. Each shelter marker uses the color of its most urgent need.
- Dashed lines show suggested runs with item, quantity, and distance. Solid lines show active claimed runs with the volunteer, quantity, and checkpoint.
- Marker popups list each collection point’s available, reserved, and in-transit items, or the shelter’s needs.
- If map tiles fail to load, the lists with distances remain available.

### Shareable alerts

- An alert is created when a shelter posts a need and when a need turns red because it is urgent or has stayed uncovered past its cover window.
- Each alert includes the shelter, area, item, outstanding quantity, color, time uncovered, nearest collection point with matching stock, and the quantity donated stock cannot cover.
- The public page `/needs/{needId}` shows the current quantities and lists other needs with red needs first.
- **Share alert** uses the browser’s share menu. **Copy link** copies the public link. If the browser cannot copy, the link is shown selected so it can be copied by hand.
- Public pages and alert responses do not include drop codes.

### Rupee appeals

- The gap for a need is the quantity still uncovered after priority-aware matching.
- The appeal amount is the gap quantity multiplied by the item’s unit price.
- Default unit prices are blanket ₹400, jacket ₹700, rice ₹60 per kg, soap bars ₹30, and medicines ₹50. Other items default to ₹100.
- The coordinator can edit unit prices on the coordinator desk.
- When a need has a gap, the shelter desk shows **Raise funds for this gap**, which opens the public appeal at `/appeals/{needId}`.
- The appeal page shows the gap quantity, unit price, and total in rupees. When the gap reaches 0, it says the gap is covered.
- Appeals do not take payments and do not change stock or checkpoints.

## AWS services used

| Service | Use in Blanket Run |
|---|---|
| AWS Amplify Hosting | Hosts the React and Vite web application, forwards `/api` requests to API Gateway, and serves the public need and appeal pages. |
| Amazon API Gateway | Provides the HTTP API that receives requests from the web app. |
| AWS Lambda | Runs the Node.js API: board data, matching, claims, checkpoints, drop codes, need changes, returns, expiry, aging, alerts, appeals, and Groq copy. |
| Amazon DynamoDB | Stores collection-point stock, shelter needs, claims, activity, cached road distances, shareable alerts, run briefs, rupee appeals, and unit prices. Transactions and conditional writes keep claims and quantity updates consistent. |
| Amazon EventBridge | Invokes the Lambda every minute to expire overdue claims, record needs that turned red, and create alerts for red needs. |
| AWS CloudFormation | Defines and deploys the tables, Lambda function, API, permissions, and schedule as the stack `blanket-run-phase1`. |
| AWS IAM | Gives the Lambda permission to access only the Blanket Run tables and allows API Gateway and EventBridge to invoke it. |
| Amazon CloudWatch Logs | Records Lambda execution through the Lambda basic execution role. |
| Amazon Cognito | Stores coordinator, shelter, and volunteer accounts, handles signup and sign-in, and emails 6-digit account verification and password reset codes. |

OpenStreetMap and the public OSRM routing service provide road distances and map tiles. Leaflet draws the map. The Groq API writes alert and brief text. These are external services and are not AWS services.

## AI features

The current release allocates donations with a deterministic matching algorithm. It uses minimum-cost flow to assign available stock of each item to shelter needs of the same item. Red needs are allocated before amber needs, and within a priority level the allocation minimizes the total quantity-weighted distance. The same stock and needs always produce the same suggestions, and each suggestion includes a written reason. Unit tests check priority, distance, split supply, and item matching.

This allocation does not call a generative AI model, so its results can be checked against the stock, needs, and distances used to produce them.

Groq writes language around facts that the application has already calculated:

1. **Alert writer:** writes the share text for a new or red need, using the shelter, item, outstanding quantity, color, time uncovered, nearest collection point, and gap.
2. **Run brief:** explains a suggested run, and after a need change describes how much to deliver and how much to return to the collection point.

Lambda sends Groq only those computed facts. Generated text is used only when every number in it appears in the facts and the text is within the length limit. Otherwise, or when Groq is unavailable or slower than 2.5 seconds, the template text is used. Each alert and brief shows whether its text came from Groq or the template, and the raw quantity, distance, and checkpoint are shown beside a run brief.

Groq does not match donations, reserve stock, or change counts. The Groq API is called only when the Lambda environment variable `GROQ_API_KEY` is set. The deployed function has `GROQ_API_KEY` and `GROQ_MODEL` configured. When Groq reaches its request limit or is unavailable, alerts and briefs use template text and report the source as `template`.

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
- Alerts: https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com/alerts
- Example public need: https://main.d2djn7fofpnemq.amplifyapp.com/needs/need-shelter-a-blanket
- Tables: `blanket-run-points`, `blanket-run-needs`, `blanket-run-activity`, `blanket-run-distances`, `blanket-run-claims`, `blanket-run-alerts`, `blanket-run-appeals`
- EventBridge rule: `blanket-run-expiry-and-aging`
- Cognito user pool: `donazon-users` (`us-east-1_xwzni9nUp`)

Protected API requests need the access token of a signed-in account in the `Authorization: Bearer` header. The demo accounts listed under Roles can be used for these requests.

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
