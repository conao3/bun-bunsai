export const SIZE_WARN_THRESHOLD = 1048576;

export function isSizeWarn(size: number): boolean {
  return size >= SIZE_WARN_THRESHOLD;
}

export function fmtEpochSeconds(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}
