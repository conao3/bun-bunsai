import { describe, expect, test } from "bun:test";
import { startApp } from "./harness.ts";
import {
  AthenaClient,
  CreateWorkGroupCommand,
  DeleteWorkGroupCommand,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  GetWorkGroupCommand,
  ListQueryExecutionsCommand,
  ListWorkGroupsCommand,
  StartQueryExecutionCommand,
  StopQueryExecutionCommand,
} from "@aws-sdk/client-athena";

const { endpoint, requestHandler, gwFetch } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;

describe("athena e2e", () => {
  const athena = () =>
    new AthenaClient({ endpoint, region, credentials, requestHandler });

  test("start, get, list and stop a query execution", async () => {
    const client = athena();
    const started = await client.send(
      new StartQueryExecutionCommand({
        QueryString: "SELECT 1",
        WorkGroup: "primary",
      }),
    );
    const id = started.QueryExecutionId;
    expect(id).toBeDefined();

    const firstGet = await client.send(
      new GetQueryExecutionCommand({ QueryExecutionId: id }),
    );
    expect(firstGet.QueryExecution?.Status?.State).toBe("RUNNING");

    const got = await client.send(
      new GetQueryExecutionCommand({ QueryExecutionId: id }),
    );
    expect(got.QueryExecution?.QueryExecutionId).toBe(id ?? "");
    expect(got.QueryExecution?.Query).toBe("SELECT 1");
    expect(got.QueryExecution?.Status?.State).toBe("SUCCEEDED");
    expect(got.QueryExecution?.Statistics).toBeDefined();

    const listed = await client.send(
      new ListQueryExecutionsCommand({ WorkGroup: "primary" }),
    );
    expect(listed.QueryExecutionIds ?? []).toContain(id ?? "");

    const results = await client.send(
      new GetQueryResultsCommand({ QueryExecutionId: id }),
    );
    expect(results.ResultSet).toBeDefined();
    expect(
      results.ResultSet?.ResultSetMetadata?.ColumnInfo?.length ?? 0,
    ).toBeGreaterThan(0);
    expect(results.ResultSet?.Rows).toBeDefined();

    const stopped = await client.send(
      new StopQueryExecutionCommand({ QueryExecutionId: id }),
    );
    expect(stopped).toBeDefined();

    const afterStop = await client.send(
      new GetQueryExecutionCommand({ QueryExecutionId: id }),
    );
    expect(afterStop.QueryExecution?.Status?.State).toBe("CANCELLED");
  });

  test("create and list work groups", async () => {
    const client = athena();
    const name = `bunsai-e2e-${Date.now()}`;
    await client.send(
      new CreateWorkGroupCommand({ Name: name, Description: "bunsai-e2e-wg" }),
    );

    const listed = await client.send(new ListWorkGroupsCommand({}));
    const names = (listed.WorkGroups ?? []).map((w) => w.Name);
    expect(names).toContain(name);
  });

  test("primary workgroup exists, is gettable, and cannot be deleted", async () => {
    const client = athena();

    const listed = await client.send(new ListWorkGroupsCommand({}));
    const names = (listed.WorkGroups ?? []).map((w) => w.Name);
    expect(names).toContain("primary");

    const got = await client.send(
      new GetWorkGroupCommand({ WorkGroup: "primary" }),
    );
    expect(got.WorkGroup?.Name).toBe("primary");
    expect(got.WorkGroup?.State).toBe("ENABLED");
    expect(got.WorkGroup?.Configuration?.EnforceWorkGroupConfiguration).toBe(
      false,
    );

    await expect(
      client.send(new DeleteWorkGroupCommand({ WorkGroup: "primary" })),
    ).rejects.toThrow();
  });

  test("accepts legacy awsJson 1.1 requests with X-Amz-Target", async () => {
    const res = await gwFetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": "AmazonAthena.GetWorkGroup",
      },
      body: JSON.stringify({ WorkGroup: "primary" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-amz-json-1.1");
    const body = (await res.json()) as {
      WorkGroup?: { Name?: string; State?: string };
    };
    expect(body.WorkGroup?.Name).toBe("primary");
    expect(body.WorkGroup?.State).toBe("ENABLED");
  });
});
