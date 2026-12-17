import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/context/AppContext', () => ({
  useSettings: () => ({ t: { common: { close: 'Close', back: 'Back' } } }),
}));

import { Modal } from '../src/components/common/Modal';
import { PageSwiper } from '../src/components/common/PageSwiper';
import type { ActiveTab } from '../src/types';

function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number, timeStamp: number) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(event, {
    isPrimary: { value: true },
    button: { value: 0 },
    pointerId: { value: 1 },
    clientX: { value: x },
    clientY: { value: y },
    timeStamp: { value: timeStamp },
  });
  return event;
}

describe('swipe sensitivity', () => {
  const origInnerWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    Element.prototype.setPointerCapture = vi.fn();
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
    vi.restoreAllMocks();
  });

  it('PageSwiper switches page on a short drag (42 px) and a light flick (20 px)', () => {
    const onChange = vi.fn();
    const tabs: ActiveTab[] = ['today', 'prebuilt', 'history'];
    const { container } = render(
      <main>
        <PageSwiper tabs={tabs} activeTab="today" onChange={onChange} renderTab={(tab) => <div>{tab}</div>} />
      </main>,
    );
    const main = container.querySelector('main')!;
    const viewport = container.querySelector('[data-page-viewport]') as HTMLElement;
    Object.defineProperty(viewport, 'clientWidth', { value: 390, configurable: true });
    const page = container.querySelector('[data-journal-page="today"]')!;

    // Short slow drag of 42 px (> 10% of 390 = 39 px)
    page.dispatchEvent(pointer('pointerdown', 200, 300, 100));
    window.dispatchEvent(pointer('pointermove', 170, 300, 400));
    window.dispatchEvent(pointer('pointermove', 158, 300, 700));
    window.dispatchEvent(pointer('pointerup', 158, 300, 720));
    expect(onChange).toHaveBeenCalledWith('prebuilt');

    onChange.mockClear();

    // Light flick of 20 px in 90 ms (~0.22 px/ms > 0.15 px/ms)
    page.dispatchEvent(pointer('pointerdown', 200, 300, 1000));
    window.dispatchEvent(pointer('pointermove', 180, 300, 1080));
    window.dispatchEvent(pointer('pointerup', 180, 300, 1090));
    expect(onChange).toHaveBeenCalledWith('prebuilt');

    // Tiny jitter (3 px) does not switch page
    onChange.mockClear();
    main.dispatchEvent(pointer('pointerdown', 200, 300, 2000));
    window.dispatchEvent(pointer('pointermove', 197, 300, 2020));
    window.dispatchEvent(pointer('pointerup', 197, 300, 2030));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('PageSwiper swipes back from the food catalogue on a short drag (42 px)', () => {
    const onSwipeBack = vi.fn();
    const tabs: ActiveTab[] = ['today', 'prebuilt', 'history'];
    const { container } = render(
      <main>
        <PageSwiper tabs={tabs} activeTab="database" onChange={() => {}} onSwipeBack={onSwipeBack} renderTab={(tab) => <div>{tab}</div>} />
      </main>,
    );
    const viewport = container.querySelector('[data-page-viewport]') as HTMLElement;
    Object.defineProperty(viewport, 'clientWidth', { value: 390, configurable: true });
    const page = container.querySelector('[data-journal-page="database"]')!;

    page.dispatchEvent(pointer('pointerdown', 100, 300, 100));
    window.dispatchEvent(pointer('pointermove', 142, 300, 500));
    window.dispatchEvent(pointer('pointerup', 142, 300, 520));
    expect(onSwipeBack).toHaveBeenCalledTimes(1);
  });

  it('Modal dismisses on a short drag (40 px) and a single-move light flick (10 px)', () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose} title="Test modal">
        <p>Body</p>
      </Modal>,
    );
    const handle = document.querySelector('[data-sheet-handle]') as HTMLElement;

    // Short slow pull of 40 px (> 38 px)
    fireEvent(handle, pointer('pointerdown', 200, 100, 100));
    fireEvent(handle, pointer('pointermove', 200, 140, 600));
    fireEvent(handle, pointer('pointerup', 200, 140, 620));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-render fresh modal for flick test
    cleanup();
    const onCloseFlick = vi.fn();
    render(
      <Modal isOpen onClose={onCloseFlick} title="Test modal">
        <p>Body</p>
      </Modal>,
    );
    const handle2 = document.querySelector('[data-sheet-handle]') as HTMLElement;

    // Single-move light flick of 10 px in 45 ms (~0.22 px/ms > 0.18 px/ms)
    fireEvent(handle2, pointer('pointerdown', 200, 100, 100));
    fireEvent(handle2, pointer('pointermove', 200, 110, 140));
    fireEvent(handle2, pointer('pointerup', 200, 110, 145));
    expect(onCloseFlick).toHaveBeenCalledTimes(1);
  });
});
