import { describe, expect, test } from "bun:test";
import {
  CreateBucketCommand,
  ListObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { startApp } from "./harness.ts";

const fixture = async (keys: string[]) => {
  const { endpoint, requestHandler } = startApp();
  const s3 = new S3Client({
    endpoint,
    requestHandler,
    region: "us-east-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    forcePathStyle: true,
  });
  const Bucket = "bunsai-listing";
  await s3.send(new CreateBucketCommand({ Bucket }));
  for (const Key of keys) {
    await s3.send(new PutObjectCommand({ Bucket, Key, Body: "fixture" }));
  }
  return { s3, Bucket };
};

describe("S3 object listing", () => {
  test("a V2 prefix page resumes at the next key and honors byte order", async () => {
    const privateUse = "\uE000";
    const supplementary = "\u{10000}";
    const { s3, Bucket } = await fixture([
      supplementary,
      "dir/z",
      "dir0",
      privateUse,
      "dir/a",
    ]);
    const params = { Bucket, Delimiter: "/" };
    const first = await s3.send(
      new ListObjectsV2Command({ ...params, MaxKeys: 1 }),
    );
    expect(first.CommonPrefixes).toEqual([{ Prefix: "dir/" }]);
    expect(first.KeyCount).toBe(1);
    expect(first.IsTruncated).toBe(true);
    expect(first.NextContinuationToken).toBeDefined();

    const second = await s3.send(
      new ListObjectsV2Command({
        ...params,
        ContinuationToken: first.NextContinuationToken,
      }),
    );
    expect(second.ContinuationToken).toBe(first.NextContinuationToken);
    expect(second.Contents?.map(({ Key }) => Key)).toEqual([
      "dir0",
      privateUse,
      supplementary,
    ]);
    expect(second.CommonPrefixes).toBeUndefined();
    expect(second.IsTruncated).toBe(false);
    expect(second.NextContinuationToken).toBeUndefined();

    const after = await s3.send(
      new ListObjectsV2Command({ ...params, StartAfter: "dir/a" }),
    );
    expect(after.CommonPrefixes).toBeUndefined();
    expect(after.Contents?.map(({ Key }) => Key)).toEqual([
      "dir0",
      privateUse,
      supplementary,
    ]);
  });

  test("a V1 prefix marker neither repeats the group nor skips its neighbor", async () => {
    const { s3, Bucket } = await fixture(["dir/a", "dir/z", "dir0"]);
    const params = { Bucket, Delimiter: "/" };
    const first = await s3.send(
      new ListObjectsCommand({ ...params, MaxKeys: 1 }),
    );
    expect(first.CommonPrefixes).toEqual([{ Prefix: "dir/" }]);
    expect(first.NextMarker).toBe("dir/");
    expect(first.IsTruncated).toBe(true);

    for (const Marker of [first.NextMarker, "dir/a"]) {
      const page = await s3.send(new ListObjectsCommand({ ...params, Marker }));
      expect(page.CommonPrefixes).toBeUndefined();
      expect(page.Contents?.map(({ Key }) => Key)).toEqual(["dir0"]);
      expect(page.IsTruncated).toBe(false);
      expect(page.NextMarker).toBeUndefined();
    }
  });

  test("V2 optionally encodes key-derived fields and returns object owners", async () => {
    const Prefix = "é dir/";
    const Delimiter = "|";
    const Key = Prefix + "photo (1)+%.txt";
    const { s3, Bucket } = await fixture([Key, Prefix + "sub|photo"]);
    const params = { Bucket, Prefix, Delimiter, StartAfter: Prefix + "a" };

    const plain = await s3.send(new ListObjectsV2Command(params));
    expect(plain.EncodingType).toBeUndefined();
    expect(plain.Contents?.[0]?.Key).toBe(Key);
    expect(plain.Contents?.[0]?.Owner).toBeUndefined();

    const encoded = await s3.send(
      new ListObjectsV2Command({
        ...params,
        EncodingType: "url",
        FetchOwner: true,
      }),
    );
    expect(encoded.EncodingType).toBe("url");
    expect(encoded.Prefix).toBe("%C3%A9%20dir%2F");
    expect(encoded.Delimiter).toBe("%7C");
    expect(encoded.StartAfter).toBe("%C3%A9%20dir%2Fa");
    expect(encoded.CommonPrefixes).toEqual([
      { Prefix: "%C3%A9%20dir%2Fsub%7C" },
    ]);
    expect(encoded.Contents?.[0]?.Key).toBe(
      "%C3%A9%20dir%2Fphoto%20%281%29%2B%25.txt",
    );
    expect(encoded.Contents?.[0]?.Owner).toMatchObject({ ID: "bunsai" });
  });
});
