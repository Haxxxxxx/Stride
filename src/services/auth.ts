import {
  isSignInWithEmailLink,
  signInWithEmailLink,
  sendSignInLinkToEmail,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  signOut,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
import { auth } from "./firebase";

const googleProvider = new GoogleAuthProvider();

// Passwordless email link auth via Firebase built-in sender
// TODO: Switch to sendSignInEmail Cloud Function when SMTP credentials are available
export async function sendEmailSignInLink(email: string) {
  const continueUrl = `${window.location.origin}/onboarding/verify`;
  await sendSignInLinkToEmail(auth, email, {
    url: continueUrl,
    handleCodeInApp: true,
  });
  window.localStorage.setItem("emailForSignIn", email);
}

export function isEmailSignInLink(url: string): boolean {
  return isSignInWithEmailLink(auth, url);
}

export async function completeEmailSignIn(email: string, url: string) {
  return signInWithEmailLink(auth, email, url);
}

// Google Auth — popup with redirect fallback for mobile
export async function signInWithGoogle() {
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (err: unknown) {
    const firebaseErr = err as { code?: string };
    // Popup blocked (mobile browsers) or cancelled — fall back to redirect
    if (
      firebaseErr.code === "auth/popup-blocked" ||
      firebaseErr.code === "auth/popup-closed-by-user" ||
      firebaseErr.code === "auth/cancelled-popup-request"
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

// Check for redirect result on page load (for Google redirect flow)
export async function checkRedirectResult() {
  return getRedirectResult(auth);
}

export async function logOut() {
  await signOut(auth);
  // Clear all STRIDE localStorage to prevent cross-user data contamination
  const strideKeys = [
    "stride_behavior_state",
    "stride_chat_history",
    "stride_miss_check_lock",
    "stride_workout_wip",
    "stride_workout_wip_bonus",
    "stride_bonus_workout",
    "stride_agent_prompt",
    "stride_dismissed_expiry",
    "emailForSignIn",
  ];
  for (const key of strideKeys) {
    localStorage.removeItem(key);
  }
}

export function onAuthChange(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}
