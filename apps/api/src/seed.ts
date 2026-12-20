import { DeleteCommand, DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { seed, tableNames } from "./store";

const reset = process.argv.includes("--reset") || process.env.SEED_RESET === "1";

async function clearTable(tableName: string, keyName: string) {
  const doc = DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: process.env.AWS_REGION || "us-east-1" }),
  );
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await doc.send(new ScanCommand({ TableName: tableName, ExclusiveStartKey: startKey }));
    for (const item of result.Items || []) {
      await doc.send(
        new DeleteCommand({
          TableName: tableName,
          Key: { [keyName]: item[keyName] },
        }),
      );
    }
    startKey = result.LastEvaluatedKey;
  } while (startKey);
}

async function main() {
  const names = tableNames();
  if (reset) {
    await clearTable(names.points, "pointId");
    await clearTable(names.needs, "needId");
    await clearTable(names.activity, "activityId");
    await clearTable(names.claims, "claimId");
    await clearTable(names.alerts, "alertId");
    await clearTable(names.appeals, "appealId");
  }
  const result = await seed(false);
  console.log(JSON.stringify({ ...result, tables: names, reset }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
