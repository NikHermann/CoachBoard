export const MAX_USERNAME_LENGTH = 80;

export function normalizeUsername(value) {
  return String(value ?? "").trim().replace(/\s+/gu, " ");
}

export function getUsernameValidationError(value) {
  const username = normalizeUsername(value);

  if (!username) {
    return "Der Benutzername darf nicht leer sein.";
  }

  if (username.length > MAX_USERNAME_LENGTH) {
    return `Der Benutzername darf höchstens ${MAX_USERNAME_LENGTH} Zeichen lang sein.`;
  }

  return "";
}
