/** Raised when the app has no usable database, with a message the person deploying can act on. */
export class DbSetupError extends Error {}

/** Turns a Firestore connection or credential failure into a DbSetupError; returns null for anything else. */
export function asDbSetupError(e: unknown): DbSetupError | null {
  if (e instanceof DbSetupError) return e;
  const err = e as { code?: number | string; message?: string } | null;
  const msg = String(err?.message ?? "");
  if (/database .*does not exist|NOT_FOUND: The database/i.test(msg)) return new DbSetupError("Firestore is not turned on for this Firebase project yet. Open the Firebase console, go to Firestore Database and create the database, then redeploy.");
  if (err?.code === 7 || /PERMISSION_DENIED/i.test(msg)) return new DbSetupError("The Firebase service account is not allowed to use Firestore. Generate the key from Project settings → Service accounts (Firebase Admin SDK) and put it in FIREBASE_SERVICE_ACCOUNT.");
  if (err?.code === 16 || /UNAUTHENTICATED|invalid_grant|private key|Failed to parse private key|credential/i.test(msg)) return new DbSetupError("Firebase rejected the credentials in FIREBASE_SERVICE_ACCOUNT. Generate a new private key in Firebase (Project settings → Service accounts) and paste the whole JSON.");
  if (err?.code === 14 || /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UNAVAILABLE/i.test(msg)) return new DbSetupError("The app could not reach Firestore. Check the network and that FIREBASE_SERVICE_ACCOUNT belongs to the right project.");
  return null;
}
