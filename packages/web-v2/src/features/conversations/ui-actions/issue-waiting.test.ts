import { describe, expect, it } from "vitest";
import { issueWaitingParam, waitingOfIssueParam } from "./issue-waiting";

describe("the assistant's waitingOn on the Issues page (REQ-41 BC-5)", () => {
  it("writes the values the Issues page reads, never the other lists' words", () => {
    // planted: the page's `waiting` takes me/person/agent/issue/release, so "you" and "running" were dropped as unknown
    expect(issueWaitingParam("you")).toBe("me");
    expect(issueWaitingParam("agent")).toBe("agent");
    expect(issueWaitingParam("running")).toBe("agent,issue");
  });

  it("reads the page's value back to the words the snapshot holds", () => {
    expect(waitingOfIssueParam("me")).toBe("you");
    expect(waitingOfIssueParam("agent")).toBe("agent");
    expect(waitingOfIssueParam("issue,agent")).toBe("running");
  });

  it("says nothing for a filter the three words do not name, never a wrong one", () => {
    expect(waitingOfIssueParam("person")).toBeUndefined();
    expect(waitingOfIssueParam("me,agent")).toBeUndefined();
    expect(waitingOfIssueParam("")).toBeUndefined();
    expect(waitingOfIssueParam(null)).toBeUndefined();
  });
});
