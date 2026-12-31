// @vitest-environment jsdom
import React from 'react';
import { renderToString } from 'react-dom/server';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DataTable } from './DataTable';
import { UIStateContext } from '../ui-reflection/UIStateContext';
import { ReflectionParentProvider } from '../ui-reflection/ReflectionParentContext';

vi.mock('../lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const rows = ['Z', 'A', 'Y', 'B'].map((name) => ({ person: { name } }));
const columns = [
  {
    title: 'Name',
    dataIndex: 'person.name',
    render: (name: string, _row: (typeof rows)[number], index: number) => name + ' at ' + index,
  },
];

it('preserves source indices, visible rows and fallback IDs on local and server pages', () => {
  const onVisibleRowsChange = vi.fn();
  const props = { id: 'people', data: rows, columns, currentPage: 2, pageSize: 2, onVisibleRowsChange };
  const view = render(<DataTable {...props} />);
  const cells = () => Array.from(view.container.querySelectorAll('tbody td'), (td) => td.textContent);
  expect(cells()).toEqual(['Y at 2', 'B at 3']);
  expect(view.container.querySelector('tbody td')?.getAttribute('data-automation-id')).toBe(
    'people-cell-2-person.name',
  );
  expect(onVisibleRowsChange).toHaveBeenLastCalledWith(rows.slice(2));

  view.rerender(<DataTable {...props} manualSorting sortBy="person.name" data={rows.slice(2)} totalItems={4} />);
  expect(cells()).toEqual(['Y at 0', 'B at 1']);
  expect(onVisibleRowsChange).toHaveBeenLastCalledWith(rows.slice(2));
});

it('preserves source indices through a local sort and page slice', () => {
  const view = render(
    <DataTable
      data={rows}
      columns={columns}
      pageSize={2}
      currentPage={2}
      initialSorting={[{ id: 'person.name', desc: false }]}
    />,
  );
  expect(view.getByText('Y at 2')).toBeTruthy();
  expect(view.getByText('Z at 0')).toBeTruthy();
});

it('hydrates the existing server cells and registers their text and parent in the browser', () => {
  const context = {
    registerComponent: vi.fn(),
    unregisterComponent: vi.fn(),
    updateComponent: vi.fn(),
    flushUIState: vi.fn(),
  };
  const table = (
    <UIStateContext.Provider value={context}>
      <ReflectionParentProvider value="card">
        <DataTable id="people" data={rows} columns={columns} />
      </ReflectionParentProvider>
    </UIStateContext.Provider>
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    vi.stubGlobal('window', undefined);
    container.innerHTML = renderToString(table);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(context.registerComponent).not.toHaveBeenCalled();
  const cell = container.querySelector('td');
  expect(cell).toBeTruthy();
  const view = render(table, { container, hydrate: true });
  expect(container.querySelector('td')).toBe(cell);
  expect(context.registerComponent).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'people-cell-0-person.name',
      type: 'text',
      text: 'Z at 0',
      parentId: 'card',
    }),
  );
  view.unmount();
  expect(context.unregisterComponent).toHaveBeenCalledWith('people-cell-0-person.name');
});
