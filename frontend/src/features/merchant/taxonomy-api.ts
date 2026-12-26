import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n-v100-taxonomy';
import type { components } from '@/types/api';

export type TaxonomyTreeNode = components['schemas']['TaxonomyTreeNodeDto'];
export type TaxonomyNode = components['schemas']['TaxonomyNodeDto'];
export type TaxonomyChild = components['schemas']['TaxonomyChildDto'];
export type TaxonomyLeaf = components['schemas']['LeafDetailDto'];
export type TaxonomyLeafSearchItem = components['schemas']['LeafSearchItemDto'];
export type TaxonomyAttribute = components['schemas']['LeafAttributeDto'];
export type StructuredValue = components['schemas']['StructuredAttributeValueInputDto'];
export type UsedCategory = components['schemas']['MerchantUsedCategoryDto'];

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

export async function getTaxonomyChildren(key: string): Promise<TaxonomyChild[]> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/categories/{key}/children', { params: { path: { key } } });
  if (error || !data) throw error ?? new Error('taxonomy_children_unavailable');
  return data;
}

export async function getTaxonomyLeaf(slug: string): Promise<TaxonomyLeaf> {
  const { data, error } = await apiClient.GET('/api/v1/taxonomy/leaves/{slug}', { params: { path: { slug } } });
  if (error || !data) throw error ?? new Error('taxonomy_leaf_unavailable');
  return data;
}

export function useTaxonomyLeaf(slug: string | null) {
  return useQuery({ queryKey: taxonomyKeys.leaf(slug ?? ''), queryFn: () => getTaxonomyLeaf(slug ?? ''), enabled: Boolean(slug), staleTime: 5 * 60_000 });
}

/** Tenant-scoped: the shop's populated global categories, already ordered by the API. */
export function usedCategoryKeys(tenantKey: string) {
  return ['merchant', tenantKey, 'taxonomy', 'used-categories'] as const;
}

export async function getUsedCategories(): Promise<UsedCategory[]> {
  const { data, error } = await apiClient.GET('/api/v1/merchant/taxonomy/used-categories');
  if (error || !data) throw error ?? new Error('used_categories_unavailable');
  return data.categories;
}

export function useUsedCategories(tenantKey: string, enabled = true) {
  return useQuery({
    queryKey: usedCategoryKeys(tenantKey),
    queryFn: getUsedCategories,
    enabled,
    staleTime: 30_000,
  });
}
