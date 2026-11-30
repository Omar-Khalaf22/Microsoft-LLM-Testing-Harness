import { describe, expect, it } from "vitest";
import { capitalize, titleCase } from "./titleCase";

describe("titleCase", () => {
  it("capitalises each word", () => {
    expect(titleCase("keyword coverage")).toBe("Keyword Coverage");
  });

  it("keeps acronyms that are already capitalised", () => {
    expect(titleCase("JSON field type")).toBe("JSON Field Type");
    expect(titleCase("Valid JSON")).toBe("Valid JSON");
  });

  it("keeps small words lowercase except at the start", () => {
    expect(titleCase("add a supported criterion")).toBe("Add a Supported Criterion");
    expect(titleCase("the rise of the machines")).toBe("The Rise of the Machines");
  });

  it("capitalises after hyphens and opening brackets", () => {
    expect(titleCase("judge-only reference (legacy)")).toBe("Judge-Only Reference (Legacy)");
  });

  it("leaves an empty string alone", () => {
    expect(titleCase("")).toBe("");
  });
});

describe("capitalize", () => {
  it("capitalises only the first letter", () => {
    expect(capitalize("completed")).toBe("Completed");
    expect(capitalize("in progress")).toBe("In progress");
  });

  it("handles empty text", () => {
    expect(capitalize("")).toBe("");
  });
});
