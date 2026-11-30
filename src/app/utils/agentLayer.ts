// STRIDE agent conversational layer — behavioural detectors.
//
// The canned-response tables that used to live here (CLARIFICATION, PATTERN_OBSERVATIONS,
// IDENTITY_RESPONSES, ESCALATION_LEVELS and getAgentResponse) were unreachable: their only
// caller was the AIAgent fallback, which referenced an unimported symbol and threw. They are
// removed rather than revived — real agent copy comes from the model, per-coach configured.
// What remains are the three pure detectors that the live chat path actually uses.

import { getBehaviorState } from "./behaviorStore";

export type AgentMode = "clarification" | "patternReflection" | "identityFraming" | "escalation";

export function detectMode(userInput: string): AgentMode {
  const lower = userInput.toLowerCase();
  const state = getBehaviorState();

  // Check for escalation first (based on behavioral data)
  if (state.consecutiveMissedSessions >= 2) {
    // Only escalate if user is discussing their training
    const trainingKeywords = ["train", "workout", "session", "skip", "miss", "break"];
    if (trainingKeywords.some((kw) => lower.includes(kw))) {
      return "escalation";
    }
  }

  // Check for clarification FIRST (confusion, hesitation, resistance)
  // These override action keywords — "I can't do this workout" is hesitation, not identity framing
  const clarificationTriggers = [
    "feel like", "tired", "tomorrow", "don't know", "confused", "can't",
    "monday", "next week", "restart", "not sure", "maybe", "later",
    "don't want", "difficult", "struggling", "skip", "too much",
    "not feeling", "sore", "exhausted", "overwhelmed",
  ];
  if (clarificationTriggers.some((t) => lower.includes(t))) {
    return "clarification";
  }

  // Check for identity framing (positive signals)
  const identityTriggers = ["hard", "stronger", "getting better", "didn't want", "did it", "done", "finished", "completed", "progress", "good"];
  if (identityTriggers.some((t) => lower.includes(t))) {
    return "identityFraming";
  }

  // Program action requests — neutral mode (not identity framing)
  const actionKeywords = ["program", "workout", "exercise", "change", "edit", "modify", "swap", "replace", "show", "recalibrate", "adjust", "customize", "plan"];
  if (actionKeywords.some((t) => lower.includes(t))) {
    return "clarification"; // Neutral — let the agent handle the action
  }

  // Default to pattern reflection if we have behavioral data
  if (state.totalWorkoutsCompleted > 5) {
    // Occasionally inject pattern reflection (~20% of interactions)
    if (Math.random() < 0.2) {
      return "patternReflection";
    }
  }

  // No specific mode detected
  return "clarification";
}

// Detect delay language in user input for the friction engine
export function containsDelayLanguage(input: string): boolean {
  // Delay patterns only — reset language ("start over", "restart") is handled separately
  // by containsResetLanguage to avoid double-counting
  const delayPatterns = [
    "tomorrow",
    "monday",
    "next week",
    "when i feel better",
    "later",
    "not today",
    "maybe",
    "next time",
  ];
  const lower = input.toLowerCase();
  return delayPatterns.some((pattern) => lower.includes(pattern));
}

// Detect reset language
export function containsResetLanguage(input: string): boolean {
  const resetPatterns = [
    "start over",
    "fresh start",
    "new beginning",
    "restart",
    "reset",
    "begin again",
    "new plan",
    "different program",
  ];
  const lower = input.toLowerCase();
  return resetPatterns.some((pattern) => lower.includes(pattern));
}
