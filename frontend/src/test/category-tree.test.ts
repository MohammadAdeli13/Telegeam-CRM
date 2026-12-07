import { describe, expect, it } from 'vitest';
import {
  buildCategoryTree,
  categorySubtreeIds,
  flattenCategories,
  flattenCategoryTree,
} from '@/shared/lib/category-tree';

interface Row {
  id: string;
  name: string;
  parentCategoryId?: string | null;
  sortOrder?: number;
}

const rows: Row[] = [
  { id: 'root-b', name: 'پوشاک', sortOrder: 2 },
  { id: 'root-a', name: 'خانه', sortOrder: 1 },
  { id: 'child-a1', name: 'کفش', parentCategoryId: 'root-a', sortOrder: 1 },
  { id: 'child-a2', name: 'لیوان', parentCategoryId: 'root-a', sortOrder: 0 },
  { id: 'grand', name: 'کتانی', parentCategoryId: 'child-a1', sortOrder: 0 },
  // Orphan: its parent is not in the loaded page.
  { id: 'orphan', name: 'آرشیو', parentCategoryId: 'missing-parent', sortOrder: 3 },
];

describe('category-tree', () => {
  it('nests children under their parent, sorts siblings by sortOrder then name', () => {
    const tree = buildCategoryTree(rows);
    expect(tree.map((node) => node.category.id)).toEqual(['root-a', 'root-b', 'orphan']);

    const rootA = tree[0]!;
    expect(rootA.depth).toBe(0);
    expect(rootA.children.map((node) => node.category.id)).toEqual(['child-a2', 'child-a1']);
    expect(rootA.children[1]!.children.map((node) => node.category.id)).toEqual(['grand']);
    expect(rootA.children[1]!.children[0]!.depth).toBe(2);
  });

  it('promotes a category whose parent is absent to a root instead of hiding it', () => {
    const tree = buildCategoryTree(rows);
    const orphan = tree.find((node) => node.category.id === 'orphan');
    expect(orphan).toBeDefined();
    expect(orphan!.depth).toBe(0);
  });

  it('flattens depth-first in paint order with each row depth', () => {
    const flat = flattenCategories(rows);
    expect(flat.map((row) => `${row.depth}:${row.category.id}`)).toEqual([
      '0:root-a',
      '1:child-a2',
      '1:child-a1',
      '2:grand',
      '0:root-b',
      '0:orphan',
    ]);
  });

  it('returns a flat list for an empty catalogue and never recurses on a self-parent', () => {
    expect(flattenCategories([])).toEqual([]);
    const selfParent: Row[] = [{ id: 'loop', name: 'خود', parentCategoryId: 'loop' }];
    expect(flattenCategories(selfParent).map((row) => row.category.id)).toEqual(['loop']);
  });

  it('collects the root plus every descendant id and stops at the subtree', () => {
    const ids = categorySubtreeIds(rows, 'root-a');
    expect([...ids].sort()).toEqual(['child-a1', 'child-a2', 'grand', 'root-a']);
    expect(ids.has('root-b')).toBe(false);
    expect([...categorySubtreeIds(rows, 'grand')]).toEqual(['grand']);
  });

  it('flattenCategoryTree accepts an already-built tree', () => {
    const flat = flattenCategoryTree(buildCategoryTree(rows));
    expect(flat).toHaveLength(rows.length);
  });
});
