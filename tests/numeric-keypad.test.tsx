import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FoodItem } from '../src/types';

vi.mock('../src/context/AppContext', () => ({
  useSettings: () => ({ language: 'en' }),
}));

import { AmountSelector } from '../src/components/common/AmountSelector';
import { NumericInput } from '../src/components/common/NumericInput';
import { NumericKeypadHost } from '../src/components/common/NumericKeypad';
import { closeNumericKeypad, openNumericKeypad, type NumericKeypadTone } from '../src/utils/numericKeypadStore';

afterEach(() => {
  closeNumericKeypad();
  cleanup();
});

describe('NumericKeypad and NumericInput integration', () => {
  it('opens on NumericInput click, supports digit/decimal/clear/backspace, and confirms with arrow', () => {
    const onChange = vi.fn();
    render(
      <>
        <NumericInput value={70} onChange={onChange} unit="kg" ariaLabel="Body weight" keypadTone="weight" />
        <NumericKeypadHost />
      </>,
    );

    const input = screen.getByLabelText('Body weight') as HTMLInputElement;
    expect(input.getAttribute('inputmode')).toBe('none');
    fireEvent.click(input);

    expect(screen.getByRole('dialog', { name: 'Body weight' })).toBeTruthy();
    expect(document.querySelector('[data-keypad-display]')?.textContent).toBe('70');

    // First digit replaces initial value
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '8' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decimal point' }));
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));
    expect(document.querySelector('[data-keypad-display]')?.textContent).toBe('68.5');

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onChange).toHaveBeenLastCalledWith(68.5);
    expect(screen.queryByRole('dialog', { name: 'Body weight' })).toBeNull();
  });

  it('clears with C, dismisses on Escape without committing, and handles physical keys', () => {
    const onChange = vi.fn();
    render(
      <>
        <NumericInput value={120} onChange={onChange} unit="g" ariaLabel="Amount" />
        <NumericKeypadHost />
      </>,
    );

    fireEvent.click(screen.getByLabelText('Amount'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(document.querySelector('[data-keypad-display]')?.textContent).toBe('0');

    fireEvent.keyDown(document, { key: '2' });
    fireEvent.keyDown(document, { key: '5' });
    fireEvent.keyDown(document, { key: '0' });
    expect(document.querySelector('[data-keypad-display]')?.textContent).toBe('250');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Amount' })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Amount'));
    fireEvent.keyDown(document, { key: '9' });
    fireEvent.keyDown(document, { key: '5' });
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(95);
  });

  it('wires AmountSelector portion and weight fields with live secondary readout', () => {
    const yogurt: FoodItem = {
      id: 'lidl-18',
      name_de: 'Joghurt',
      name_it: 'Yogurt Greco',
      name_en: 'Greek Yogurt',
      store: 'Lidl',
      category: 'dairy',
      unit: 'g',
      calories: 100,
      carbs: 4,
      protein: 10,
      fat: 2,
      fiber: 0,
      salt: 0.1,
    };
    const onChange = vi.fn();
    render(
      <>
        <AmountSelector value={150} onChange={onChange} unit="g" food={yogurt} />
        <NumericKeypadHost />
      </>,
    );

    fireEvent.click(screen.getByLabelText('Number of portions'));
    const overlay = document.querySelector('[data-numeric-keypad-overlay]') as HTMLElement;
    expect(overlay.querySelector('[data-keypad-secondary]')?.textContent).toBe('150g · 150 kcal');

    fireEvent.click(within(overlay).getByRole('button', { name: '2' }));
    expect(overlay.querySelector('[data-keypad-secondary]')?.textContent).toBe('300g · 300 kcal');

    fireEvent.click(within(overlay).getByRole('button', { name: 'Confirm' }));
    expect(onChange).toHaveBeenLastCalledWith(300);
  });

  it('applies data-kc-tone, data-kc-tone-ink, and .kc-keypad-pill without .kc-modal-banner across all 9 tones', () => {
    const cases: Array<[NumericKeypadTone, string, string]> = [
      ['intake', 'foods', 'bg-intake'],
      ['activity', 'photo', 'bg-activity'],
      ['weight', 'recipes', 'bg-weight'],
      ['carbs', 'planner', 'bg-carbs'],
      ['protein', 'meals', 'bg-protein'],
      ['fat', 'recipes', 'bg-fat'],
      ['nutrient', 'diary', 'bg-nutrient'],
      ['period', 'photo', 'bg-period'],
      ['teal', 'teal', 'bg-teal'],
    ];

    render(<NumericKeypadHost />);

    for (const [tone, expectedKcTone, expectedClassicBg] of cases) {
      act(() => {
        openNumericKeypad({
          label: `Field ${tone}`,
          unit: 'g',
          tone,
          initialValue: '42',
          formatSecondary: () => '42 kcal',
          onConfirm: vi.fn(),
        });
      });

      const overlay = document.querySelector('[data-numeric-keypad-overlay]') as HTMLElement;
      const screenEl = overlay.querySelector(`[data-kc-tone="${expectedKcTone}"]`) as HTMLElement | null;
      expect(screenEl).toBeTruthy();
      expect(screenEl?.classList.contains(expectedClassicBg)).toBe(true);
      expect(overlay.querySelector('.kc-modal-banner')).toBeNull();
      expect(screenEl?.querySelectorAll('[data-kc-tone-ink]').length).toBeGreaterThanOrEqual(2);
      const pill = overlay.querySelector('[data-keypad-secondary]') as HTMLElement | null;
      expect(pill?.classList.contains('kc-keypad-pill')).toBe(true);
    }
  });
});
