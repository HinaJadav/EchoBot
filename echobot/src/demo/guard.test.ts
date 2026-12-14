import { describe, expect, it } from "vitest";
import { codeAllowed, codeFromUrl, pathFromUrl } from "./guard.js";

describe("codeFromUrl", () => {
  it("reads ?code= from the socket URL", () => {
    expect(codeFromUrl("/?code=clinic42")).toBe("clinic42");
  });

  it("decodes it (a space typed in the box arrives as %20)", () => {
    expect(codeFromUrl("/?code=my%20code")).toBe("my code");
  });

  it("no code → null", () => {
    expect(codeFromUrl("/")).toBeNull();
    expect(codeFromUrl(undefined)).toBeNull();
  });
});

describe("pathFromUrl", () => {
  it("a shared link with a code still finds the page", () => {
    expect(pathFromUrl("/?code=clinic42")).toBe("/");
    expect(pathFromUrl("/pcm-play.js")).toBe("/pcm-play.js");
    expect(pathFromUrl(undefined)).toBe("");
  });
});

describe("codeAllowed", () => {
  it("no DEMO_CODE set → every call is allowed (local use)", () => {
    expect(codeAllowed(null, "/")).toBe(true);
  });

  it("the right code is allowed", () => {
    expect(codeAllowed("clinic42", "/?code=clinic42")).toBe(true);
  });

  it("a wrong, missing or case-changed code is refused", () => {
    expect(codeAllowed("clinic42", "/?code=clinic41")).toBe(false);
    expect(codeAllowed("clinic42", "/")).toBe(false);
    expect(codeAllowed("clinic42", "/?code=CLINIC42")).toBe(false);
  });
});
