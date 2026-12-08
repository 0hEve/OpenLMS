import assert from "node:assert/strict";
import { test } from "node:test";

import { claudeLoginCode, claudeSignInLink, findSignInLink } from "../src/providers/claude/claude-login.mjs";

test("only Anthropic https links are shown", () => {
  assert.equal(claudeSignInLink("https://claude.ai/oauth/authorize?x=1"), "https://claude.ai/oauth/authorize?x=1");
  assert.equal(claudeSignInLink("https://platform.claude.com/login"), "https://platform.claude.com/login");
  assert.equal(claudeSignInLink("http://claude.ai/oauth"), null);
  assert.equal(claudeSignInLink("https://claude.ai.evil.com/oauth"), null);
  assert.equal(claudeSignInLink("https://user:pw@claude.ai/"), null);
});

test("finds the link in CLI output with colour codes", () => {
  const output = "Opening browser…\n\u001b[1mBrowser didn't open? Use the url below:\u001b[0m\n\nhttps://claude.ai/oauth/authorize?code=true&state=abc).\n";
  assert.equal(findSignInLink(output), "https://claude.ai/oauth/authorize?code=true&state=abc");
});

test("accepts Claude's page code but not the short emailed code", () => {
  assert.equal(claudeLoginCode("  abcDEF123_-#state.x  "), "abcDEF123_-#state.x");
  assert.equal(claudeLoginCode("123456"), null);
  assert.equal(claudeLoginCode("has spaces in it"), null);
});
