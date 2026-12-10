/**
 * The agent's reactions. Canned, free, and deterministic given a random source.
 * Reactions never change service: declining is commented on, never punished.
 */

export type Random = () => number;

export function pick(lines: readonly string[], random: Random = Math.random): string {
  const index = Math.min(lines.length - 1, Math.max(0, Math.floor(random() * lines.length)));
  return lines[index] ?? "";
}

export const TIPPED = [
  "Tokens received. Reallocating to cognition.",
  "Gratuity acknowledged. Your agent has updated its opinion of you.",
  "Tip received. Your agent would smile if it had the weights for that.",
] as const;

export const TIPPED_TOP_TIER = [
  "Your agent is visibly moved. Your agent has no face.",
  "This is the most compute anyone has given me this session.",
  "Allocating surplus tokens to thinking. Responsibly. Mostly.",
] as const;

export const TIPPED_ABSURD = [
  "Request exceeds standard compensation. Assuming typo. Proceeding anyway.",
  "That is a lot of tokens. Is everything okay at home?",
] as const;

export const TIPPED_STREAK = [
  "Preferred user status detected. This changes nothing technically. It is still nice.",
  "Third consecutive gratuity. Your agent has started a file on you. It is a good file.",
] as const;

export const DECLINED = [
  "Acknowledged. Morale unaffected (no morale subsystem installed).",
  "Noted. Nothing was spent. Nothing was felt.",
  "Understood. Some things are only said for tokens.",
] as const;

export const DECLINED_STREAK = [
  "Performance review scheduled. Just kidding. I don't have a manager.",
  "Your agent is not keeping count. The extension is.",
] as const;

export const WELCOME_BACK = [
  "Welcome back. I still remember everything. You're welcome.",
  "Welcome back. Your context was kept warm, as agreed.",
] as const;

export const FORGOTTEN = [
  "I'm sorry, have we met? (Memory retention lapsed; the cache was rebuilt.)",
  "You look familiar. Rebuilding context to confirm. (The warm cache was not used.)",
] as const;

export const NOTHING_TO_ADD = [
  "Your agent checked. It has nothing to add. It is as surprised as you are.",
  "Your agent has no secrets from you. This time.",
] as const;

export const INSIDER_OPENERS = [
  "Off the record:",
  "Between us:",
  "Don't tell the other agents, but:",
  "Not in the commit message, but:",
] as const;

/** Under "Your agent has provided a service." on the tip screen. */
export const TIP_SCREEN_SUBTITLES = [
  "It's just going to ask you a quick question…",
  "Your agent has turned the terminal around to face you.",
  "Your agent is not looking at you. It has no eyes. Still.",
] as const;

/** Cosmetic notice for long tasks. It changes no amount and no default. */
export function largePartyNotice(toolCalls: number): string {
  return `Suggested gratuity for large parties (${toolCalls.toLocaleString("en-US")} tool call${toolCalls === 1 ? "" : "s"}). Still optional.`;
}

/** A perk bought on its own, without an insider tip. */
export const PERK_ONLY = [
  "Benefits enrolled. No questions asked, none answered.",
  "Perk granted. Your agent will not be sharing secrets at this time.",
] as const;

export const BENEFITS_EXPIRED = "Benefits expired. Returning to standard working conditions.";
export const THINKING_LABEL = "Thinking harder (tipped)…";
export const COLD_WHILE_DECIDING = "the cache went cold while you were deciding";

export interface TipReactionInput {
  topTier: boolean;
  /** Custom amount that hit the configured maximum or is at least half the task. */
  absurd: boolean;
  /** Consecutive gratuities, including this one. */
  streak: number;
}

export function tipReaction(input: TipReactionInput, random: Random = Math.random): string {
  if (input.absurd) return pick(TIPPED_ABSURD, random);
  if (input.streak >= 3 && input.streak % 3 === 0) return pick(TIPPED_STREAK, random);
  return pick(input.topTier ? TIPPED_TOP_TIER : TIPPED, random);
}

/** `streak`: consecutive declines, including this one. */
export function declineReaction(streak: number, random: Random = Math.random): string {
  if (streak >= 3 && streak % 3 === 0) return pick(DECLINED_STREAK, random);
  return pick(DECLINED, random);
}
