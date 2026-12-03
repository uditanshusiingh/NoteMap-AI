import test from "node:test";
import assert from "node:assert/strict";
import { isValidEmail } from "../lib/email-validation.js";

test("accepts common valid email addresses", () => {
  for (const email of ["test@gmail.com", "user.name+tag@example.co.uk", "a_b-1@sub.example.org"]) {
    assert.equal(isValidEmail(email), true, email);
  }
});

test("rejects malformed email addresses", () => {
  for (const email of ["", "plain-text", "missing-at.example.com", "missing-domain@", "@missing-user.com", "two@@example.com", "user@domain", "user name@example.com"]) {
    assert.equal(isValidEmail(email), false, email);
  }
});

test("rejects non-string and overlong email values", () => {
  assert.equal(isValidEmail(null), false);
  assert.equal(isValidEmail(123), false);
  assert.equal(isValidEmail("a".repeat(245) + "@example.com"), false);
});
