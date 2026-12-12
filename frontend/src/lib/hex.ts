export const isHex = (s: string, bytes?: number) =>
  /^([0-9a-f]{2})*$/i.test(s) && (bytes === undefined || s.length === bytes * 2);

export function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export const utf8ToHex = (s: string) =>
  Array.from(new TextEncoder().encode(s), (x) => x.toString(16).padStart(2, "0")).join("");
