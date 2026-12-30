import { describe, expect, it } from "vitest";
import { extractJsonObjectText, sanitizeTranslateResponse } from "../../shared/translate";

describe("translate response sanitizer", () => {
  it("extracts JSON from fenced or thinking-wrapped model output", () => {
    const raw = `<think>Translating Wolf Hall excerpt...</think>
\`\`\`json
{"translation":"把克伦威尔关进深牢。","nuance":"托马斯·莫尔的讽刺语气。","keyTerms":[{"term":"gaolers","meaning":"狱卒（英式拼写，美式为 jailers）"}]}
\`\`\``;
    const parsed = JSON.parse(extractJsonObjectText(raw));
    const res = sanitizeTranslateResponse(parsed, "deepseek-flash");
    expect(res.translation).toBe("把克伦威尔关进深牢。");
    expect(res.nuance).toBe("托马斯·莫尔的讽刺语气。");
    expect(res.keyTerms).toEqual([{ term: "gaolers", meaning: "狱卒（英式拼写，美式为 jailers）" }]);
    expect(res.model).toBe("deepseek-flash");
  });

  it("rejects empty translations and caps keyTerms to 4", () => {
    expect(() => sanitizeTranslateResponse({ translation: "   " }, "m")).toThrow(/empty/i);
    const res = sanitizeTranslateResponse(
      {
        translation: "译文",
        keyTerms: [1, 2, 3, 4, 5].map((i) => ({ term: `t${i}`, meaning: `m${i}` })),
      },
      "m",
    );
    expect(res.keyTerms).toHaveLength(4);
  });
});
