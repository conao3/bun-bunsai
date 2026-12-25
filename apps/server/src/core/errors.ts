import type { AwsError } from "./types.ts";

export const awsError = (
  code: string,
  message: string,
  statusCode = 400,
  data?: Record<string, unknown>,
): AwsError => ({
  __awsError: true,
  code,
  message,
  statusCode,
  ...(data !== undefined ? { data } : {}),
});
