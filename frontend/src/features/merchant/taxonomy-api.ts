import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n-v100-taxonomy';
import type { components } from '@/types/api';

const encoder = new TextEncoder();
let taxonomyNamespacePromise: Promise<Uint8Array> | undefined;

async function uuidV5(namespace: Uint8Array, name: string): Promise<string> {
  const nameBytes = encoder.encode(name);
  const input = new Uint8Array(namespace.length + nameBytes.length);
  input.set(namespace);
  input.set(nameBytes, namespace.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input));
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function globalCategoryIdFromSlug(slug: string): Promise<string> {
  taxonomyNamespacePromise ??= uuidV5(new Uint8Array(16), 'telegram-crm:global-taxonomy').then((value) => {
    const hex = value.replaceAll('-', '');
    return Uint8Array.from(hex.match(/.{2}/g) ?? [], (part) => Number.parseInt(part, 16));
  });
  return uuidV5(await taxonomyNamespacePromise, `category:${slug}`);
}

export type TaxonomyTreeNode = components['schemas']['TaxonomyTreeNodeDto'];
export type TaxonomyNode = components['schemas']['TaxonomyNodeDto'];
export type TaxonomyLeaf = components['schemas']['LeafDetailDto'];
export type TaxonomyLeafSearchItem = components['schemas']['LeafSearchItemDto'];
export type TaxonomyAttribute = components['schemas']['LeafAttributeDto'];
export type StructuredValue = components['schemas']['StructuredAttributeValueInputDto'];

export const taxonomyKeys = {
  tree: ['global-taxonomy', 'tree'] as const,
  leaves: (search: string) => ['global-taxonomy', 'leaves', search] as const,
  leaf: (slug: string) => ['global-taxonomy', 'leaf', slug] as const,
};

export async function getTaxonomyTree(): Promise<TaxonomyTreeNode[]> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/tree', {});
  if (error || !data) throw error ?? new Error('taxonomy_tree_unavailable');
  return data;
}

export async function searchTaxonomyLeaves(search: string): Promise<TaxonomyLeafSearchItem[]> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/leaves', { params: { query: { search } } });
  if (error || !data) throw error ?? new Error('taxonomy_search_unavailable');
  return data;
}

export async function getTaxonomyChildren(key: string): Promise<TaxonomyNode[]> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/categories/{key}/children', { params: { path: { key } } });
  if (error || !data) throw error ?? new Error('taxonomy_children_unavailable');
  return data;
}

export async function getTaxonomyLeaf(slug: string): Promise<TaxonomyLeaf> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/leaves/{slug}', { params: { path: { slug } } });
  if (error || !data) throw error ?? new Error('taxonomy_leaf_unavailable');
  return data;
}

export function useTaxonomyTree(enabled: boolean) {
  return useQuery({ queryKey: taxonomyKeys.tree, queryFn: getTaxonomyTree, enabled, staleTime: 5 * 60_000 });
}

export function useTaxonomySearch(search: string, enabled: boolean) {
  return useQuery({ queryKey: taxonomyKeys.leaves(search), queryFn: () => searchTaxonomyLeaves(search), enabled, staleTime: 60_000 });
}

export function useTaxonomyLeaf(slug: string | null) {
  return useQuery({ queryKey: taxonomyKeys.leaf(slug ?? ''), queryFn: () => getTaxonomyLeaf(slug ?? ''), enabled: Boolean(slug), staleTime: 5 * 60_000 });
}
