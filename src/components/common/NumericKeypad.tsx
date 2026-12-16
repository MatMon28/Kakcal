import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Delete } from 'lucide-react';
import { useSettings } from '../../context/AppContext';
import {
  closeNumericKeypad,
  useNumericKeypadSession,
  type NumericKeypadSession,
  type NumericKeypadTone,
} from '../../utils/numericKeypadStore';

const TONE_CLASSES: Record<NumericKeypadTone, string> = {
  intake: 'bg-intake text-intake-ink',
  activity: 'bg-activity text-activity-ink',
  carbs: 'bg-carbs text-carbs-ink',
  protein: 'bg-protein text-protein-ink',
  fat: 'bg-fat text-fat-ink',
  weight: 'bg-weight text-weight-ink',
  nutrient: 'bg-nutrient text-nutrient-ink',
  period: 'bg-period text-period-ink',
  teal: 'bg-teal text-teal-ink',
};

type KcTone = 'diary' | 'meals' | 'recipes' | 'planner' | 'photo' | 'foods' | 'teal';

const KC_TONE_MAP: Record<NumericKeypadTone, KcTone> = {
  intake: 'foods',
  activity: 'photo',
  period: 'photo',
  carbs: 'planner',
  protein: 'meals',
  fat: 'recipes',
  weight: 'recipes',
  nutrient: 'diary',
  teal: 'teal',
};

const sanitizeInitial = (raw: string): string => {
  const cleaned = raw.replace(',', '.').replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  if (parts.length <= 1) return cleaned;
  return `${parts[0]}.${parts.slice(1).join('')}`;
};

const NumericKeypadSheet: React.FC<{ session: NumericKeypadSession }> = ({ session }) => {
  const { language } = useSettings();
  const isIt = language === 'it';
  const allowDecimal = session.allowDecimal !== false;
  const maxLength = session.maxLength ?? 8;

  const [buffer, setBuffer] = useState<string>(() => sanitizeInitial(session.initialValue));
  const [replaceOnFirst, setReplaceOnFirst] = useState(true);

  useEffect(() => {
    setBuffer(sanitizeInitial(session.initialValue));
    setReplaceOnFirst(true);
  }, [session]);

  const pressDigit = useCallback(
    (digit: string) => {
      setBuffer((prev) => {
        if (replaceOnFirst) return digit;
        if (prev === '0') return digit;
        if (prev.length >= maxLength) return prev;
        return prev + digit;
      });
      setReplaceOnFirst(false);
    },
    [maxLength, replaceOnFirst],
  );

  const pressDecimal = useCallback(() => {
    if (!allowDecimal) return;
    setBuffer((prev) => {
      if (replaceOnFirst) return '0.';
      if (prev.includes('.')) return prev;
      if (prev.length >= maxLength) return prev;
      return `${prev === '' ? '0' : prev}.`;
    });
    setReplaceOnFirst(false);
  }, [allowDecimal, maxLength, replaceOnFirst]);

  const pressBackspace = useCallback(() => {
    setBuffer((prev) => (replaceOnFirst ? '' : prev.slice(0, -1)));
    setReplaceOnFirst(false);
  }, [replaceOnFirst]);

  const pressClear = useCallback(() => {
    setBuffer('');
    setReplaceOnFirst(false);
  }, []);

  const handleConfirm = useCallback(() => {
    let finalStr = buffer;
    if (finalStr === '' || finalStr === '.') {
      finalStr = session.min !== undefined && session.min > 0 ? String(session.min) : '0';
    } else if (allowDecimal) {
      let num = parseFloat(finalStr);
      if (Number.isFinite(num)) {
        if (session.min !== undefined && num < session.min) num = session.min;
        if (session.max !== undefined && num > session.max) num = session.max;
        finalStr = String(num);
      }
    } else {
      let num = parseInt(finalStr, 10);
      if (Number.isFinite(num)) {
        if (session.min !== undefined && num < session.min) num = session.min;
        if (session.max !== undefined && num > session.max) num = session.max;
        finalStr = String(num);
      }
    }
    session.onConfirm(finalStr);
    closeNumericKeypad();
  }, [allowDecimal, buffer, session]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        e.stopPropagation();
        pressDigit(e.key);
      } else if (e.key === '.' || e.key === ',') {
        e.preventDefault();
        e.stopPropagation();
        pressDecimal();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        pressBackspace();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        pressClear();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleConfirm();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeNumericKeypad();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [handleConfirm, pressBackspace, pressClear, pressDecimal, pressDigit]);

  const tone = session.tone ?? 'intake';
  const toneClass = TONE_CLASSES[tone];
  const kcTone = KC_TONE_MAP[tone];
  const displayRaw = buffer === '' ? '0' : buffer;
  const displayText = isIt ? displayRaw.replace('.', ',') : displayRaw;
  const decimalSymbol = isIt ? ',' : '.';
  const secondary = session.formatSecondary?.(buffer);

  const baseKeyClass =
    'pressable h-11 rounded-2xl border border-[var(--border)] bg-[var(--inset)] hover:bg-[var(--hover)] font-extrabold tabular-nums flex items-center justify-center select-none';
  const digitKeyClass = `${baseKeyClass} text-base text-[var(--text)]`;
  const utilKeyClass = `${baseKeyClass} text-sm text-[var(--muted)]`;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center"
      data-numeric-keypad-overlay
      data-no-swipe
    >
      <div
        data-sheet-scrim
        className="absolute inset-0 bg-black/45 anim-backdrop"
        aria-hidden="true"
        onClick={() => closeNumericKeypad()}
      />
      <div className="relative z-10 w-full max-w-md px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={session.label}
          className="kc-themed-card kc-keypad-in rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-3.5 space-y-2.5"
        >
          {/* Option C Display-Only Pastel Hero Screen (no buttons inside) */}
          <div data-kc-tone={kcTone} className={`rounded-2xl px-3.5 py-2.5 space-y-1 ${toneClass}`}>
            <div className="flex items-center justify-between gap-2">
              <span data-kc-tone-ink className="text-[11px] font-bold opacity-85 truncate">{session.label}</span>
              {secondary && (
                <span
                  data-keypad-secondary
                  className="kc-keypad-pill px-2 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums shrink-0"
                >
                  {secondary}
                </span>
              )}
            </div>
            <div data-kc-tone-ink className="flex items-baseline justify-end gap-1.5 tabular-nums pt-0.5">
              <span
                data-keypad-display
                className="text-3xl font-extrabold tracking-tight leading-none"
              >
                {displayText}
                <span className="kc-keypad-caret" aria-hidden="true" />
              </span>
              {session.unit && (
                <span className="text-xs font-bold opacity-80">{session.unit}</span>
              )}
            </div>
          </div>

          {/* V2 Keypad Grid (3-col x 5-row: 1-9, ./0/backspace, C + wide ->) */}
          <div className="grid grid-cols-3 gap-1.5">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                data-keypad-key
                onClick={() => pressDigit(digit)}
                className={digitKeyClass}
              >
                {digit}
              </button>
            ))}

            <button
              type="button"
              data-keypad-key
              disabled={!allowDecimal}
              onClick={pressDecimal}
              aria-label={isIt ? 'Virgola decimale' : 'Decimal point'}
              className={`${digitKeyClass} disabled:opacity-35`}
            >
              {decimalSymbol}
            </button>
            <button
              type="button"
              data-keypad-key
              onClick={() => pressDigit('0')}
              className={digitKeyClass}
            >
              0
            </button>
            <button
              type="button"
              data-keypad-key
              onClick={pressBackspace}
              aria-label={isIt ? 'Cancella cifra' : 'Backspace'}
              className={utilKeyClass}
            >
              <Delete size={18} />
            </button>

            <button
              type="button"
              data-keypad-key
              onClick={pressClear}
              aria-label={isIt ? 'Azzera' : 'Clear'}
              className={utilKeyClass}
            >
              C
            </button>
            <button
              type="button"
              data-keypad-confirm
              onClick={handleConfirm}
              aria-label={isIt ? 'Conferma' : 'Confirm'}
              className="pressable col-span-2 h-11 rounded-2xl bg-[var(--text)] text-[var(--on-text)] font-extrabold flex items-center justify-center select-none"
            >
              <ArrowRight size={20} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export const NumericKeypadHost: React.FC = () => {
  const session = useNumericKeypadSession();
  if (!session) return null;
  return <NumericKeypadSheet session={session} />;
};
