import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { moveRow, useRowReorder } from '@/shared/lib/use-row-reorder';

function ReorderFixture({ onOrder }: { onOrder: (rows: string[]) => void }) {
  const [rows, setRows] = useState(['first', 'second', 'third']);
  const reorder = useRowReorder({ count: rows.length, onMove: (from, to) => setRows((current) => moveRow(current, from, to)) });
  onOrder(rows);
  return (
    <div ref={reorder.containerRef}>
      {rows.map((row, index) => (
        <div key={row} data-reorder-row data-testid={`row-${row}`}>
          <button type="button" aria-label={`Move ${row}`} {...reorder.getHandleProps(index)} />
        </div>
      ))}
    </div>
  );
}

function setRowBounds(element: HTMLElement, top: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 20, height: 20, left: 0, right: 20, width: 20, x: 0, y: top, toJSON: () => ({}) });
}

describe('useRowReorder', () => {
  it.each(['mouse', 'touch'])('moves rows through %s pointer events and keeps the rendered and stored order aligned', (pointerType) => {
    const orders: string[][] = [];
    render(<ReorderFixture onOrder={(rows) => orders.push(rows)} />);
    const handle = screen.getByRole('button', { name: 'Move first' });
    Object.defineProperty(handle, 'setPointerCapture', { configurable: true, value: vi.fn() });
    Object.defineProperty(handle, 'releasePointerCapture', { configurable: true, value: vi.fn() });
    setRowBounds(screen.getByTestId('row-first'), 0);
    setRowBounds(screen.getByTestId('row-second'), 20);
    setRowBounds(screen.getByTestId('row-third'), 40);

    const pointer = (type: string, clientY: number, button = 0) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button });
      Object.defineProperty(event, 'isPrimary', { value: true });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      handle.dispatchEvent(event);
    };
    act(() => {
      pointer('pointerdown', 0);
      pointer('pointermove', 25);
    });

    expect(orders.at(-1)).toEqual(['second', 'first', 'third']);
    expect(screen.getByTestId('row-second').nextElementSibling).toBe(screen.getByTestId('row-first'));
    expect(handle.style.touchAction).toBe('none');
    act(() => pointer('pointerup', 0));
  });

  it('does not start a drag for a secondary mouse button', () => {
    const orders: string[][] = [];
    render(<ReorderFixture onOrder={(rows) => orders.push(rows)} />);
    const handle = screen.getByRole('button', { name: 'Move first' });
    setRowBounds(screen.getByTestId('row-first'), 0);
    setRowBounds(screen.getByTestId('row-second'), 20);
    setRowBounds(screen.getByTestId('row-third'), 40);
    const pointer = (type: string, clientY: number, button: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button });
      Object.defineProperty(event, 'isPrimary', { value: true });
      handle.dispatchEvent(event);
    };
    act(() => {
      pointer('pointerdown', 0, 2);
      pointer('pointermove', 50, 0);
    });
    expect(orders.at(-1)).toEqual(['first', 'second', 'third']);
  });
});
