/**
 * Category-tree helpers shared by the merchant panel and the storefront.
 *
 * The API returns categories as a flat list whose rows carry `parentCategoryId` (max depth 3:
 * root → child → grandchild). Building the tree on the client keeps the server contract flat and
 * lets both surfaces agree on the two rules that matter:
 *
 *  1. a category whose parent is absent from the loaded list renders as a root (the "orphan rule" —
 *     hiding it would orphan its products);
 *  2. siblings are ordered by `sortOrder`, then by name, so both surfaces paint the same order.
 *
 * These functions are pure and take the minimum structural shape, so tests can drive them without a
 * generated-API DTO.
 */

export interface CategoryLike {
  id: string;
  name: string;
  parentCategoryId?: string | null;
  /** The generated DTO types decimals as `string | number`; both are accepted here. */
  sortOrder?: number | string | null;
}

export interface CategoryTreeNode<T extends CategoryLike> {
  category: T;
  /** 0 for a root, 1 for a child, 2 for a grandchild. */
  depth: number;
  children: CategoryTreeNode<T>[];
}

/** `sortOrder` arrives as a decimal string on the wire; a missing or malformed one sorts first. */
function sortOrderOf(category: CategoryLike): number {
  const parsed =
    typeof category.sortOrder === 'string' ? Number(category.sortOrder) : category.sortOrder;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}

function compareCategories(a: CategoryLike, b: CategoryLike): number {
  const orderA = sortOrderOf(a);
  const orderB = sortOrderOf(b);
  if (orderA !== orderB) return orderA - orderB;
  return a.name.localeCompare(b.name, 'fa');
}

/**
 * Roots first, each with its descendants nested. A row whose parent id is not in `categories`
 * (inactive parent, or a page that did not load it) is promoted to a root instead of disappearing.
 */
export function buildCategoryTree<T extends CategoryLike>(categories: readonly T[]): CategoryTreeNode<T>[] {
  const byId = new Map<string, T>();
  for (const category of categories) byId.set(category.id, category);

  const nodes = new Map<string, CategoryTreeNode<T>>();
  for (const category of categories) {
    nodes.set(category.id, { category, depth: 0, children: [] });
  }

  const roots: CategoryTreeNode<T>[] = [];
  for (const category of categories) {
    const node = nodes.get(category.id)!;
    const parentId = category.parentCategoryId ?? null;
    const parent = parentId !== null ? nodes.get(parentId) : undefined;
    if (parent && parentId !== category.id) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Depth is assigned on the way down from each root; cycle members are never reachable from a
  // root, and the server refuses cycles, so the walk cannot loop.
  const assign = (list: CategoryTreeNode<T>[], depth: number) => {
    for (const node of list) {
      node.depth = depth;
      assign(node.children, depth + 1);
    }
  };
  assign(roots, 0);

  const sort = (list: CategoryTreeNode<T>[]) => {
    list.sort((a, b) => compareCategories(a.category, b.category));
    for (const node of list) sort(node.children);
  };
  sort(roots);

  return roots;
}

/** Depth-first flattening in paint order, with each row's depth (`0` = root). */
export function flattenCategoryTree<T extends CategoryLike>(
  tree: readonly CategoryTreeNode<T>[],
): Array<{ category: T; depth: number }> {
  const rows: Array<{ category: T; depth: number }> = [];
  const walk = (list: readonly CategoryTreeNode<T>[]) => {
    for (const node of list) {
      rows.push({ category: node.category, depth: node.depth });
      walk(node.children);
    }
  };
  walk(tree);
  return rows;
}

/** Flat, depth-ordered list straight from the API shape — the shape both surfaces render. */
export function flattenCategories<T extends CategoryLike>(
  categories: readonly T[],
): Array<{ category: T; depth: number }> {
  return flattenCategoryTree(buildCategoryTree(categories));
}

/** The id plus every descendant id (bounded by the data, not by a recursion cap). */
export function categorySubtreeIds<T extends CategoryLike>(
  categories: readonly T[],
  rootId: string,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const category of categories) {
    const parentId = category.parentCategoryId ?? null;
    if (parentId === null || parentId === category.id) continue;
    const list = children.get(parentId);
    if (list) list.push(category.id);
    else children.set(parentId, [category.id]);
  }

  const ids = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const next = children.get(queue.shift()!);
    if (!next) continue;
    for (const id of next) {
      if (ids.has(id)) continue;
      ids.add(id);
      queue.push(id);
    }
  }
  return ids;
}
