export async function sha256Fingerprint(
  source: string,
  cryptoProvider: Pick<Crypto, "subtle"> = crypto
): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const digest = await cryptoProvider.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
