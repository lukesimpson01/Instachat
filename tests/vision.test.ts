import { describe, expect, it } from "vitest";
import { buildSocialDecisionContent } from "../server/social-engine";

describe("social post visual context", () => {
  it("passes a real uploaded image as an image attachment, separate from the caption", () => {
    const parts = buildSocialDecisionContent({
      event: { type: "post", content: "What a beautiful day.", mediaUrl: "/uploads/photo.png", imagePrompt: null },
      attentionScore: 0.6,
      relationshipWithAuthor: 30,
      muted: false,
      imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="
    });

    expect(parts[0].type).toBe("text");
    expect(parts[0].type === "text" && parts[0].text).toContain("What a beautiful day.");
    expect(parts.some(part => part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,"))).toBe(true);
    expect(parts[0].type === "text" && parts[0].text).not.toContain("/uploads/photo.png");
  });

  it("treats a mock image description as a separate simulated visual, not part of the caption", () => {
    const parts = buildSocialDecisionContent({
      event: { type: "post", content: "Just got here.", mediaKind: "prompt", imagePrompt: "A red bicycle against a brick wall." },
      attentionScore: 0.55,
      relationshipWithAuthor: 25,
      muted: false,
      mockImagePrompt: "A red bicycle against a brick wall."
    });

    expect(parts[0].type === "text" && parts[0].text).toContain("Just got here.");
    expect(parts[0].type === "text" && parts[0].text).not.toContain("A red bicycle");
    const visualPart = parts.find(part => part.type === "text" && part.text.includes("SIMULATED MOCK IMAGE"));
    expect(visualPart?.type === "text" ? visualPart.text : "").toContain("A red bicycle against a brick wall.");
    expect(parts.some(part => part.type === "image_url")).toBe(false);
  });

  it("tells characters not to invent details when an uploaded file is missing", () => {
    const parts = buildSocialDecisionContent({
      event: { type: "post", content: "Look at this." },
      attentionScore: 0.4,
      relationshipWithAuthor: 20,
      muted: false,
      imageUnavailable: true
    });
    expect(parts.some(part => part.type === "text" && part.text.toLowerCase().includes("do not invent visual details"))).toBe(true);
  });
});
