import { useSyncExternalStore } from 'react';

export type NumericKeypadTone =
  | 'intake'
  | 'activity'
  | 'carbs'
  | 'protein'
  | 'fat'
  | 'weight'
  | 'nutrient'
  | 'period'
  | 'teal';

export interface NumericKeypadSession {
  label: string;
  unit?: string;
  tone?: NumericKeypadTone;
  initialValue: string;
  allowDecimal?: boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  formatSecondary?: (raw: string) => string | null;
  onConfirm: (raw: string) => void;
}

let activeSession: NumericKeypadSession | null = null;
const listeners = new Set<() => void>();

const notify = () => {
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => activeSession;

/** Opens the shared numeric keypad overlay without resizing background dialogs. */
export function openNumericKeypad(session: NumericKeypadSession): void {
  activeSession = session;
  notify();
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new Event('kc:overlay-open'));
  }
}

/** Closes the numeric keypad if open. Returns true when a session was dismissed. */
export function closeNumericKeypad(): boolean {
  if (!activeSession) return false;
  activeSession = null;
  notify();
  return true;
}

export function isNumericKeypadOpen(): boolean {
  return activeSession !== null;
}

export function useNumericKeypadSession(): NumericKeypadSession | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
