import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseWebhook, validSignature } from "./webhook";

const wrap = (value: object) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "P1" }, ...value } }] }],
});

describe("WhatsApp webhook", () => {
  it("accepts only a body signed with the app secret", () => {
    const body = '{"a":"é"}';
    const sig = `sha256=${createHmac("sha256", "s3cret").update(body, "utf8").digest("hex")}`;
    expect(validSignature(body, sig, "s3cret")).toBe(true);
    expect(validSignature(`${body} `, sig, "s3cret")).toBe(false);
    expect(validSignature(body, sig, "other")).toBe(false);
    expect(validSignature(body, "sha256=zz", "s3cret")).toBe(false);
    expect(validSignature(body, null, "s3cret")).toBe(false);
  });

  it("reads a text message", () => {
    const { messages } = parseWebhook(
      wrap({
        contacts: [{ profile: { name: "Sam" }, wa_id: "447700900001", user_id: "GB.1" }],
        messages: [{ from: "447700900001", from_user_id: "GB.1", id: "wamid.1", timestamp: "1798700000", type: "text", text: { body: "Hi" } }],
      }),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      phoneNumberId: "P1",
      wamid: "wamid.1",
      phone: "+447700900001",
      userId: "GB.1",
      name: "Sam",
      body: "Hi",
      occurredAt: "2026-12-31T06:53:20.000Z",
      meta: { waba_id: "WABA" },
    });
  });

  it("keeps a message whose phone number WhatsApp hides", () => {
    const { messages } = parseWebhook(
      wrap({
        contacts: [{ profile: { username: "sam" }, user_id: "GB.1" }],
        messages: [{ from_user_id: "GB.1", id: "wamid.2", timestamp: "1", type: "image", image: { id: "M1", mime_type: "image/jpeg", caption: "Look" } }],
      }),
    );
    expect(messages[0]).toMatchObject({ phone: null, userId: "GB.1", name: "sam", body: "Look", mediaId: "M1", mediaMime: "image/jpeg" });
  });

  it("skips group and system messages, and other webhook fields", () => {
    const { messages } = parseWebhook(
      wrap({
        messages: [
          { from: "447700900001", id: "a", type: "system", system: {} },
          { from: "447700900001", id: "b", group_id: "G", type: "text", text: { body: "x" } },
        ],
      }),
    );
    expect(messages).toHaveLength(0);
    expect(parseWebhook({ entry: [{ changes: [{ field: "account_update", value: {} }] }] }).messages).toHaveLength(0);
    expect(parseWebhook(null)).toEqual({ messages: [], statuses: [], numbers: [] });
  });

  it("reads statuses with our own id and the failure reason", () => {
    const id = "3f0c5f5e-1111-4222-8333-444455556666";
    const { statuses } = parseWebhook(
      wrap({
        statuses: [
          { id: "w1", status: "delivered", biz_opaque_callback_data: id },
          { id: "w2", status: "failed", biz_opaque_callback_data: "not-ours", errors: [{ code: 1, title: "T", error_data: { details: "Why" } }] },
        ],
      }),
    );
    expect(statuses).toEqual([
      { phoneNumberId: "P1", wamid: "w1", messageId: id, status: "delivered", error: null },
      { phoneNumberId: "P1", wamid: "w2", messageId: null, status: "failed", error: "Why" },
    ]);
  });
});
