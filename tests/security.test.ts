import { beforeEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from "../server/security";
import { validateProviderUrl } from "../server/ai";

beforeEach(() => {
  process.env.PROVIDER_ENCRYPTION_KEY = "2a".repeat(32);
});

describe("credential security", () => {
  it("hashes passwords and rejects a different password", () => {
    const hash = hashPassword("a-long-password-123");
    expect(verifyPassword("a-long-password-123", hash)).toBe(true);
    expect(verifyPassword("another-password-123", hash)).toBe(false);
  });

  it("encrypts provider credentials and decrypts only with the configured key", () => {
    const secret = "provider-secret-value";
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted)).toBe(secret);
  });

  it("rejects plain HTTP provider endpoints", async () => {
    await expect(validateProviderUrl("http://example.com", "custom"))
      .rejects.toMatchObject({ code: "INSECURE_URL" });
  });

  it("blocks loopback provider endpoints before making a network request", async () => {
    await expect(validateProviderUrl("https://127.0.0.1", "custom"))
      .rejects.toMatchObject({ code: "SSRF_BLOCKED" });
  });
});
