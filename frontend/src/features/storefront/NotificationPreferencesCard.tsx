// v0.6.0 F2b copy rides the lazy `i18n-v060` bundle (ADR-0019 §11.1); the
// storefront layout already loads it, so this card adds no new resource file.
import '@/shared/lib/i18n-v060';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getNotificationPreferences,
  updateNotificationPreferences,
  type NotificationPreferencesDto,
} from '@/shared/api/notification-preferences';
import { isInsideTelegram, triggerHaptic } from '@/shared/lib/telegram';
import { Card } from '@/shared/ui/card';
import { Switch } from '@/shared/ui/switch';

/**
 * v0.6.0 F2b — the buyer's opt-out switch (§5.3/§5.5).
 *
 * Lives on the orders page because that is where a buyer already thinks about the
 * messages a shop sends. Three behaviours are deliberate:
 *  - **Optimistic, then honest.** The switch flips immediately (a 2-tap switch that
 *    waits for a round trip feels broken on mobile data) and rolls back to the
 *    server value if the PATCH fails, with the failure announced via `role="alert"`.
 *  - **The server flag is an opt-OUT.** `marketingOptOut === false` means “receive”.
 *    The switch's accessible name is the receive sentence, so the announced state
 *    matches what the buyer sees, never the inverted wire field.
 *  - **Order messages are explicit.** The description says transactional messages
 *    always arrive, so nobody turns this off expecting to silence order updates.
 */
export function NotificationPreferencesCard({ shopSlug }: { shopSlug: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const switchId = useId();
  const queryKey = ['storefront', shopSlug, 'notification-preferences'];
  /**
   * ADR-0015 §4 — a browser visitor of a public-web catalogue has no Telegram
   * identity, so this preference does not exist for them: the card renders nothing
   * and the query stays disabled, which means zero requests, not a 401 in the
   * console.
   */
  const insideTelegram = isInsideTelegram();

  const preferencesQuery = useQuery({
    queryKey,
    queryFn: async (): Promise<NotificationPreferencesDto> => {
      const result = await getNotificationPreferences(shopSlug);
      if (result.error || !result.data) {
        throw result.error ?? { code: 'notification_preferences_failed' };
      }
      return result.data;
    },
    enabled: insideTelegram,
    staleTime: 60_000,
  });

  const mutation = useMutation({
    mutationFn: async (marketingOptOut: boolean): Promise<NotificationPreferencesDto> => {
      const result = await updateNotificationPreferences(shopSlug, { marketingOptOut });
      if (result.error || !result.data) {
        throw result.error ?? { code: 'notification_preferences_failed' };
      }
      return result.data;
    },
    onMutate: async (marketingOptOut: boolean) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<NotificationPreferencesDto>(queryKey);
      queryClient.setQueryData<NotificationPreferencesDto>(queryKey, { marketingOptOut });
      return { previous };
    },
    onError: (_error, _next, context) => {
      if (context?.previous) {
        queryClient.setQueryData<NotificationPreferencesDto>(queryKey, context.previous);
      }
      triggerHaptic('error');
    },
    onSuccess: (data) => {
      queryClient.setQueryData<NotificationPreferencesDto>(queryKey, data);
      triggerHaptic('success');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const preferences = preferencesQuery.data;
  /** `setQueryData` in `onMutate` writes through the same observer, so this is the
   *  optimistic value until the PATCH lands (or rolls back). */
  const receiveMessages = preferences ? !preferences.marketingOptOut : false;
  const disabled = preferencesQuery.isLoading || mutation.isPending || !preferences;

  if (!insideTelegram) {
    return null;
  }

  return (
    <Card className="space-y-2 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-body font-medium text-foreground">{t('buyer.notifications.label')}</p>
          <p className="text-caption text-muted-foreground">{t('buyer.notifications.description')}</p>
        </div>
        <Switch
          id={switchId}
          checked={receiveMessages}
          ariaLabel={t('buyer.notifications.label')}
          disabled={disabled}
          onCheckedChange={(next) => mutation.mutate(!next)}
        />
      </div>

      {preferencesQuery.isError ? (
        <p role="alert" className="text-caption text-destructive">
          {t('buyer.notifications.loadFailed')}
        </p>
      ) : mutation.isError ? (
        <p role="alert" className="text-caption text-destructive">
          {t('buyer.notifications.updateFailed')}
        </p>
      ) : preferences ? (
        <p role="status" className="text-caption text-muted-foreground">
          {receiveMessages
            ? t('buyer.notifications.enabledNote')
            : t('buyer.notifications.disabledNote')}
        </p>
      ) : null}
    </Card>
  );
}
