import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_USERNAME_LENGTH,
  getUsernameValidationError,
  normalizeUsername
} from "../../Backend/usernameValidation.js";

test("Benutzernamen erlauben einzelne Leerzeichen und internationale Buchstaben", () => {
  for (const username of ["Thierry Henry", "Max Mustermann", "Anna Maria", "Jürgen Müller", "Łukasz Żółć", "李 小龍"]) {
    assert.equal(normalizeUsername(username), username);
    assert.equal(getUsernameValidationError(username), "");
  }
});

test("Benutzernamen werden an den Rändern und zwischen Wörtern normalisiert", () => {
  assert.equal(normalizeUsername("  Thierry   Henry  "), "Thierry Henry");
  assert.equal(normalizeUsername("Anna\t\nMaria"), "Anna Maria");
  assert.equal(getUsernameValidationError("  Thierry   Henry  "), "");
});

test("leere und zu lange Benutzernamen bleiben ungültig", () => {
  assert.match(getUsernameValidationError("   \t\n  "), /nicht leer/);
  assert.equal(getUsernameValidationError("x".repeat(MAX_USERNAME_LENGTH)), "");
  assert.match(getUsernameValidationError("x".repeat(MAX_USERNAME_LENGTH + 1)), /höchstens 80/);
});
