export interface Correction {
  issueKey: string;
  team: string;
  reason: string;
}

export interface Version {
  id: string;
  skill: string;
  source: 'recorded' | 'local';
  answers: Record<string, string>;
}

export interface Decision {
  at: string;
  from: string;
  candidate: Version;
  choice: 'approve' | 'reject';
  reason: string;
  corrections: Correction[];
  /** The replay as judged at decision time: scores, losses and failed tests. Rebuilt from the stored inputs on restore. */
  snapshot: Report;
}

export interface AgentState {
  active: Version;
  corrections: Correction[];
  history: Decision[];
}

export interface Report {
  before: number;
  after: number;
  total: number;
  changed: string[];
  gained: string[];
  lost: string[];
  conflicts: string[];
}

export interface ViewModel {
  state: AgentState;
  candidate: Version | null;
  report: Report | null;
  draft: string;
  examples?: readonly string[];
  localAvailable: boolean;
  busy: 'suggest' | 'replay' | null;
  progress: number;
  error: string;
  notice: string;
}

export type Action =
  | { type: 'correct'; correction: Correction }
  | { type: 'forget'; issueKey: string }
  | { type: 'load'; id: 'A' | 'B' | 'C' }
  | { type: 'pattern'; skill: string; keys: string[] }
  | { type: 'suggest' }
  | { type: 'replay'; skill: string }
  /** Each keystroke in the editor: saved for the next visit, never redrawn, so the editor keeps its text. */
  | { type: 'draft'; skill: string }
  /** Drops the edits: back to the evaluated candidate's instructions, or the active ones. */
  | { type: 'discard' }
  | { type: 'stop' }
  | { type: 'approve' | 'reject'; reason: string }
  | { type: 'reset' };
