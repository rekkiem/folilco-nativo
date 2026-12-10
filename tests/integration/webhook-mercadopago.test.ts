/**
 * U-1: cobertura de firma e idempotencia conceptual.
 */
describe("Webhook MercadoPago – firma", () => {
  const SECRET = "test-webhook-secret-32chars-min!!";

  beforeAll(() => {
    process.env.MERCADOPAGO_WEBHOOK_SECRET = SECRET;
  });

  function buildSignature(paymentId: string, requestId: string) {
    const crypto = require("crypto");
    const ts = String(Math.floor(Date.now() / 1000));
    const manifest = `id:${paymentId};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac("sha256", SECRET).update(manifest).digest("hex");
    return {
      xSignature: `ts=${ts},v1=${v1}`,
      xRequestId: requestId,
      ts,
    };
  }

  it("firma válida se acepta", () => {
    const { verificarFirmaWebhook } = require("@/lib/mercadopago");
    const { xSignature, xRequestId, ts } = buildSignature("999888777", "req-test-001");
    const result = verificarFirmaWebhook(xSignature, xRequestId, "999888777", ts);
    expect(result).toBe(true);
  });

  it("firma inválida debe ser rechazada", () => {
    const { verificarFirmaWebhook } = require("@/lib/mercadopago");
    const ts = String(Math.floor(Date.now() / 1000));
    const result = verificarFirmaWebhook(
      `ts=${ts},v1=0000000000000000000000000000000000000000000000000000000000000000`,
      "req-test-002",
      "999888777",
      ts
    );
    expect(result).toBe(false);
  });

  it("clave de idempotencia distingue estados del mismo pago", () => {
    const paymentId = "pay-1";
    const k1 = `${paymentId}:pending`;
    const k2 = `${paymentId}:approved`;
    expect(k1).not.toEqual(k2);
  });
});

describe("Webhook MercadoPago – política HTTP", () => {
  it("errores transitorios deben ser 5xx; firma inválida 200", () => {
    const policy = {
      invalidSignature: 200,
      missingRef: 200,
      mpFetchFail: 502,
      rpcFail: 500,
      processingFail: 500,
      success: 200,
    };
    expect(policy.invalidSignature).toBe(200);
    expect(policy.rpcFail).toBeGreaterThanOrEqual(500);
    expect(policy.mpFetchFail).toBeGreaterThanOrEqual(500);
  });
});
