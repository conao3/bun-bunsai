import { describe, expect, test } from "bun:test";
import { startApp } from "./harness.ts";
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";
import { CreateRouteServerCommand, EC2Client } from "@aws-sdk/client-ec2";
import {
  CreateBucketCommand,
  GetObjectTaggingCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;

describe("codec hardening: empty required string and long precision", () => {
  test("SendMessage with empty MessageBody succeeds (no 400)", async () => {
    const sqs = new SQSClient({
      endpoint,
      region,
      credentials,
      requestHandler,
    });
    const q = await sqs.send(
      new CreateQueueCommand({ QueueName: "codec-hardening-empty-body" }),
    );
    const queueUrl = q.QueueUrl ?? "";
    expect(queueUrl).toBeTruthy();

    const sent = await sqs.send(
      new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: "" }),
    );
    expect(sent.$metadata.httpStatusCode).toBe(200);
    expect(sent.MessageId).toBeDefined();

    const recv = await sqs.send(
      new ReceiveMessageCommand({ QueueUrl: queueUrl }),
    );
    expect(recv.Messages?.length).toBe(1);
    expect(recv.Messages?.[0]?.Body).toBe("");

    await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
  });

  test("SendMessage with non-empty MessageBody still succeeds", async () => {
    const sqs = new SQSClient({
      endpoint,
      region,
      credentials,
      requestHandler,
    });
    const q = await sqs.send(
      new CreateQueueCommand({ QueueName: "codec-hardening-nonempty-body" }),
    );
    const queueUrl = q.QueueUrl ?? "";

    const sent = await sqs.send(
      new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: "hello" }),
    );
    expect(sent.$metadata.httpStatusCode).toBe(200);
    expect(sent.MessageId).toBeDefined();

    await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
  });

  test("CreateRouteServer with safe-range AmazonSideAsn (long) roundtrips", async () => {
    const ec2 = new EC2Client({
      endpoint,
      region,
      credentials,
      requestHandler,
    });
    const res = await ec2.send(
      new CreateRouteServerCommand({ AmazonSideAsn: 64512 }),
    );
    expect(res.$metadata.httpStatusCode).toBe(200);
    expect(res.RouteServer?.AmazonSideAsn).toBe(64512);
    expect(res.RouteServer?.RouteServerId).toBeDefined();
  });
});

test("REST XML keeps CDATA literal and decodes numeric references once", async () => {
  const { endpoint, requestHandler, uiFetch } = startApp();
  const s3 = new S3Client({
    endpoint,
    region,
    credentials,
    requestHandler,
    forcePathStyle: true,
  });
  const Bucket = "bunsai-xml-text";
  const Key = "fixture";
  await s3.send(new CreateBucketCommand({ Bucket }));
  await s3.send(new PutObjectCommand({ Bucket, Key, Body: "fixture" }));

  const tagged = await uiFetch("/bunsai-xml-text/fixture?tagging", {
    method: "PUT",
    headers: {
      "content-type": "application/xml",
      authorization:
        "AWS4-HMAC-SHA256 Credential=test/20260101/us-east-1/s3/aws4_request",
    },
    body: "<Tagging><TagSet><Tag><Key>sample</Key><Value><![CDATA[<literal> &amp; <!-- text -->]]> &#x1F600; &#65; &amp;#65;</Value></Tag></TagSet></Tagging>",
  });
  expect(tagged.status).toBe(200);

  const result = await s3.send(new GetObjectTaggingCommand({ Bucket, Key }));
  expect(result.TagSet).toEqual([
    { Key: "sample", Value: "<literal> &amp; <!-- text --> 😀 A &#65;" },
  ]);
});
