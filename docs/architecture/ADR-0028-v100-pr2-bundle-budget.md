# ADR-0028 — v0.10.0 PR-2 total-JS ceiling: 482,132 → 489,596 B

- Status: accepted (v0.10.0 PR-2; measured final production build)
- Wave: v0.10.0 global taxonomy frontend
- Deciders: repository owner; qasec review
- Related: ADR-0027, DESIGN_SPEC §7, v0.10.0 global taxonomy contract

## Context

The final production build measures 488,370 B total JavaScript gzip -9 across 86 emitted JS files. The prior total-JS ceiling is 482,132 B, so the final build is 6,238 B over it. Companion measurements remain below their existing limits:

- Entry JS: 129,922 B against the unchanged 130,000 B ceiling (78 B headroom).
- CSS: 11,184 B against the unchanged 13,000 B ceiling (1,816 B headroom).

The measured outputs include the v0.10.0 taxonomy frontend changes. The aggregate above is the observed baseline for this record; the per-chunk table below is a prior build snapshot and is not the current aggregate evidence because emitted chunk bytes can vary by build. No entry or CSS ceiling change is justified. The requested reserve is at most 1,500 B.

## Decision

Raise only the total-JS ceiling to 489,596 B: the observed 488,370 B baseline plus 1,226 B headroom. Do not raise ENTRY_MAX or CSS_MAX. Synchronize this ADR with the checker constant, its pinned unit test, and DESIGN_SPEC §7. This ADR is the sole v0.10.0 PR-2 measured bundle-budget exception.

## Prior per-chunk gzip -9 build snapshot (not the current aggregate baseline)

The aggregate baseline above is the observed measurement for this reconciliation. Emitted chunk names and byte sizes can vary by build; the table is retained only as historical context and its values do not sum to the observed 488,370 B baseline.

| Emitted JS asset | gzip bytes |
| :--- | ---: |
| index-DQ9S8fqV.js | 129,926 |
| query-forms-BhXMGlvH.js | 40,631 |
| react-vendor-R5N4WxyQ.js | 33,068 |
| MerchantProductsPage-gtZyXFH5.js | 26,190 |
| i18n-ui-Cs85tprR.js | 19,241 |
| MerchantDiscountsPage-CDl9JPjI.js | 18,402 |
| MerchantSettingsPage-CApLYMw2.js | 16,356 |
| StorefrontCartPage-CWRVWkhC.js | 10,607 |
| MerchantOrdersPage-CNA1hMdI.js | 10,087 |
| i18n-v060-BoLKsXT-.js | 7,616 |
| useMerchantFeatures-C4Npt-mj.js | 7,507 |
| MerchantProductVariantsPanel-Wm-NGBdF.js | 7,302 |
| StorefrontProductDetailPage-DH9vBM8R.js | 7,227 |
| StorefrontOrderDetailPage-Di817vCM.js | 6,670 |
| MerchantCustomersPage-D9AZxmw7.js | 6,487 |
| MerchantCampaignsPage-5O0z2X13.js | 6,360 |
| shared-icons-BE62UqaP.js | 6,121 |
| OrderPrintDialog-DU-wyunp.js | 5,921 |
| StaffSectionBody-Bfp5sbDG.js | 5,416 |
| MerchantChannelDraftsPage-DfhOD326.js | 4,708 |
| MerchantDashboardPage-8quu8BDi.js | 4,595 |
| StorefrontLayout-Gmn71-Qa.js | 4,245 |
| i18n-v080-staff-CmWOK1-1.js | 4,126 |
| StorefrontCatalogPage-Lxx_RKt3.js | 4,070 |
| QuickOrderTable-Bhxqo9IO.js | 3,668 |
| ChannelDraftSheet-B0nH_Nme.js | 3,381 |
| OrderFilterSheet-BNnTdvWl.js | 3,220 |
| channel-copy-BLJAtbCZ.js | 3,069 |
| StorefrontOrdersPage-ByIbxVKZ.js | 3,046 |
| iran-locations.dataset-DiJa4gSd.js | 2,980 |
| searchable-combobox-C5kTRJgc.js | 2,900 |
| OrderBulkStatusDialog-g4TjRlRn.js | 2,751 |
| VariantBulkBuilder-BkowPjim.js | 2,743 |
| wishlist-BCxvReBC.js | 2,677 |
| i18n-v070-variants-Cc3A84UJ.js | 2,676 |
| i18n-v030c-Buc39USZ.js | 2,665 |
| TrackingImportDialog-Dxvt7DSz.js | 2,621 |
| OnboardingPage-ALXkBP1i.js | 2,587 |
| MerchantLayout-B5ykiCt8.js | 2,556 |
| ReceiptReviewPanel-BxTzZzxc.js | 2,483 |
| dialog-Dabwtauu.js | 2,406 |
| InviteAcceptPage-W5cIO_C9.js | 2,404 |
| ProductCardV2-Bghrip0Q.js | 2,397 |
| i18n-v035a-X5T_eiHu.js | 2,355 |
| StorefrontAboutPage-DzmtBuoD.js | 2,206 |
| TaxonomyFields-Bi_Bnt5d.js | 2,190 |
| lightbox-image-BLteV81n.js | 1,967 |
| StorefrontFavoritesPage-BlKFYDEO.js | 1,831 |
| digital-DjyLa8ns.js | 1,827 |
| uploads-DxDxsBt_.js | 1,649 |
| filter-toolbar-DdR7gX1p.js | 1,615 |
| format-poxp3pTT.js | 1,325 |
| campaign-rules-BhHgH2xm.js | 1,246 |
| i18n-v100-taxonomy-DUY03Elr.js | 1,195 |
| ProductImageFrame-BctQ7mVK.js | 1,189 |
| segmented-control-DIeuQKD_.js | 1,167 |
| cart-store-DmD67PS7.js | 1,149 |
| filter-chips-Dh-el1mq.js | 1,107 |
| bottom-sheet-DzvC4FeD.js | 1,093 |
| zod-kAahWURa.js | 1,088 |
| money-input-_rvOt_iC.js | 1,044 |
| image-download-C_ag3S7Z.js | 1,013 |
| i18n-v070-merchant-a-C2buQzKn.js | 975 |
| i18n-v070-storefront-DP7TVT5L.js | 966 |
| taxonomy-api-COx7Dth3.js | 911 |
| cart-context-CDaO-2aH.js | 856 |
| VariantDigitalDeliverySheetContent-BdCBYXa1.js | 836 |
| sticky-action-bar-CQTgeohr.js | 821 |
| iran-locations-C7pXpXQx.js | 739 |
| pagination-BhsDnKAp.js | 635 |
| confirm-dialog-DCIbvE5g.js | 616 |
| merchant-state-CgGYjAcd.js | 611 |
| category-tree-CaMf_t7A.js | 582 |
| status-badge-Bmlgs533.js | 565 |
| request-CUbteXGY.js | 558 |
| status-icon-CO0gWd4i.js | 528 |
| select-CeaBHGwE.js | 513 |
| payment-badge-DSRr-rgO.js | 459 |
| switch-D7TAuWHE.js | 457 |
| textarea-BqtMRoEK.js | 402 |
| FavoriteWebSheet-BoLklDeU.js | 395 |
| refinement-messages-sdIvG9Dg.js | 378 |
| idempotency-key-Gi6oezbF.js | 350 |
| sticky-form-footer-8FWjxns8.js | 325 |
| order-ops-copy-BkRq79Jt.js | 260 |
| coupon-code-zUjxrye8.js | 180 |

## Alternatives considered

1. Keep 482,132 B and cut or optimize scope. This remains the preferred response to growth in general, but the observed baseline is 6,238 B over the existing ceiling and this authorization is limited to the measured PR-2 tree.
2. Add more than 1,500 B headroom. Rejected; the requested maximum reserve is 1,500 B. The observed baseline leaves 1,226 B headroom under the frozen ceiling.
3. Raise entry or CSS ceilings. Rejected: measured entry and CSS remain below their unchanged limits; their near-boundary status is not permission to widen them.

## Consequences and limits

- `frontend/scripts/check-bundle-budget.mjs`, `frontend/src/test/bundle-budget.test.ts`, and `docs/ui-reference/DESIGN_SPEC.md` record the same 488,370 B observed measurement and 489,596 B ceiling. Entry measures 129,922 B against the unchanged 130,000 B ceiling; CSS measures 11,184 B against the unchanged 13,000 B ceiling.
- This is a measured, wave-specific exception only. No implementation, protected contract, `AGENTS.md`, or `STATUS.md` changes are authorized by this ADR.
- Future budget changes require a final measured build and a separately reviewed, synchronized ADR, checker, pinned test, and Design Spec update.
