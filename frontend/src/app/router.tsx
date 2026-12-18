import { lazy } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import { AuthPage } from '@/features/auth/AuthPage';
import { RequirePermission } from '@/features/auth/RequirePermission';
import { EntryRedirect } from './EntryRedirect';
import { LazyRoute } from './LazyRoute';
import { TmaOnlyGate } from './TmaOnlyGate';

/**
 * v0.6.0-f1b — `/onboarding` is a one-time post-auth screen, not the boot path
 * (that is `EntryRedirect` → `/auth` or the shop), so it pays the same lazy chunk
 * as every other page. Reclaiming its ~2.4 kB gzip is what keeps the new
 * favourites route (`/s/:shopSlug/favorites`) inside the immovable 130,000 B
 * entry ceiling with headroom to spare. AuthPage stays eager: it is the screen a
 * cold, signed-out visitor lands on.
 */
const OnboardingPage = lazy(() =>
  import('@/features/auth/OnboardingPage').then((m) => ({ default: m.OnboardingPage })),
);

const MerchantLayout = lazy(() =>
  import('@/features/merchant/MerchantLayout').then((m) => ({ default: m.MerchantLayout })),
);

/**
 * v0.8.0 §5.3 — the invitee plane is its own lazy chunk, mounted beside (never
 * inside) the merchant subtree: an invitee is not a merchant, so the route sits
 * outside `TmaOnlyGate` and outside `MerchantLayout`, which would both redirect
 * him to a merchant destination he does not own yet (D13, §7.4).
 */
const InviteAcceptPage = lazy(() => import('@/features/staff/InviteAcceptPage'));
const MerchantDashboardPage = lazy(() =>
  import('@/features/merchant/MerchantDashboardPage').then((m) => ({
    default: m.MerchantDashboardPage,
  })),
);
const MerchantProductsPage = lazy(() =>
  import('@/features/merchant/MerchantProductsPage').then((m) => ({
    default: m.MerchantProductsPage,
  })),
);
const MerchantOrdersPage = lazy(() =>
  import('@/features/merchant/MerchantOrdersPage').then((m) => ({
    default: m.MerchantOrdersPage,
  })),
);
const MerchantCustomersPage = lazy(() =>
  import('@/features/merchant/MerchantCustomersPage').then((m) => ({
    default: m.MerchantCustomersPage,
  })),
);
const MerchantSettingsPage = lazy(() =>
  import('@/features/merchant/MerchantSettingsPage').then((m) => ({
    default: m.MerchantSettingsPage,
  })),
);
const MerchantDiscountsPage = lazy(() =>
  import('@/features/merchant/MerchantDiscountsPage').then((m) => ({
    default: m.MerchantDiscountsPage,
  })),
);

const MerchantCampaignsPage = lazy(() =>
  import('@/features/merchant/MerchantCampaignsPage').then((m) => ({
    default: m.MerchantCampaignsPage,
  })),
);

const MerchantChannelDraftsPage = lazy(() =>
  import('@/features/merchant/MerchantChannelDraftsPage').then((m) => ({
    default: m.MerchantChannelDraftsPage,
  })),
);

const StorefrontLayout = lazy(() =>
  import('@/features/storefront/StorefrontLayout').then((m) => ({ default: m.StorefrontLayout })),
);
const StorefrontCatalogPage = lazy(() =>
  import('@/features/storefront/StorefrontCatalogPage').then((m) => ({
    default: m.StorefrontCatalogPage,
  })),
);
const StorefrontProductDetailPage = lazy(() =>
  import('@/features/storefront/StorefrontProductDetailPage').then((m) => ({
    default: m.StorefrontProductDetailPage,
  })),
);
const StorefrontCartPage = lazy(() =>
  import('@/features/storefront/StorefrontCartPage').then((m) => ({
    default: m.StorefrontCartPage,
  })),
);
const StorefrontOrdersPage = lazy(() =>
  import('@/features/storefront/StorefrontOrdersPage').then((m) => ({
    default: m.StorefrontOrdersPage,
  })),
);
const StorefrontOrderDetailPage = lazy(() =>
  import('@/features/storefront/StorefrontOrderDetailPage').then((m) => ({
    default: m.StorefrontOrderDetailPage,
  })),
);
const StorefrontAboutPage = lazy(() =>
  import('@/features/storefront/StorefrontAboutPage').then((m) => ({
    default: m.StorefrontAboutPage,
  })),
);
const StorefrontFavoritesPage = lazy(() =>
  import('@/features/storefront/StorefrontFavoritesPage').then((m) => ({
    default: m.StorefrontFavoritesPage,
  })),
);

export const router = createBrowserRouter([
  { path: '/', element: <EntryRedirect /> },
  { path: '/auth', element: <AuthPage /> },
  { path: '/onboarding', element: <LazyRoute><OnboardingPage /></LazyRoute> },
  {
    // v0.8.0 §5.3 — outside the TmaOnlyGate-wrapped /merchant subtree and outside
    // MerchantLayout: an invitee lands with `tenants: []`, and the shell's
    // `activeTenant` redirect would throw him out of the flow (§5.2 step 3).
    path: '/invite/:token',
    element: (
      <LazyRoute>
        <InviteAcceptPage />
      </LazyRoute>
    ),
  },
  {
    path: '/merchant',
    element: (
      <TmaOnlyGate>
        <LazyRoute>
          <MerchantLayout />
        </LazyRoute>
      </TmaOnlyGate>
    ),
    children: [
      {
        index: true,
        element: (
          <LazyRoute>
            <MerchantDashboardPage />
          </LazyRoute>
        ),
      },
      {
        path: 'products',
        element: (
          <LazyRoute>
            <RequirePermission code="products.read">
              <MerchantProductsPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
      {
        path: 'orders',
        element: (
          <LazyRoute>
            <RequirePermission code="orders.read">
              <MerchantOrdersPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
      {
        path: 'customers',
        element: (
          <LazyRoute>
            <RequirePermission code="customers.read">
              <MerchantCustomersPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
      {
        path: 'channel/drafts',
        element: (
          <LazyRoute>
            <RequirePermission code="channel.post">
              <MerchantChannelDraftsPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
      {
        path: 'settings',
        element: (
          <LazyRoute>
            <MerchantSettingsPage />
          </LazyRoute>
        ),
      },
      {
        path: 'discounts',
        element: (
          <LazyRoute>
            <RequirePermission code="discounts.manage">
              <MerchantDiscountsPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
      {
        // v0.6.0-f2b — reached from the customers page, not from the bottom nav:
        // the merchant shell keeps its five tabs (§11.1).
        path: 'campaigns',
        element: (
          <LazyRoute>
            <RequirePermission code="campaigns.manage">
              <MerchantCampaignsPage />
            </RequirePermission>
          </LazyRoute>
        ),
      },
    ],
  },
  {
    path: '/s/:shopSlug',
    element: (
      <TmaOnlyGate>
        <LazyRoute>
          <StorefrontLayout />
        </LazyRoute>
      </TmaOnlyGate>
    ),
    children: [
      {
        index: true,
        element: (
          <LazyRoute>
            <StorefrontCatalogPage />
          </LazyRoute>
        ),
      },
      {
        path: 'products/:productId',
        element: (
          <LazyRoute>
            <StorefrontProductDetailPage />
          </LazyRoute>
        ),
      },
      {
        path: 'cart',
        element: (
          <LazyRoute>
            <StorefrontCartPage />
          </LazyRoute>
        ),
      },
      {
        path: 'orders',
        element: (
          <LazyRoute>
            <StorefrontOrdersPage />
          </LazyRoute>
        ),
      },
      {
        path: 'orders/:orderId',
        element: (
          <LazyRoute>
            <StorefrontOrderDetailPage />
          </LazyRoute>
        ),
      },
      {
        path: 'favorites',
        element: (
          <LazyRoute>
            <StorefrontFavoritesPage />
          </LazyRoute>
        ),
      },
      {
        path: 'about',
        element: (
          <LazyRoute>
            <StorefrontAboutPage />
          </LazyRoute>
        ),
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);
