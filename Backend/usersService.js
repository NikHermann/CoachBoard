import { auth, db } from "./firebase.js";
import { deleteField, doc, updateDoc } from "firebase/firestore";
import { isValidAvatarData } from "./avatarUtils.js";
import { getUsernameValidationError, normalizeUsername } from "./usernameValidation.js";

// Die Website ändert nur eigene Profilfelder. Rollen und Konten verwaltet die Vereinsadministration.
export async function updateUserProfile(userId, updates) {
  if (!auth.currentUser || !userId || Object.keys(updates || {}).some(
    (field) => !["username", "club", "avatarData"].includes(field)
  )) {
    alert("Benutzer konnte nicht aktualisiert werden.");
    return null;
  }

  const username = updates?.username !== undefined
      ? normalizeUsername(updates.username)
      : undefined;
  const club = updates?.club !== undefined
      ? String(updates.club || "").trim()
      : undefined;
  const avatarData = updates?.avatarData;

  if (username !== undefined) {
    const usernameError = getUsernameValidationError(username);
    if (usernameError) {
      alert(usernameError);
      return null;
    }
  }

  if (club !== undefined && !club) {
    alert("Der Verein darf nicht leer sein.");
    return null;
  }

  if (avatarData !== undefined && avatarData !== null && !isValidAvatarData(avatarData)) {
    alert("Das Profilbild ist ungültig oder größer als 30 KB.");
    return null;
  }

  const updatePayload = {};

  if (username !== undefined) {
    updatePayload.username = username;
  }

  if (club !== undefined) {
    updatePayload.club = club;
  }

  if (avatarData !== undefined) {
    updatePayload.avatarData = avatarData === null ? deleteField() : avatarData;
  }

  if (Object.keys(updatePayload).length === 0) {
    alert("Es wurden keine Änderungen angegeben.");
    return null;
  }

  try {
    await updateDoc(doc(db, "users", userId), updatePayload);

    return updatePayload;
  } catch (error) {
    console.error("Fehler beim Aktualisieren des Profils:", error);
    alert("Profil konnte nicht aktualisiert werden.");
    return null;
  }
}
