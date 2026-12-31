// Which phone system a company calls through. Pure: used on both sides.

export type PhoneProvider = "zoom" | "twilio";

// workspaces.phone_provider arrives with migration 130. Until then the column
// is simply absent from the row (undefined), which means Zoom, as does any
// value this version doesn't know.
export function phoneProviderOf(workspace: { phone_provider?: unknown } | null | undefined): PhoneProvider {
  return workspace?.phone_provider === "twilio" ? "twilio" : "zoom";
}

// False while the database is still on the schema from before migration 130.
export function phoneChoiceAvailable(workspace: { phone_provider?: unknown } | null | undefined): boolean {
  return typeof workspace?.phone_provider === "string";
}
