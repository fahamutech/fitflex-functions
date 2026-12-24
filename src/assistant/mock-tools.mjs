// Flexi (AI-1) · the synthetic tools. Each one mirrors a read the backend already has (named beside it) so AI-5 can
// swap the body for the real service without changing the contract. They read fixtures only: no database, no
// network. A private tool looks records up under `session.sub`; it has no parameter that could name someone else.
import { SYNTHETIC_DATA } from './fixtures.mjs';
import { PAYMENT_STATUSES, ORDER_STATUSES } from './contracts.mjs';

const accessLabel = gym => (gym.commercialStatus === 'active' ? 'partner' : gym.commercialStatus === 'none' ? 'directory_only' : 'unknown');
const known = (list, value) => (list.includes(value) ? value : 'unknown');
const lower = v => String(v ?? '').toLowerCase();

export function createMockTools(data = SYNTHETIC_DATA) {
  return [
    {
      name: 'getFaqArticle', capability: 'faq.read', params: { topic: 'string' },
      description: 'An approved help article by topic.',
      run: ({ params }) => data.articles.find(a => a.topic === params.topic && a.audience === 'public') ?? null,
    },
    {
      name: 'getSupportContact', capability: 'support.contact', params: {},
      description: 'How to reach a person at FitFlex. (Existing: GET /support.)',
      run: () => ({ channel: 'support_page', target: 'support_page' }),
    },
    {
      name: 'searchGyms', capability: 'gyms.search', params: { area: 'string' },
      description: 'Publicly listed gyms, optionally in an area. (Existing: GET /gyms.)',
      run: ({ params }) => ({
        area: params.area ?? null,
        gyms: data.gyms.filter(g => !params.area || lower(g.area) === lower(params.area))
          .map(g => ({ id: g.id, name: g.name, area: g.area ?? null, accessLabel: accessLabel(g) })),
      }),
    },
    {
      name: 'getGymAccess', capability: 'gyms.access', params: { nameQuery: 'string' },
      description: 'Whether a named gym can be used with FitFlex, and with the caller\'s own plan when signed in. (Existing: gym commerce gate, pass coverage.)',
      run: ({ params, session }) => {
        const query = lower(params.nameQuery);
        const matches = data.gyms.filter(g => query.includes(lower(g.name)));
        return {
          gyms: matches.map((g) => {
            const label = accessLabel(g);
            let eligibility = 'unknown';
            if (label === 'directory_only') eligibility = 'directory_only';
            // Only the authoritative answer for THIS member counts; being a partner gym proves nothing about a pass.
            else if (label === 'partner' && session?.userType === 'member') eligibility = data.eligibility[session.sub]?.[g.id] ?? 'unknown';
            return { id: g.id, name: g.name, area: g.area ?? null, accessLabel: label, eligibility };
          }),
        };
      },
    },
    {
      name: 'getMembershipPackages', capability: 'passes.read', params: {},
      description: 'The current pass catalogue. (Existing: GET /passes.)',
      run: () => ({ passes: data.passes.map(p => ({ ...p })) }),
    },
    {
      name: 'getMySubscription', capability: 'me.subscription', params: {},
      description: 'The caller\'s own plan. (Existing: GET /me.)',
      run: ({ session }) => {
        const sub = data.subscriptions[session.sub];
        if (!sub) return { status: 'none' };
        return { planName: sub.planName, status: sub.status, expiresAt: sub.expiresAt ?? null, visitsRemaining: Number.isInteger(sub.visitsRemaining) ? sub.visitsRemaining : null };
      },
    },
    {
      name: 'getMyPayments', capability: 'me.payments', params: {},
      description: 'The caller\'s own recent payment requests. (Existing: GET /me/payments.)',
      run: ({ session }) => ({
        payments: (data.payments[session.sub] ?? []).slice(0, 3)
          .map(p => ({ id: p.id, product: p.product, amountTzs: p.amountTzs, status: known(PAYMENT_STATUSES, p.status), requestedAt: p.requestedAt ?? null })),
      }),
    },
    {
      name: 'getMyOrders', capability: 'me.orders', params: {},
      description: 'The caller\'s own shop orders. (Existing: GET /me/shop-orders.)',
      run: ({ session }) => ({
        orders: (data.orders[session.sub] ?? []).slice(0, 3)
          .map(o => ({ id: o.id, status: known(ORDER_STATUSES, o.status), paymentStatus: known(['paid', 'unpaid'], o.paymentStatus), totalTzs: o.totalTzs, placedAt: o.placedAt ?? null })),
      }),
    },
    {
      name: 'getMyRewards', capability: 'me.rewards', params: {},
      description: 'The caller\'s own stamp cards. (Existing: the member rewards routes.) Never runs while rewards are not live.',
      run: () => ({ cards: [] }),
    },
  ];
}
