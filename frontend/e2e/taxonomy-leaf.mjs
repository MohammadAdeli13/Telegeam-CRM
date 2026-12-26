// v0.11.0 PR-3: POST /api/v1/merchant/products now requires `globalCategoryId` (422
// `global_category_required` when omitted). Fixtures that only need a generic product resolve the
// seeded `other-products` catch-all leaf through the public taxonomy endpoints first.
export async function resolveOtherProductsLeafId(baseUrl, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const listResponse = await fetch(`${baseUrl}/api/v1/taxonomy/leaves?search=`, { headers });
  if (!listResponse.ok) {
    throw new Error(`GET /api/v1/taxonomy/leaves -> ${listResponse.status}`);
  }
  const leaves = await listResponse.json();
  const leaf = leaves.find((entry) => entry.slug === 'other-products') ?? leaves[0];
  if (!leaf?.slug) throw new Error('No seeded taxonomy leaf available for fixture seeding');
  const detailResponse = await fetch(`${baseUrl}/api/v1/taxonomy/leaves/${encodeURIComponent(leaf.slug)}`, { headers });
  if (!detailResponse.ok) {
    throw new Error(`GET /api/v1/taxonomy/leaves/${leaf.slug} -> ${detailResponse.status}`);
  }
  const detail = await detailResponse.json();
  if (!detail?.id) throw new Error(`Taxonomy leaf ${leaf.slug} has no id`);
  return detail.id;
}
